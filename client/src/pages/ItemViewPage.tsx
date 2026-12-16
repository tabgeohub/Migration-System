import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { useApi } from '../api'
import { PageHeader, PanelMessage } from '../components/ui'
import { blank, formatWhen } from '../format'
import type { DependencyItem, ItemDetail, ItemView } from '../types'
import { DeleteConfirmationDialog } from './DeleteConfirmationDialog'
import { EditItemDialog } from './EditItemDialog'

const ARCGIS_VERSION = '4.33'
const sceneLayerTypes = new Set(['scene', 'building-scene', 'integrated-mesh', 'point-cloud', 'voxel'])

type LayerLine = { title: string; depth: number; visible: boolean }
type EsriView = { destroy: () => void; when: () => Promise<void>; goTo: (target: unknown) => Promise<void>; map: EsriMap }
type EsriMap = { layers?: EsriCollection; load?: () => Promise<void> }
type EsriCollection = { forEach: (visit: (entry: EsriLayer) => void) => void }
type EsriLayer = {
  title?: string
  name?: string
  type?: string
  visible?: boolean
  load?: () => Promise<void>
  fullExtent?: unknown
  sublayers?: EsriCollection
  layers?: EsriCollection
}
type EsriApi = {
  Map: new (properties: object) => EsriMap
  MapView: new (properties: object) => EsriView
  SceneView: new (properties: object) => EsriView
  WebMap: new (properties: object) => EsriMap
  WebScene: new (properties: object) => EsriMap
  Layer: { fromPortalItem: (properties: object) => Promise<EsriLayer> }
  Portal: new (properties: object) => unknown
  PortalItem: new (properties: object) => { load: () => Promise<void>; type?: string }
}

let arcgis: Promise<EsriApi> | null = null

