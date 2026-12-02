import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import './env.js'

type PortalInit = {
  method?: string
  headers?: Record<string, string>
  body?: string | URLSearchParams
  signal?: AbortSignal
}

const proxyUrl = configuredProxy()
const ca = proxyCa()
const insecureTls = (process.env.PORTAL_TLS_INSECURE ?? '').trim().toLowerCase() === 'true'

export function portalTlsInsecure() {
  return insecureTls
}

export function portalFetch(url: string, init: PortalInit = {}): Promise<Response> {
  const target = new URL(url)
  const body = init.body == null ? '' : String(init.body)
  if (!proxyUrl) {
    if (target.protocol === 'http:' || (!insecureTls && !ca)) {
      return fetch(url, { method: init.method, headers: init.headers, body, signal: init.signal })
    }
    return nodeHttps(target, init.method ?? 'GET', headersFor(target, init.headers, body), body, init.signal)
  }
  const proxy = new URL(proxyUrl)
  if (target.protocol === 'https:' || proxy.protocol === 'https:') {
    return tunneledRequest(proxy, target, init.method ?? 'GET', headersFor(target, init.headers, body), body, init.signal)
  }
  return plainProxyRequest(proxy, target, init.method ?? 'GET', headersFor(target, init.headers, body), body, init.signal)
}

export function portalProxyLabel() {
  if (!proxyUrl) return null
  try {
    return new URL(proxyUrl).host
  } catch {
    return null
  }
}

// The collector uses requests, which reads REQUESTS_CA_BUNDLE at call time.
export function collectorProcessEnv(databaseUrl: string): NodeJS.ProcessEnv {
  const file = caFile()
  return {
    ...process.env,
    DATABASE_URL: databaseUrl,
    PYTHONIOENCODING: 'utf-8',
    ...(file
      ? {
          REQUESTS_CA_BUNDLE: process.env.REQUESTS_CA_BUNDLE || file,
          SSL_CERT_FILE: process.env.SSL_CERT_FILE || file,
        }
      : {}),
  }
}

function tunneledRequest(
  proxy: URL,
  target: URL,
  method: string,
  headers: Record<string, string>,
  body: string,
  signal?: AbortSignal,
) {
  const endpoint = connectEndpoint(target)
  return new Promise<Response>((resolve, reject) => {
    const transport = proxy.protocol === 'https:' ? https.request : http.request
    const connect = transport({
      protocol: proxy.protocol,
      hostname: proxy.hostname,
      port: proxy.port || (proxy.protocol === 'https:' ? 443 : 80),
      method: 'CONNECT',
      path: endpoint,
      headers: { host: endpoint, ...proxyAuthorization(proxy) },
      signal,
    })
    connect.once('connect', (response, socket, head) => {
      if (response.statusCode !== 200) {
        socket.destroy()
        reject(new Error(proxyFailure(response.statusCode)))
        return
      }
      if (head.length > 0) socket.unshift(head)
      const fail = (error: Error) => {
        socket.destroy()
        reject(error)
      }
      if (target.protocol !== 'https:') {
        writeRequest(socket, target, method, headers, body, signal).then(resolve, fail)
        return
      }
      const secure = tls.connect({
        socket,
        servername: target.hostname,
        host: target.hostname,
        rejectUnauthorized: !insecureTls,
        ...(ca ? { ca } : {}),
      })
      secure.once('secureConnect', () => {
        writeRequest(secure, target, method, headers, body, signal).then(resolve, fail)
      })
      secure.once('error', fail)
    })
    connect.once('error', reject)
    connect.end()
  })
}

function nodeHttps(
  target: URL,
  method: string,
  headers: Record<string, string>,
  body: string,
  signal?: AbortSignal,
) {
  return new Promise<Response>((resolve, reject) => {
    const request = https.request(
      {
        hostname: target.hostname,
        port: target.port || 443,
        servername: target.hostname,
        method,
        path: `${target.pathname}${target.search}` || '/',
        headers,
        rejectUnauthorized: !insecureTls,
        ...(ca ? { ca } : {}),
        signal,
      },
      (response) => collectResponse(response).then(resolve, reject),
    )
    request.once('error', reject)
    request.end(body)
  })
}

function plainProxyRequest(
  proxy: URL,
  target: URL,
  method: string,
  headers: Record<string, string>,
  body: string,
  signal?: AbortSignal,
) {
  return new Promise<Response>((resolve, reject) => {
    const request = http.request(
      {
        hostname: proxy.hostname,
        port: proxy.port || 80,
        method,
        path: target.toString(),
        headers: { ...headers, ...proxyAuthorization(proxy) },
        signal,
      },
      (response) => collectResponse(response).then(resolve, reject),
    )
    request.once('error', reject)
    request.end(body)
  })
}

function writeRequest(
  socket: net.Socket,
  target: URL,
  method: string,
  headers: Record<string, string>,
  body: string,
  signal?: AbortSignal,
) {
  const path = `${target.pathname}${target.search}` || '/'
  const lines = [`${method} ${path} HTTP/1.1`]
  for (const [name, value] of Object.entries({ ...headers, connection: 'close' })) {
    lines.push(`${name}: ${value}`)
  }
  return readHttpResponse(socket, `${lines.join('\r\n')}\r\n\r\n${body}`, signal)
}

