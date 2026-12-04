import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { api, useApi } from '../api'
import { PageHeader, Pager, PanelMessage, StatusPill } from '../components/ui'
import { countLabel, formatWhen } from '../format'
import type { ConnectionRow, ListResponse } from '../types'

const changeKinds = [
  { value: '', label: 'All changes' },
  { value: 'groupCreated', label: 'Created' },
  { value: 'groupDeleted', label: 'Deleted' },
  { value: 'detailsChanged', label: 'Details changed' },
  { value: 'ownerChanged', label: 'Owner changed' },
  { value: 'memberAdded', label: 'Member added' },
  { value: 'memberRemoved', label: 'Member removed' },
  { value: 'itemAdded', label: 'Item shared' },
  { value: 'itemRemoved', label: 'Item unshared' },
] as const

const inventoryLabel: Record<string, string> = {
  verified: 'Group list verified',
  incomplete: 'Group list incomplete',
  unknown: 'Group list not confirmed',
}

type ChangeEvent = {
  eventId: string
  entityType: string
  entityId: string
  name: string | null
  groupId: string | null
  groupName: string | null
  subjectId: string | null
  subjectName: string | null
  changeType: string
  changeKind: string
  changedField: string | null
  oldValue: unknown
  newValue: unknown
  detectedAt: string
  occurredAt: string | null
  runId: string
}

type EventsResponse = {
  organization: { id: string; name: string }
  events: ChangeEvent[]
  pagination: { page: number; pageSize: number; total: number; totalPages: number }
}

type TrackingRun = {
  runId: string
  startedAt: string
  finishedAt: string | null
  status: string
  groupInventory: string
}

type RunsResponse = {
  runs: TrackingRun[]
  nearestBefore: TrackingRun | null
  nearestAfter: TrackingRun | null
  coverageGaps: { source: string; severity: string | null; reason: string | null }[]
}