export function ItemViewPage() {
  const [params] = useSearchParams()
  const orgId = params.get('org') ?? ''
  const itemId = params.get('item') ?? ''
  const { data, error, loading, reload } = useApi<ItemView>(
    `/content/item?org=${encodeURIComponent(orgId)}&item=${encodeURIComponent(itemId)}`,
  )
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const mapRef = useRef<HTMLDivElement>(null)
  const [layers, setLayers] = useState<LayerLine[]>([])
  const [mapNote, setMapNote] = useState('')
  const item = data?.item

  useEffect(() => {
    const node = mapRef.current
    if (!node || !item) return
    let cancelled = false
    let view: EsriView | null = null
    setLayers([])
    setMapNote('')
    loadArcGis()
      .then((esri) => (cancelled ? null : openItem(esri, node, item)))
      .then(async (opened) => {
        if (!opened || cancelled) {
          opened?.view.destroy()
          return
        }
        view = opened.view
        const lines = await readLayers(opened.map)
        if (!cancelled) setLayers(lines)
      })
      .catch((reason: unknown) => {
        if (!cancelled) setMapNote(errorText(reason))
      })
    return () => {
      cancelled = true
      view?.destroy()
      node.replaceChildren()
    }
  }, [item])

  if (error) {
    return (
      <div className="mx-auto max-w-6xl">
        <BackLink />
        <PanelMessage title="This item could not be loaded." body={error} onRetry={reload} />
      </div>
    )
  }
  if (loading && !data) return <p className="mx-auto max-w-6xl text-sm text-muted">Loading…</p>
  if (!item || !data) return null

  return (
    <div className="mx-auto max-w-6xl">
      <BackLink />
      <PageHeader
        title={item.title}
        description={`${item.type} · owned by ${blank(item.owner_username)}`}
        actions={
          <div className="flex shrink-0 gap-2">
            <IconButton label="Edit" onClick={() => setEditing(true)}>
              <PencilIcon />
            </IconButton>
            <IconButton label="Delete" danger onClick={() => setDeleting(true)}>
              <TrashIcon />
            </IconButton>
            <IconLink label="Open in portal" href={portalItemUrl(item)}>
              <LinkIcon />
            </IconLink>
          </div>
        }
      />
      <section className="mb-6 overflow-hidden rounded-xl border border-line bg-card">
        <div ref={mapRef} className="h-[480px] w-full bg-paper" />
        {mapNote && <p className="border-t border-line px-5 py-3 text-sm text-muted">{mapNote}</p>}
      </section>
      <Section title="Information">
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)]">
          <Detail label="Item ID" value={item.item_id} />
          <Detail label="Type" value={item.type} />
          <Detail label="Owner" value={blank(item.owner_username)} />
          <Detail label="Access" value={blank(item.access)} />
          <Detail label="Content status" value={blank(item.content_status)} />
          <Detail label="Portal" value={item.portal_url} />
          <Detail label="URL" value={blank(item.url)} />
          <Detail label="Service" value={serviceText(item)} />
          <Detail label="Created" value={formatWhen(item.created_at)} />
          <Detail label="Modified" value={formatWhen(item.modified_at)} />
          <Detail label="Views" value={number(item.views)} />
          <Detail label="Size" value={bytes(item.size_bytes)} />
          <Detail label="Usage, last 30 days" value={number(item.usage_30d)} />
          <Detail label="Groups" value={number(item.share_count)} />
          <Detail label="Completeness score" value={number(item.completeness_score)} />
          <Detail label="Empty" value={yesNo(item.is_empty)} />
          <Detail label="Working" value={blank(item.broken_status)} />
          <Detail label="Retirement" value={blank(item.retirement)} />
          <Detail label="Why it does not work" value={blank(item.broken_reasons)} />
          <Detail label="Deprecated" value={item.deprecated ? 'Yes' : 'No'} />
          <Detail label="Owner disabled" value={item.owner_disabled ? 'Yes' : 'No'} />
          <Detail label="Comments" value={number(item.num_comments)} />
          <Detail label="Ratings" value={ratingText(item)} />
          <Detail label="Tags" value={list(item.tags)} />
          <Detail label="Type keywords" value={list(item.type_keywords)} />
          <Detail label="Snippet" value={blank(item.snippet)} />
          <Detail label="Description" value={blank(item.description)} />
        </dl>
      </Section>
      <Section title="Layers and sublayers">
        {layers.length === 0 ? (
          <p className="text-sm text-muted">
            {mapNote ? 'Layers and sublayers appear when the item opens on the map.' : 'This item has no layers or sublayers.'}
          </p>
        ) : (
          <ul className="space-y-1 text-sm text-ink">
            {layers.map((layer, index) => (
              <li key={`${layer.title}-${index}`} style={{ paddingLeft: `${layer.depth * 1.25}rem` }}>
                {layer.title}
                {!layer.visible && <span className="text-muted"> · hidden</span>}
              </li>
            ))}
          </ul>
        )}
      </Section>
      <Section title="Dependencies">
        {data.check == null && (
          <p className="mb-3 text-sm text-muted">Dependency information has not been read for this item.</p>
        )}
        {data.check && !data.check.ok && (
          <p className="mb-3 text-sm text-danger">{data.check.error || 'The dependency check did not succeed.'}</p>
        )}
        <div className="grid gap-6 md:grid-cols-2">
          <DependencyList title="Uses" orgId={item.org_id} items={data.uses} empty="This item does not use other items." />
          <DependencyList
            title="Used by"
            orgId={item.org_id}
            items={data.usedBy}
            empty="No recorded item depends on this one."
          />
        </div>
      </Section>
      {editing && (
        <EditItemDialog
          item={item}
          onClose={() => {
            setEditing(false)
            reload()
          }}
        />
      )}
      {deleting && (
        <DeleteConfirmationDialog
          item={item}
          onAccessChecked={() => undefined}
          onClose={() => {
            setDeleting(false)
            reload()
          }}
        />
      )}
    </div>
  )
}