function readHttpResponse(socket: net.Socket, payload: string, signal?: AbortSignal) {
  return new Promise<Response>((resolve, reject) => {
    const chunks: Buffer[] = []
    const fail = (error: Error) => {
      cleanup()
      socket.destroy()
      reject(error)
    }
    const onAbort = () => fail(new Error('The portal request was aborted.'))
    if (signal?.aborted) {
      onAbort()
      return
    }
    signal?.addEventListener('abort', onAbort, { once: true })

    const cleanup = () => {
      socket.off('data', onData)
      socket.off('error', onError)
      socket.off('end', onEnd)
      signal?.removeEventListener('abort', onAbort)
    }
    const finish = (ended: boolean) => {
      try {
        const parsed = parseHttp(Buffer.concat(chunks), ended)
        if (!parsed) {
          if (ended) fail(new Error('The portal closed the connection before a complete response.'))
          return
        }
        cleanup()
        socket.end()
        resolve(parsed)
      } catch (error) {
        fail(error instanceof Error ? error : new Error('Could not read the portal response.'))
      }
    }
    const onData = (chunk: Buffer) => {
      chunks.push(chunk)
      finish(false)
    }
    const onError = (error: Error) => fail(error)
    const onEnd = () => finish(true)

    socket.on('data', onData)
    socket.once('error', onError)
    socket.once('end', onEnd)
    socket.write(payload)
  })
}

function parseHttp(buffer: Buffer, ended: boolean): Response | null {
  const headerEnd = buffer.indexOf('\r\n\r\n')
  if (headerEnd === -1) return null
  const lines = buffer.toString('latin1', 0, headerEnd).split('\r\n')
  const statusLine = /^HTTP\/1\.[01] (\d{3})(?: |$)/.exec(lines[0] ?? '')
  if (!statusLine) throw new Error('The portal returned an unreadable response.')
  const headers = new Headers()
  for (const line of lines.slice(1)) {
    const split = line.indexOf(':')
    if (split === -1) continue
    headers.append(line.slice(0, split).trim(), line.slice(split + 1).trim())
  }
  const rest = buffer.subarray(headerEnd + 4)
  const chunked = headers.get('transfer-encoding')?.toLowerCase().includes('chunked')
  if (chunked) {
    const body = decodeChunks(rest)
    if (!body) return ended ? failIncomplete() : null
    return new Response(body.toString('utf8'), { status: Number(statusLine[1]), headers })
  }
  const length = headers.get('content-length')
  if (length != null) {
    const size = Number(length)
    if (!Number.isInteger(size) || size < 0) throw new Error('The portal returned an unreadable response.')
    if (rest.length < size) return ended ? failIncomplete() : null
    return new Response(rest.subarray(0, size).toString('utf8'), { status: Number(statusLine[1]), headers })
  }
  if (!ended) return null
  return new Response(rest.toString('utf8'), { status: Number(statusLine[1]), headers })
}

function failIncomplete(): never {
  throw new Error('The portal closed the connection before a complete response.')
}

function decodeChunks(buffer: Buffer) {
  const parts: Buffer[] = []
  let offset = 0
  while (offset < buffer.length) {
    const lineEnd = buffer.indexOf('\r\n', offset)
    if (lineEnd === -1) return null
    const size = Number.parseInt(buffer.toString('latin1', offset, lineEnd).split(';')[0].trim(), 16)
    if (!Number.isFinite(size) || size < 0) throw new Error('The portal returned an unreadable response.')
    const start = lineEnd + 2
    if (size === 0) return Buffer.concat(parts)
    if (buffer.length < start + size + 2) return null
    parts.push(buffer.subarray(start, start + size))
    offset = start + size + 2
  }
  return null
}

function collectResponse(response: http.IncomingMessage) {
  return new Promise<Response>((resolve, reject) => {
    const chunks: Buffer[] = []
    response.on('data', (chunk: Buffer) => chunks.push(chunk))
    response.once('end', () => resolve(incomingResponse(response, Buffer.concat(chunks))))
    response.once('error', reject)
  })
}

function incomingResponse(response: http.IncomingMessage, body: Buffer) {
  const headers = new Headers()
  for (const [name, value] of Object.entries(response.headers)) {
    if (value == null) continue
    for (const entry of Array.isArray(value) ? value : [value]) headers.append(name, entry)
  }
  return new Response(body.toString('utf8'), { status: response.statusCode ?? 502, headers })
}

function headersFor(target: URL, headers: Record<string, string> | undefined, body: string) {
  return {
    ...headers,
    host: target.host,
    'content-length': String(Buffer.byteLength(body)),
  }
}

function connectEndpoint(target: URL) {
  const port = target.port || (target.protocol === 'https:' ? '443' : '80')
  const host = target.hostname.includes(':') ? `[${target.hostname}]` : target.hostname
  return `${host}:${port}`
}

function proxyAuthorization(proxy: URL) {
  if (!proxy.username && !proxy.password) return {}
  const user = decodeURIComponent(proxy.username)
  const password = decodeURIComponent(proxy.password)
  return { 'proxy-authorization': `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}` }
}

function proxyFailure(status: number | undefined) {
  if (status === 407) return 'The proxy requires a username and password.'
  return `The proxy rejected the connection (${status ?? 'no status'}).`
}

function configuredProxy() {
  const raw = process.env.HTTPS_PROXY || process.env.https_proxy || process.env.HTTP_PROXY || process.env.http_proxy
  if (!raw) return null
  try {
    const url = new URL(raw)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
      console.error('Portal proxy must be an http or https URL. Portal requests will go direct.')
      return null
    }
    return raw
  } catch {
    console.error('Portal proxy is not a valid URL. Portal requests will go direct.')
    return null
  }
}

function caFile() {
  return process.env.NODE_EXTRA_CA_CERTS || process.env.REQUESTS_CA_BUNDLE || process.env.SSL_CERT_FILE || ''
}

function proxyCa() {
  const file = caFile()
  if (!file) return null
  try {
    return [...tls.rootCertificates, fs.readFileSync(file, 'utf8')]
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'Could not read the proxy CA file.'
    console.error(reason)
    return null
  }
}
