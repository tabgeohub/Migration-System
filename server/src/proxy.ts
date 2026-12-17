import { AsyncLocalStorage } from 'node:async_hooks'
import { ProxyAgent, fetch as undiciFetch } from 'undici'

const proxyStore = new AsyncLocalStorage<string | null>()

export class PortalReachError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'PortalReachError'
  }
}

// The ArcGIS calls that follow, in this request, go through this proxy.
export function bindPortalProxy(proxyUrl: string | null) {
  proxyStore.enterWith(proxyUrl)
}

// Portal traffic is HTTPS, so the HTTPS proxy is the one that carries it.
export function requestProxy(httpProxy: string | null, httpsProxy: string | null) {
  return httpsProxy || httpProxy
}

export async function portalFetch(
  url: string,
  init: { method?: string; headers?: HeadersInit; body?: BodyInit | null; signal?: AbortSignal },
): Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }> {
  const proxyUrl = proxyStore.getStore()
  if (!proxyUrl) {
    try {
      return await fetch(url, init)
    } catch {
      throw new PortalReachError('The portal did not respond.')
    }
  }

  let agent: ProxyAgent | undefined
  try {
    agent = new ProxyAgent(proxyUrl)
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
  } catch (error) {
    if (error instanceof PortalReachError) throw error
    throw new PortalReachError('Could not reach the portal through the proxy.')
  } finally {
    await agent?.close().catch(() => undefined)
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