function loadArcGis() {
  if (!arcgis) {
    arcgis = new Promise((resolve, reject) => {
      if (!document.getElementById('arcgis-js-css')) {
        const link = document.createElement('link')
        link.id = 'arcgis-js-css'
        link.rel = 'stylesheet'
        link.href = `https://js.arcgis.com/${ARCGIS_VERSION}/esri/themes/light/main.css`
        document.head.appendChild(link)
      }
      const start = () => {
        const requireArcGis = (window as unknown as { require?: EsriRequire }).require
        if (!requireArcGis) {
          reject(new Error('The ArcGIS map library did not load.'))
          return
        }
        requireArcGis(
          [
            'esri/Map',
            'esri/views/MapView',
            'esri/views/SceneView',
            'esri/WebMap',
            'esri/WebScene',
            'esri/layers/Layer',
            'esri/portal/Portal',
            'esri/portal/PortalItem',
          ],
          (
            Map: EsriApi['Map'],
            MapView: EsriApi['MapView'],
            SceneView: EsriApi['SceneView'],
            WebMap: EsriApi['WebMap'],
            WebScene: EsriApi['WebScene'],
            Layer: EsriApi['Layer'],
            Portal: EsriApi['Portal'],
            PortalItem: EsriApi['PortalItem'],
          ) => resolve({ Map, MapView, SceneView, WebMap, WebScene, Layer, Portal, PortalItem }),
          (loadError: unknown) => reject(loadError instanceof Error ? loadError : new Error('The ArcGIS map library did not load.')),
        )
      }
      if ((window as unknown as { require?: unknown }).require) start()
      else {
        const script = document.createElement('script')
        script.src = `https://js.arcgis.com/${ARCGIS_VERSION}/`
        script.onload = start
        script.onerror = () => reject(new Error('The ArcGIS map library did not load.'))
        document.head.appendChild(script)
      }
    })
  }
  return arcgis
}

type EsriRequire = (
  modules: string[],
  ready: (...loaded: [
    EsriApi['Map'],
    EsriApi['MapView'],
    EsriApi['SceneView'],
    EsriApi['WebMap'],
    EsriApi['WebScene'],
    EsriApi['Layer'],
    EsriApi['Portal'],
    EsriApi['PortalItem'],
  ]) => void,
  failed: (error: unknown) => void,
) => void

async function openItem(esri: EsriApi, container: HTMLDivElement, item: ItemDetail) {
  const portal = new esri.Portal({ url: portalRoot(item.portal_url) })
  const portalItem = new esri.PortalItem({ id: item.item_id, portal })
  await portalItem.load()
  const type = portalItem.type || item.type
  if (type === 'Web Map') {
    const map = new esri.WebMap({ portalItem })
    const view = new esri.MapView({ container, map })
    await view.when()
    return { view, map }
  }
  if (type === 'Web Scene') {
    const map = new esri.WebScene({ portalItem })
    const view = new esri.SceneView({ container, map })
    await view.when()
    return { view, map }
  }
  const layer = await esri.Layer.fromPortalItem({ portalItem })
  await layer.load?.()
  const scene = sceneLayerTypes.has(layer.type ?? '')
  const map = new esri.Map({ basemap: 'topo-vector', layers: [layer] })
  const view = scene ? new esri.SceneView({ container, map }) : new esri.MapView({ container, map })
  await view.when()
  if (!scene && layer.fullExtent) {
    try {
      await view.goTo(layer.fullExtent)
    } catch {
      // The layer still draws at the default extent.
    }
  }
  return { view, map }
}

async function readLayers(map: EsriMap) {
  await map.load?.()
  const roots: EsriLayer[] = []
  map.layers?.forEach((layer) => roots.push(layer))
  const lines: LayerLine[] = []
  async function visit(layer: EsriLayer, depth: number) {
    try {
      await layer.load?.()
    } catch {
      // Keep the title even when a child layer does not load.
    }
    lines.push({
      title: layer.title || layer.name || 'Untitled layer',
      depth,
      visible: layer.visible !== false,
    })
    const children = layer.sublayers ?? layer.layers
    if (!children) return
    const nested: EsriLayer[] = []
    children.forEach((child) => nested.push(child))
    for (const child of nested) await visit(child, depth + 1)
  }
  for (const root of roots) await visit(root, 0)
  return lines
}

function errorText(reason: unknown) {
  if (reason instanceof Error && reason.message) return reason.message
  if (reason && typeof reason === 'object' && 'message' in reason && typeof reason.message === 'string' && reason.message) {
    return reason.message
  }
  return 'This item did not open on the map. It may be private, or this item type has no map.'
}

function portalRoot(portalUrl: string) {
  try {
    const parsed = new URL(portalUrl)
    parsed.pathname = parsed.pathname
      .replace(/\/+$/, '')
      .replace(/\/index\.html$/i, '')
      .replace(/\/home$/i, '')
      .replace(/\/sharing(\/rest)?$/i, '')
    parsed.search = ''
    parsed.hash = ''
    return parsed.toString().replace(/\/$/, '')
  } catch {
    return portalUrl
  }
}

