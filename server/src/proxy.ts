import { AsyncLocalStorage } from 'node:async_hooks'
import { ProxyAgent, fetch as undiciFetch } from 'undici'

type ProxyAttempt = { choices: string[]; used: string | null }

const proxyStore = new AsyncLocalStorage<ProxyAttempt | null>()

export class PortalReachError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PortalReachError'
  }
}

// The ArcGIS calls that follow, in this request, go through one of these proxies.
export function bindPortalProxy(httpProxy: string | null, httpsProxy: string | null) {
  const choices = proxyChoices(httpProxy, httpsProxy)
  proxyStore.enterWith(choices.length ? { choices, used: null } : null)
}

export function portalProxyUsed() {
  return proxyStore.getStore()?.used ?? null
}

export async function portalFetch(
  url: string,
  init: { method?: string; headers?: HeadersInit; body?: BodyInit | null; signal?: AbortSignal },
): Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }> {
  const attempt = proxyStore.getStore()
  if (!attempt?.choices.length) {
    try {
      return await fetch(url, init)
    } catch {
      throw new PortalReachError('The portal did not respond.')
    }
  }

  let lastError: unknown
  for (const proxyUrl of attempt.choices) {
    try {
      const response = await fetchThrough(url, proxyUrl, init, false)
      attempt.used = proxyUrl
      return response
    } catch (error) {
      lastError = error
      if (!isCertificateError(error)) continue
      try {
        const response = await fetchThrough(url, proxyUrl, init, true)
        attempt.used = proxyUrl
        return response
      } catch (retryError) {
        lastError = retryError
      }
    }
  }
  throw new PortalReachError(describeProxyError(lastError))
}

function proxyChoices(httpProxy: string | null, httpsProxy: string | null) {
  const choices: string[] = []
  const add = (value: string | null) => {
    if (!value) return
    const trimmed = value.trim().replace(/\/$/, '')
    if (!choices.includes(trimmed)) choices.push(trimmed)
    try {
      const url = new URL(trimmed)
      // The HTTPS field is often filled with https:// even when the proxy itself speaks HTTP.
      if (url.protocol === 'https:') {
        url.protocol = 'http:'
        const asHttp = url.href.replace(/\/$/, '')
        if (!choices.includes(asHttp)) choices.push(asHttp)
      }
    } catch {
      // A stored value that is not a URL is skipped.
    }
  }
  add(httpsProxy)
  add(httpProxy)
  return choices
}

async function fetchThrough(
  url: string,
  proxyUrl: string,
  init: { method?: string; headers?: HeadersInit; body?: BodyInit | null; signal?: AbortSignal },
  allowUntrustedCertificate: boolean,
) {
  const tls = allowUntrustedCertificate ? { rejectUnauthorized: false } : undefined
  const agent = new ProxyAgent({
    uri: proxyUrl,
    requestTls: tls,
    proxyTls: tls,
  })
  try {
    const response = await undiciFetch(url, {
      method: init.method,
      headers: headerRecord(init.headers),
      body: bodyText(init.body),
      signal: init.signal,
      dispatcher: agent,
    })
    const text = await response.text()
    return {
      ok: response.ok,
      status: response.status,
      json: async () => (text ? JSON.parse(text) as unknown : null),
    }
  } finally {
    await agent.close().catch(() => undefined)
  }
}

function headerRecord(headers: HeadersInit | undefined): Record<string, string> {
  if (!headers) return {}
  if (headers instanceof Headers) return Object.fromEntries(headers.entries())
  if (Array.isArray(headers)) return Object.fromEntries(headers)
  return headers
}

function bodyText(body: BodyInit | null | undefined) {
  if (body == null) return undefined
  if (typeof body === 'string') return body
  if (body instanceof URLSearchParams) return body.toString()
  throw new Error('Unsupported request body.')
}

function isCertificateError(error: unknown) {
  return /CERT_|UNABLE_TO_VERIFY|SELF_SIGNED|certificate|ERR_TLS/i.test(errorText(error))
}

function describeProxyError(error: unknown) {
  const raw = errorText(error).replace(/\/\/[^/\s@]+@/g, '//')
  if (/407|Proxy Authentication Required/i.test(raw)) {
    return 'The proxy requires a username and password. Put them in the proxy URL, for example http://user:password@proxy-host:8080.'
  }
  if (/ENOTFOUND|EAI_AGAIN/i.test(raw)) {
    return 'The proxy host could not be found. Check the proxy URL.'
  }
  if (/ECONNREFUSED/i.test(raw)) {
    return 'The proxy refused the connection. Check the proxy host and port.'
  }
  if (/ETIMEDOUT|UND_ERR_CONNECT_TIMEOUT|Headers Timeout|Body Timeout|aborted/i.test(raw)) {
    return 'The proxy did not respond in time. Check the proxy host and port.'
  }
  if (/CERT_|UNABLE_TO_VERIFY|SELF_SIGNED|certificate/i.test(raw)) {
    return 'The certificate was rejected while connecting through the proxy.'
  }
  if (/!== 200 when HTTP Tunneling/i.test(raw)) {
    return 'The proxy did not open a tunnel to the portal. Check that this proxy allows HTTPS.'
  }
  const code = raw.match(/\b(?:E[A-Z]+|UND_ERR_[A-Z_]+)\b/)?.[0]
  return code
    ? `Could not reach the portal through the proxy (${code}). Check the proxy URL and that this machine can reach it.`
    : 'Could not reach the portal through the proxy. Check the proxy URL and that this machine can reach it.'
}

function errorText(error: unknown) {
  const bits: string[] = []
  const seen = new Set<unknown>()
  let current: unknown = error
  while (current && typeof current === 'object' && !seen.has(current)) {
    seen.add(current)
    const record = current as { message?: unknown; code?: unknown; cause?: unknown }
    if (typeof record.code === 'string') bits.push(record.code)
    if (typeof record.message === 'string') bits.push(record.message)
    current = record.cause
  }
  return bits.join(' ')
}
