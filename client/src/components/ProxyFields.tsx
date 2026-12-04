export function ProxyFields({
  enabled,
  httpProxy,
  httpsProxy,
  onEnabled,
  onHttpProxy,
  onHttpsProxy,
}: {
  enabled: boolean
  httpProxy: string
  httpsProxy: string
  onEnabled: (enabled: boolean) => void
  onHttpProxy: (value: string) => void
  onHttpsProxy: (value: string) => void
}) {
  return (
    <div className="mt-3">
      <label className="inline-flex items-center gap-2 text-sm text-ink">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(event) => onEnabled(event.target.checked)}
          className="h-4 w-4 accent-teal"
        />
        Use a proxy
      </label>
      {enabled && (
        <div className="mt-3 grid gap-3 md:grid-cols-2">
          <label className="block">
            <span className="text-sm text-muted">HTTP proxy URL</span>
            <input
              required
              type="url"
              name="http_proxy"
              value={httpProxy}
              onChange={(event) => onHttpProxy(event.target.value)}
              placeholder="http://proxy.example.com:8080"
              className="mt-1.5 w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink"
            />
          </label>
          <label className="block">
            <span className="text-sm text-muted">HTTPS proxy URL</span>
            <input
              required
              type="url"
              name="https_proxy"
              value={httpsProxy}
              onChange={(event) => onHttpsProxy(event.target.value)}
              placeholder="http://proxy.example.com:8080"
              className="mt-1.5 w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink"
            />
          </label>
        </div>
      )}
    </div>
  )
}

export function proxyBody(enabled: boolean, httpProxy: string, httpsProxy: string) {
  return {
    use_proxy: enabled,
    http_proxy: enabled ? httpProxy.trim() : '',
    https_proxy: enabled ? httpsProxy.trim() : '',
  }
}