function BackLink() {
  return (
    <Link to="/content" className="mb-3 inline-block text-sm font-medium text-teal">
      ← Content Overview
    </Link>
  )
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="mb-6 rounded-xl border border-line bg-card px-5 py-4">
      <h2 className="mb-3 text-[11px] font-medium uppercase tracking-[0.14em] text-muted">{title}</h2>
      {children}
    </section>
  )
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <>
      <dt className="text-muted">{label}</dt>
      <dd className="break-words text-ink">{value}</dd>
    </>
  )
}

function DependencyList({
  title,
  orgId,
  items,
  empty,
}: {
  title: string
  orgId: string
  items: DependencyItem[]
  empty: string
}) {
  return (
    <div>
      <h3 className="mb-2 text-sm font-medium text-ink">{title}</h3>
      {items.length === 0 ? (
        <p className="text-sm text-muted">{empty}</p>
      ) : (
        <ul className="space-y-1.5 text-sm">
          {items.map((entry) => (
            <li key={entry.id}>
              {entry.in_org ? (
                <Link
                  to={`/content/view?org=${encodeURIComponent(orgId)}&item=${encodeURIComponent(entry.id)}`}
                  className="text-teal hover:underline"
                >
                  {entry.title || entry.id}
                </Link>
              ) : (
                <span className="text-ink">{entry.title || entry.id}</span>
              )}
              <span className="text-muted"> · {entry.type || 'Unknown type'}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

function portalItemUrl(item: ItemDetail) {
  return `${portalRoot(item.portal_url)}/home/item.html?id=${encodeURIComponent(item.item_id)}`
}

function IconLink({ label, href, children }: { label: string; href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      aria-label={label}
      title={label}
      className="rounded-md border border-line p-1.5 text-ink transition hover:border-teal hover:text-teal"
    >
      {children}
    </a>
  )
}

function LinkIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <path d="M10 13a5 5 0 0 0 7.07.07l2.12-2.12a5 5 0 0 0-7.07-7.07L10.5 5.5" />
      <path d="M14 11a5 5 0 0 0-7.07-.07L4.8 13.05a5 5 0 0 0 7.07 7.07l1.62-1.62" />
    </svg>
  )
}

function IconButton({
  label,
  onClick,
  danger = false,
  children,
}: {
  label: string
  onClick: () => void
  danger?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`rounded-md border p-1.5 transition ${
        danger
          ? 'border-line text-danger hover:border-danger hover:bg-danger hover:text-white'
          : 'border-line text-ink hover:border-teal hover:text-teal'
      }`}
    >
      {children}
    </button>
  )
}

function PencilIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3Z" />
      <path d="m13.5 6.5 3 3" />
    </svg>
  )
}

function TrashIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <path d="M4 7h16" />
      <path d="M9 7V5h6v2" />
      <path d="M8 7l1 12h6l1-12" />
    </svg>
  )
}

function serviceText(item: ItemDetail) {
  if (!item.service_url && !item.service_type) return '—'
  const flags = [
    item.service_hosted && 'hosted',
    item.service_referenced && 'referenced',
    item.service_tiled && 'tiled',
  ].filter(Boolean)
  return [item.service_type, item.service_url, flags.length ? flags.join(', ') : '']
    .filter(Boolean)
    .join(' · ')
}

function ratingText(item: ItemDetail) {
  if (item.num_ratings == null && item.avg_rating == null) return '—'
  const count = number(item.num_ratings)
  const average = item.avg_rating == null ? '—' : item.avg_rating.toFixed(1)
  return `${count} · average ${average}`
}

function list(values: string[] | null) {
  return values && values.length > 0 ? values.join(', ') : '—'
}

function yesNo(value: boolean | null) {
  if (value == null) return '—'
  return value ? 'Yes' : 'No'
}

function number(value: number | null | undefined) {
  return value == null ? '—' : new Intl.NumberFormat().format(value)
}

function bytes(value: number | null | undefined) {
  if (value == null) return '—'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let size = value
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit += 1
  }
  return `${size.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`
}