function localDate(date: Date) {
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${date.getFullYear()}-${month}-${day}`
}

function cellValue(value: unknown) {
  if (value == null || value === '') return '—'
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value)
  }
  return '—'
}

function changeLabel(kind: string) {
  return changeKinds.find((item) => item.value === kind)?.label ?? kind
}

export function GroupTrackingPage() {
  const connections = useApi<ListResponse<ConnectionRow>>('/connections')
  const portals = useMemo(() => {
    const seen = new Map<string, string>()
    for (const row of connections.data?.items ?? []) {
      if (!seen.has(row.portal_url)) seen.set(row.portal_url, row.name)
    }
    return [...seen.entries()].map(([url, name]) => ({ url, name }))
  }, [connections.data])

  const [portal, setPortal] = useState('')
  const [from, setFrom] = useState(() => localDate(new Date(Date.now() - 29 * 24 * 60 * 60 * 1000)))
  const [to, setTo] = useState(() => localDate(new Date()))
  const [change, setChange] = useState('')
  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(1)
  const [reload, setReload] = useState(0)
  const [events, setEvents] = useState<EventsResponse | null>(null)
  const [runs, setRuns] = useState<RunsResponse | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const timezone = useMemo(() => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', [])

  useEffect(() => {
    if (!portal && portals[0]) setPortal(portals[0].url)
  }, [portal, portals])

  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(searchInput.trim()), 300)
    return () => window.clearTimeout(timer)
  }, [searchInput])

  useEffect(() => {
    setPage(1)
  }, [portal, from, to, change, search])

  useEffect(() => {
    if (!portal || from > to) return
    let active = true
    setLoading(true)
    setError('')
    const common = new URLSearchParams({ portal, from, to, timezone })
    const eventsQuery = new URLSearchParams(common)
    eventsQuery.set('page', String(page))
    eventsQuery.set('pageSize', '50')
    eventsQuery.set('sort', 'detectedAt')
    eventsQuery.set('direction', 'desc')
    if (search) eventsQuery.set('search', search)
    if (change) eventsQuery.set('change', change)

    Promise.all([
      api<EventsResponse>(`/organizations/change-tracking/events?${eventsQuery}`),
      api<RunsResponse>(`/organizations/change-tracking/runs?${common}`),
    ])
      .then(([eventBody, runBody]) => {
        if (!active) return
        setEvents(eventBody)
        setRuns(runBody)
      })
      .catch((caught: unknown) => {
        if (!active) return
        setEvents(null)
        setRuns(null)
        setError(caught instanceof Error ? caught.message : 'The change list could not be loaded.')
      })
      .finally(() => {
        if (active) setLoading(false)
      })

    return () => {
      active = false
    }
  }, [portal, from, to, timezone, page, search, change, reload])

  const orgId = events?.organization.id

  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader
        title="Groups tracking"
        description="Group creates and deletes, detail and owner changes, members, and shared items found between collections. Dates use this computer's timezone."
      />

      {connections.error && (
        <PanelMessage title="Connections could not be loaded" body={connections.error} onRetry={connections.reload} />
      )}

      <form
        className="mb-4 grid gap-3 rounded-xl border border-line bg-card p-4 md:grid-cols-5"
        onSubmit={(event) => event.preventDefault()}
      >
        <label className="block text-sm md:col-span-2">
          <span className="text-muted">Portal</span>
          <select
            value={portal}
            onChange={(event) => setPortal(event.target.value)}
            className="mt-1.5 w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink"
          >
            {portals.length === 0 && <option value="">No saved connection</option>}
            {portals.map((item) => (
              <option key={item.url} value={item.url}>
                {item.name}
              </option>
            ))}
          </select>
        </label>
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
        <label className="block text-sm">
          <span className="text-muted">Change</span>
          <select
            value={change}
            onChange={(event) => setChange(event.target.value)}
            className="mt-1.5 w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink"
          >
            {changeKinds.map((item) => (
              <option key={item.value} value={item.value}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm md:col-span-5">
          <span className="text-muted">Search</span>
          <input
            value={searchInput}
            onChange={(event) => setSearchInput(event.target.value)}
            placeholder="Group, member, or item"
            className="mt-1.5 w-full rounded-lg border border-line bg-paper px-3 py-2 text-sm text-ink"
          />
        </label>
      </form>

      {from > to && (
        <PanelMessage title="Choose a valid period" body="The start date has to be on or before the end date." />
      )}

      {error && (
        <PanelMessage title="Changes could not be loaded" body={error} onRetry={() => setReload((value) => value + 1)} />
      )}

      {portal && from <= to && runs && !error && <RunSummary runs={runs} />}

      {loading && <p className="mb-3 text-sm text-muted">Loading changes…</p>}

      {events && !error && from <= to && (
        <section className="overflow-hidden rounded-xl border border-line bg-card">
          <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
            <p className="text-sm text-muted">
              {countLabel(events.pagination.total, 'change', 'changes')}
              {events.organization.name ? ` for ${events.organization.name}` : ''}
            </p>
          </div>
          {events.events.length === 0 ? (
            <p className="px-4 py-8 text-sm leading-relaxed text-muted">
              No group changes in this period. A change is listed after a later collection can confirm the group, its members, or its shared items.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[760px] text-left text-sm">
                <caption className="sr-only">Group changes</caption>
                <thead className="bg-paper/70 text-muted">
                  <tr>
                    {['Detected', 'Group', 'Change', 'Subject', 'Field', 'Previous', 'New'].map((header) => (
                      <th key={header} scope="col" className="px-4 py-3 font-medium">
                        {header}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {events.events.map((event) => (
                    <tr key={event.eventId} className="border-t border-line">
                      <td className="px-4 py-3 align-top whitespace-nowrap text-muted">
                        {formatWhen(event.detectedAt)}
                      </td>
                      <td className="px-4 py-3 align-top">
                        {orgId && event.groupId ? (
                          <Link
                            to={`/groups/view?org=${encodeURIComponent(orgId)}&id=${encodeURIComponent(event.groupId)}`}
                            className="font-medium text-teal"
                          >
                            {event.groupName || event.name || event.groupId}
                          </Link>
                        ) : (
                          event.groupName || event.name || '—'
                        )}
                      </td>
                      <td className="px-4 py-3 align-top">{changeLabel(event.changeKind)}</td>
                      <td className="px-4 py-3 align-top">
                        <Subject event={event} orgId={orgId} />
                      </td>
                      <td className="px-4 py-3 align-top text-muted">{event.changedField || '—'}</td>
                      <td className="max-w-[12rem] px-4 py-3 align-top break-words text-muted">
                        {cellValue(event.oldValue)}
                      </td>
                      <td className="max-w-[12rem] px-4 py-3 align-top break-words">{cellValue(event.newValue)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="px-4 pb-4">
            <Pager page={page} pageCount={events.pagination.totalPages} onChange={setPage} />
          </div>
        </section>
      )}
    </div>
  )
}

function Subject({ event, orgId }: { event: ChangeEvent; orgId: string | undefined }) {
  const label = event.subjectName || event.subjectId
  if (!label) return '—'
  const itemChange = event.changeKind === 'itemAdded' || event.changeKind === 'itemRemoved'
  if (itemChange && orgId && event.subjectId) {
    return (
      <Link
        to={`/content/view?org=${encodeURIComponent(orgId)}&item=${encodeURIComponent(event.subjectId)}`}
        className="font-medium text-teal"
      >
        {label}
      </Link>
    )
  }
  return label
}

function RunSummary({ runs }: { runs: RunsResponse }) {
  const verified = runs.runs.filter((run) => run.groupInventory === 'verified').length
  const previous = runs.nearestBefore
  return (
    <section className="mb-4 rounded-xl border border-line bg-card px-4 py-3">
      <p className="text-sm text-ink">
        {runs.runs.length === 0
          ? 'No collection ran in this period.'
          : `${countLabel(runs.runs.length, 'collection', 'collections')} in this period, ${verified} with a verified group list.`}
        {runs.coverageGaps.length > 0
          ? ` ${countLabel(runs.coverageGaps.length, 'coverage gap', 'coverage gaps')} recorded.`
          : ''}
      </p>
      {runs.runs.length === 0 && previous && (
        <p className="mt-1 text-sm text-muted">
          The previous collection finished {formatWhen(previous.finishedAt ?? previous.startedAt)}.
        </p>
      )}
      {runs.runs.length > 0 && (
        <ul className="mt-2 space-y-1 text-sm text-muted">
          {runs.runs.map((run) => (
            <li key={run.runId} className="flex flex-wrap items-center gap-2">
              <span>{formatWhen(run.finishedAt ?? run.startedAt)}</span>
              <StatusPill value={run.status} />
              <span>{inventoryLabel[run.groupInventory] ?? run.groupInventory}</span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

export function UserTrackingPage() {
  return (
    <TrackingNote
      title="Users tracking"
      description="Account changes found between collections."
      body="Account creates, updates, disables, and deletes will be listed here once a collection has a later run to compare. Group changes are available under Groups tracking."
    />
  )
}

export function ContentTrackingPage() {
  return (
    <TrackingNote
      title="Content tracking"
      description="Item changes found between collections."
      body="Item creates, updates, and deletes will be listed here once a collection has a later run to compare. Group sharing changes are available under Groups tracking."
    />
  )
}

function TrackingNote({ title, description, body }: { title: string; description: string; body: string }) {
  return (
    <div className="mx-auto max-w-6xl">
      <PageHeader title={title} description={description} />
      <div className="rounded-xl border border-dashed border-line bg-card px-6 py-10">
        <p className="max-w-xl text-sm leading-relaxed text-muted">{body}</p>
      </div>
    </div>
  )
}
