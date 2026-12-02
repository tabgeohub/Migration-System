import fs from 'node:fs'
import tls from 'node:tls'
import { EnvHttpProxyAgent, fetch as undiciFetch, type RequestInit } from 'undici'
import './env.js'

const proxyUrl = configuredProxy()
const ca = proxyCa()

export const portalDispatcher = new EnvHttpProxyAgent({
  httpProxy: proxyUrl ?? '',
  httpsProxy: proxyUrl ?? '',
  ...(ca ? { connect: { ca }, proxyTls: { ca }, requestTls: { ca } } : {}),
})

export function portalFetch(url: string, init: RequestInit) {
  return undiciFetch(url, { ...init, dispatcher: portalDispatcher })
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
