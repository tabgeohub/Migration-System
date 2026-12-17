import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { api, useApi } from '../api'
import { PageHeader, Pager, PanelMessage } from '../components/ui'
import { blank, countLabel, formatWhen } from '../format'
import { licenseViewTabs } from '../nav'
import type { ConnectionRow, ListResponse } from '../types'

type LicenseView = (typeof licenseViewTabs)[number]['value']

type LicenseChange = {
  id: string
  username: string
  kind: string
  app: string
  item: string
  change: string
  oldValue: string | null
  newValue: string | null
  source: string
  reason: string
  foundAt: string
}

type UnusedLicense = {
  username: string
  kind: string
  app: string
  item: string
  usage: string
  lastLogin: string | null
  firstSeen: string | null
  offline: boolean
  disabled: boolean | null
}

type DisabledUser = {
  username: string
  userType: string | null
  licenses: string
}

type LicenseTotal = {
  kind: string
  app: string
  item: string
  total: number | null
  assigned: number
  available: number | null
}

type LicenseResponse = {
  organization: { id: string; name: string }
  takenAt: string | null
  problems: string[]
  view: LicenseView
  rows: Array<LicenseChange | UnusedLicense | DisabledUser | LicenseTotal>
  pagination: { page: number; pageSize: number; total: number; totalPages: number }
}

const emptyCopy: Record<LicenseView, string> = {
  changes: 'No license changes in this period. The first collection saves a snapshot and has nothing to compare yet.',
  unused: 'No unused licenses in the latest snapshot. A license is unused after 7 days without a login.',
  disabled: 'No disabled users are still holding a license.',
  totals: 'No license totals in the latest snapshot.',
}

const countNoun: Record<LicenseView, [string, string]> = {
  changes: ['change', 'changes'],
  unused: ['unused license', 'unused licenses'],
  disabled: ['disabled user', 'disabled users'],
  totals: ['license', 'licenses'],
}

