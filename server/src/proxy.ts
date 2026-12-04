import { AsyncLocalStorage } from 'node:async_hooks'
import http from 'node:http'
import https from 'node:https'
import { HttpProxyAgent } from 'http-proxy-agent'
import { HttpsProxyAgent } from 'https-proxy-agent'

export type PortalProxy = { http: string | null; https: string | null }

const context = new AsyncLocalStorage<PortalProxy>()

export function usePortalProxy(proxy: PortalProxy) {
  context.enterWith(proxy)
}

function envProxy(): PortalProxy {
  const httpProxy = blank(process.env.HTTP_PROXY) || blank(process.env.http_proxy)
  const httpsProxy = blank(process.env.HTTPS_PROXY) || blank(process.env.https_proxy) || httpProxy
  return { http: httpProxy, https: httpsProxy }
}

function activeProxy(): PortalProxy {
  const chosen = context.getStore()
  if (chosen?.http || chosen?.https) return chosen
  return envProxy()
}

function proxyFor(target: URL, proxy: PortalProxy) {
  if (target.protocol === 'http:') return proxy.http || proxy.https
  return proxy.https || proxy.http
}

export function portalFetch(url: string, init: RequestInit = {}): Promise<Response> {
  const target = new URL(url)
  const proxyUrl = proxyFor(target, activeProxy())
  if (!proxyUrl) return fetch(url, init)
  return proxied(target, proxyUrl, init)
}

function proxied(target: URL, proxyUrl: string, init: RequestInit): Promise<Response> {
  const secure = target.protocol === 'https:'
  const agent = secure ? new HttpsProxyAgent(proxyUrl) : new HttpProxyAgent(proxyUrl)
  const headers = plainHeaders(init.headers)
  const body = requestBody(init.body)
  if (body != null && headers['content-length'] == null && headers['Content-Length'] == null) {
    headers['Content-Length'] = Buffer.byteLength(body)
  }
  const options: https.RequestOptions = {
    method: init.method ?? 'GET',
    headers,
    agent,
  }
  if (secure) options.rejectUnauthorized = process.env.PORTAL_TLS_INSECURE !== 'true'

  return new Promise((resolve, reject) => {
    const req = (secure ? https : http).request(target, options, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer | string) => {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)
      })
      res.on('end', () => {
        resolve(new Response(Buffer.concat(chunks), {
          status: res.statusCode ?? 502,
          headers: responseHeaders(res.headers),
        }))
      })
    })
    const fail = (error: Error) => {
      req.destroy()
      reject(error)
    }
    req.on('error', fail)
    req.setTimeout(20_000, () => fail(new Error('The portal did not respond.')))
    init.signal?.addEventListener('abort', () => fail(new Error('The portal did not respond.')), { once: true })
    if (body != null) req.write(body)
    req.end()
  })
}

function plainHeaders(headers: HeadersInit | undefined): http.OutgoingHttpHeaders {
  const out: http.OutgoingHttpHeaders = {}
  if (!headers) return out
  const pairs = headers instanceof Headers
    ? [...headers.entries()]
    : Array.isArray(headers)
      ? headers
      : Object.entries(headers)
  for (const [key, value] of pairs) {
    if (value != null && value !== '') out[key] = value
  }
  return out
}

function requestBody(body: BodyInit | null | undefined) {
  if (body == null) return undefined
  if (typeof body === 'string') return body
  if (body instanceof URLSearchParams) return body.toString()
  if (body instanceof Uint8Array) return Buffer.from(body)
  throw new Error('This portal request cannot be sent through the proxy.')
}

function responseHeaders(headers: http.IncomingHttpHeaders): [string, string][] {
  const pairs: [string, string][] = []
  for (const [key, value] of Object.entries(headers)) {
    if (value == null) continue
    if (Array.isArray(value)) {
      for (const item of value) pairs.push([key, item])
    } else {
      pairs.push([key, value])
    }
  }
  return pairs
}

function blank(value: string | undefined) {
  const text = value?.trim()
  return text ? text : null
}
