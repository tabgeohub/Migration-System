/** Find items by URL. A match starts at the beginning of the item URL. */

export function normalizeUrl(url: string | null | undefined): string | null {
  if (!url) return null
  const trimmed = url.trim().toLowerCase()
  if (!trimmed) return null
  const withScheme = /^[a-z][a-z0-9+.-]*:/.test(trimmed) ? trimmed : `https://${trimmed}`
  let parsed: URL
  try {
    parsed = new URL(withScheme)
  } catch {
    return null
  }
  if (!parsed.hostname) return null
  const path = parsed.pathname.replace(/\/+$/, '')
  const params = [...parsed.searchParams.entries()]
    .filter(([key]) => key !== 'token' && key !== 'f')
    .sort(([a], [b]) => a.localeCompare(b) || 0)
  let result = parsed.hostname + path
  if (params.length) {
    result += `?${params.map(([key, value]) => `${encodeURIComponent(key)}=${encodeURIComponent(value)}`).join('&')}`
  }
  return result
}

function isStartOf(shortUrl: string, longUrl: string) {
  if (!longUrl.startsWith(shortUrl)) return false
  const rest = longUrl.slice(shortUrl.length)
  return rest === '' || rest[0] === '/' || rest[0] === '?'
}

function matchType(search: string | null, itemUrl: string | null) {
  if (!search || !itemUrl) return null
  if (search === itemUrl) return 'exact'
  if (itemUrl.startsWith(search)) return 'partial'
  if (isStartOf(itemUrl, search)) return 'partial'
  return null
}

/** Items whose URL matches. Null when the query is not a URL, so text search can run. */
export function filterByUrl<T>(rows: T[], query: string, urlOf: (row: T) => string | null | undefined): T[] | null {
  const search = normalizeUrl(query)
  if (!search) return null
  const exact: T[] = []
  const partial: T[] = []
  for (const row of rows) {
    const kind = matchType(search, normalizeUrl(urlOf(row)))
    if (kind === 'exact') exact.push(row)
    else if (kind === 'partial') partial.push(row)
  }
  return exact.length ? exact : partial
}