function localDate(date: Date) {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

function text(value: string | null | undefined) {
  return blank(value)
}

function yesNo(value: boolean | null | undefined) {
  if (value == null) return '—'
  return value ? 'Yes' : 'No'
}

function numberCell(value: number | null | undefined) {
  return value == null ? '—' : String(value)
}

export function LicenseTrackingPage() {
  const connections = useApi<ListResponse<ConnectionRow>>('/connections')
  const portal = connections.data?.items[0]?.portal_url ?? ''
  const [from, setFrom] = useState(() => localDate(new Date(Date.now() - 29 * 24 * 60 * 60 * 1000)))
  const [to, setTo] = useState(() => localDate(new Date()))
  const [params] = useSearchParams()
  const requested = params.get('view') ?? 'changes'
  const view: LicenseView = licenseViewTabs.some((item) => item.value === requested) ? requested as LicenseView : 'changes'
  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [reload, setReload] = useState(0)
  const [result, setResult] = useState<LicenseResponse | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const timezone = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', [])

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(searchInput.trim()), 300)
    return () => window.clearTimeout(timer)
  }, [searchInput])

  useEffect(() => {
    setPage(1)
  }, [portal, from, to, view, search])

  useEffect(() => {
    if (!portal || (view === 'changes' && from > to)) return
    let active = true
    setLoading(true)
    setError('')
    const query = new URLSearchParams({ portal, view, page: String(page), pageSize: '50' })
    if (view === 'changes') {
      query.set('from', from)
      query.set('to', to)
      query.set('timezone', timezone)
    }
    if (search) query.set('search', search)

    api<LicenseResponse>(`/organizations/license-tracking?${query}`)
      .then((body) => {
        if (active) setResult(body)
      })
      .catch((caught: unknown) => {
        if (!active) return
        setResult(null)
        setError(caught instanceof Error ? caught.message : 'License tracking could not be loaded.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [portal, from, to, timezone, page, search, view, reload])

  const shown = result?.view === view ? result : null

  const headers =
    view === 'changes'
      ? ['Found', 'User', 'Kind', 'App', 'Item', 'Change', 'Previous', 'New', 'Source', 'Reason']
      : view === 'unused'
        ? ['User', 'Kind', 'App', 'Item', 'Usage', 'Last login', 'First seen', 'Offline', 'Disabled']
        : view === 'disabled'
          ? ['User', 'User type', 'Licenses still held']
          : ['Kind', 'App', 'Item', 'Bought', 'Assigned', 'Available']

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title="License tracking"
        description="Changes between license snapshots, licenses unused for 7 days, disabled users who still hold a license, and how many of each license are left. The snapshot is taken on each collection."
      />

      {connections.error && (
        <PanelMessage title="Connections could not be loaded" body={connections.error} onRetry={connections.reload} />
      )}

      {!connections.loading && !connections.error && !portal && (
        <PanelMessage title="No connection yet" body="Add a connection before license tracking can be read." />
      )}

      <form
        className="mb-4 grid gap-3 rounded-xl border border-line bg-card p-4 md:grid-cols-2"
        onSubmit={(event) => event.preventDefault()}
      >
        {view === 'changes' && (
          <>
            <label className="block text-sm">
              <span className="text-muted">From</span>
              <input
                type="date"
                value={from}
                onChange={(event) => setFrom(event.target.value)}
                className="mt-1.5 w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink"
              />
            </label>
            <label className="block text-sm">
              <span className="text-muted">To</span>
              <input
                type="date"
                value={to}
                onChange={(event) => setTo(event.target.value)}
                className="mt-1.5 w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink"
              />
            </label>
          </>
        )}
        <label className="block text-sm md:col-span-2">
          <span className="text-muted">Search</span>
          <input
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder="User, license, or app"
            className="mt-1.5 w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink"
          />
        </label>
      </form>

      {view === 'changes' && from > to && (
        <PanelMessage title="Choose a valid period" body="The start date has to be on or before the end date." />
      )}

      {error && (
        <PanelMessage title="License tracking could not be loaded" body={error} onRetry={() => setReload((value) => value + 1)} />
      )}

      {loading && !shown && <p className="text-sm text-muted">Loading license tracking…</p>}

      {shown && !error && (view !== 'changes' || from <= to) && (
        <section className="overflow-hidden rounded-xl border border-line bg-card">
          <div className="border-b border-line px-4 py-3">
            <p className="text-sm text-muted">
              {countLabel(shown.pagination.total, countNoun[view][0], countNoun[view][1])}
              {shown.organization.name ? ` for ${shown.organization.name}` : ''}
              {shown.takenAt ? `. Snapshot ${formatWhen(shown.takenAt)}` : '. No snapshot yet'}
            </p>
            {shown.problems.length > 0 && (
              <ul className="mt-2 max-h-28 space-y-1 overflow-y-auto text-sm text-ink">
                {shown.problems.map((problem) => (
                  <li key={problem}>{problem}</li>
                ))}
              </ul>
            )}
          </div>
          {!shown.takenAt ? (
            <p className="px-4 py-8 text-sm leading-relaxed text-muted">
              No license snapshot yet. It is taken on the next collection. The first collection has no changes to compare.
            </p>
          ) : shown.rows.length === 0 ? (
            <p className="px-4 py-8 text-sm leading-relaxed text-muted">{emptyCopy[view]}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-left text-sm">
                <caption className="sr-only">License tracking</caption>
                <thead className="bg-paper/70 text-muted">
                  <tr>
                    {headers.map((header) => (
                      <th key={header} scope="col" className="px-4 py-3 font-medium">
                        {header}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {view === 'changes' &&
                    (shown.rows as LicenseChange[]).map((row) => (
                      <tr key={row.id} className="border-t border-line">
                        <td className="px-4 py-3 align-top whitespace-nowrap text-muted">{formatWhen(row.foundAt)}</td>
                        <td className="px-4 py-3 align-top font-medium">{row.username}</td>
                        <td className="px-4 py-3 align-top">{text(row.kind)}</td>
                        <td className="px-4 py-3 align-top">{text(row.app)}</td>
                        <td className="px-4 py-3 align-top">{text(row.item)}</td>
                        <td className="px-4 py-3 align-top">{text(row.change)}</td>
                        <td className="px-4 py-3 align-top">{text(row.oldValue)}</td>
                        <td className="px-4 py-3 align-top">{text(row.newValue)}</td>
                        <td className="px-4 py-3 align-top">{text(row.source)}</td>
                        <td className="px-4 py-3 align-top">{text(row.reason)}</td>
                      </tr>
                    ))}
                  {view === 'unused' &&
                    (shown.rows as UnusedLicense[]).map((row) => (
                      <tr key={`${row.username}:${row.kind}:${row.app}:${row.item}`} className="border-t border-line">
                        <td className="px-4 py-3 align-top font-medium">{row.username}</td>
                        <td className="px-4 py-3 align-top">{text(row.kind)}</td>
                        <td className="px-4 py-3 align-top">{text(row.app)}</td>
                        <td className="px-4 py-3 align-top">{text(row.item)}</td>
                        <td className="px-4 py-3 align-top">{text(row.usage)}</td>
                        <td className="px-4 py-3 align-top whitespace-nowrap">{loginText(row.lastLogin)}</td>
                        <td className="px-4 py-3 align-top whitespace-nowrap">{loginText(row.firstSeen)}</td>
                        <td className="px-4 py-3 align-top">{yesNo(row.offline)}</td>
                        <td className="px-4 py-3 align-top">{yesNo(row.disabled)}</td>
                      </tr>
                    ))}
                  {view === 'disabled' &&
                    (shown.rows as DisabledUser[]).map((row) => (
                      <tr key={row.username} className="border-t border-line">
                        <td className="px-4 py-3 align-top font-medium">{row.username}</td>
                        <td className="px-4 py-3 align-top">{text(row.userType)}</td>
                        <td className="px-4 py-3 align-top">{text(row.licenses)}</td>
                      </tr>
                    ))}
                  {view === 'totals' &&
                    (shown.rows as LicenseTotal[]).map((row) => (
                      <tr key={`${row.kind}:${row.app}:${row.item}`} className="border-t border-line">
                        <td className="px-4 py-3 align-top">{text(row.kind)}</td>
                        <td className="px-4 py-3 align-top">{text(row.app)}</td>
                        <td className="px-4 py-3 align-top font-medium">{text(row.item)}</td>
                        <td className="px-4 py-3 align-top">{numberCell(row.total)}</td>
                        <td className="px-4 py-3 align-top">{numberCell(row.assigned)}</td>
                        <td className="px-4 py-3 align-top">{numberCell(row.available)}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          )}
          {shown.takenAt && shown.pagination.totalPages > 1 && (
            <div className="border-t border-line px-4 py-3">
              <Pager page={page} pageCount={shown.pagination.totalPages} onChange={setPage} />
            </div>
          )}
        </section>
      )}
    </div>
  )
}

function loginText(value: string | null) {
  if (!value || value === 'never') return value === 'never' ? 'Never' : '—'
  return formatWhen(value)
}
