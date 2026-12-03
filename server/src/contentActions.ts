import type { Request, Response } from 'express'
import {
  ExpiredTokenError,
  canAdminDelete,
  deleteLiveItem,
  generatePortalToken,
  getItemEditPermissions,
  getLiveItem,
  getPortalUser,
  permissionReason,
  portalReferer,
  previewDependencies,
  runDeletion,
  updateLiveItem,
  type EditItemChanges,
  type PortalToken,
} from './agol.js'
import { pool } from './db.js'
import { prepareDeletionNotifications, sendDeletionNotifications } from './notifications.js'

const tokens = new Map<string, PortalToken>()

export async function deleteContent(req: Request, res: Response) {
  const portalUrl = readPortalUrl(req.body?.portal_url)
  const password = typeof req.body?.password === 'string' ? req.body.password : undefined
  const action = req.body?.action
  const itemId = req.body?.item_id
  if (!portalUrl || (req.body?.password !== undefined && typeof req.body.password !== 'string')) {
    res.status(400).json({ error: 'A valid portal URL is required.' })
    return
  }
  if (action !== 'access' && action !== 'preview' && action !== 'delete') {
    res.status(400).json({ error: 'Unknown delete operation.' })
    return
  }
  if (typeof itemId !== 'string' || !/^[0-9a-f]{32}$/i.test(itemId)) {
    res.status(400).json({ error: 'A valid ArcGIS item ID is required.' })
    return
  }

  const org = await findPortalAccount(portalUrl)
  if (!org) {
    res.status(404).json({ error: 'The ArcGIS account for this portal is unavailable.' })
    return
  }
  const itemResult = await pool.query<{ title: string }>(
    `select title from items where org_id = $1 and item_id = $2`,
    [org.org_id, itemId],
  )
  const selected = itemResult.rows[0]
  if (!selected) {
    res.status(404).json({ error: 'Item not found in this inventory.' })
    return
  }

  const referer = portalReferer(portalUrl)
  const tokenKey = `${portalUrl.toLowerCase()}|${org.username.toLowerCase()}`
  try {
    const cached = await cachedToken(tokenKey, portalUrl, org.username, password)
    if (!cached) {
      res.json({ needs_password: true })
      return
    }
    const token = cached.token
    const user = await getPortalUser(portalUrl, token, referer)
    const canViewNotificationSummary = user.privileges.includes('portal:admin:viewUsers')
    tokens.set(tokenKey, cached)

    if (action === 'access') {
      const live = await getLiveItem(portalUrl, token, referer, itemId)
      const allowed = live !== null &&
        (live.owner.toLowerCase() === user.username.toLowerCase() || canAdminDelete(user.privileges))
      res.json({
        org_id: org.org_id,
        access: {
          item_id: itemId,
          allowed,
          protected: live?.protected ?? null,
          reason: permissionReason(live, user.username, user.privileges),
          can_view_notification_summary: canViewNotificationSummary,
        },
      })
      return
    }

    const includeDependencies = action === 'delete' && req.body?.include_dependencies === true
    let dependencyResult: { id: string; title: string | null; type: string | null }[] = []
    const titles: Record<string, string> = { [itemId]: selected.title }
    const types: Record<string, string | null> = {}
    if (action === 'preview' || includeDependencies) {
      const dependencyCheck = await pool.query<{ ok: boolean }>(
        `select ok from item_checks
         where org_id = $1 and item_id = $2 and check_name = 'dependencies'`,
        [org.org_id, itemId],
      )
      if (!dependencyCheck.rows[0]?.ok) {
        res.status(409).json({ error: 'Dependency information is unavailable; no items were deleted.' })
        return
      }
      const dependencies = await pool.query<{ id: string; title: string | null; type: string | null }>(
        `select d.dependency_item_id as id, i.title, i.type
         from item_dependencies d
         left join items i on i.org_id = d.org_id and i.item_id = d.dependency_item_id
         where d.org_id = $1 and d.item_id = $2
         order by i.title nulls last, d.dependency_item_id`,
        [org.org_id, itemId],
      )
      dependencyResult = dependencies.rows
      for (const row of dependencies.rows) {
        titles[row.id] = row.title || row.id
        types[row.id] = row.type
      }
    }
    const dependencyIds = dependencyResult.map((row) => row.id)
    if (action === 'preview') {
      res.json(await previewDependencies({
        dependencyIds,
        titles,
        types,
        username: user.username,
        privileges: user.privileges,
        load: (id) => getLiveItem(portalUrl, token, referer, id),
      }))
      return
    }

    const approvedIds = Array.isArray(req.body?.eligible_dependency_ids)
      ? req.body.eligible_dependency_ids.filter((id: unknown): id is string =>
          typeof id === 'string' && dependencyIds.includes(id),
        )
      : []
    const restrictionReasons = (Array.isArray(req.body?.restricted) ? req.body.restricted : [])
      .filter((row: unknown): row is { id: string; reason: string } =>
        typeof row === 'object' && row !== null &&
        'id' in row && typeof row.id === 'string' &&
        'reason' in row && typeof row.reason === 'string',
      )
      .filter((row: { id: string }) => dependencyIds.includes(row.id))
    const restrictedReasons = Object.fromEntries(
      restrictionReasons.map((row: { id: string; reason: string }) => [row.id, row.reason]),
    )
    let notificationContext: Awaited<ReturnType<typeof prepareDeletionNotifications>> | null = null
    let notificationPreparationError: string | null = null
    if (canViewNotificationSummary) {
      try {
        notificationContext = await prepareDeletionNotifications({
          orgId: org.org_id,
          plannedDeleteIds: [itemId, ...(includeDependencies ? approvedIds : [])],
          portalUrl,
          token,
          referer,
        })
      } catch {
        notificationPreparationError = 'Notification preparation failed unexpectedly.'
      }
    }
    const result = await runDeletion({
      selectedId: itemId,
      selectedTitle: selected.title,
      includeDependencies,
      eligibleDependencyIds: includeDependencies ? approvedIds : [],
      restrictedReasons,
      username: user.username,
      privileges: user.privileges,
      dependencyIds,
      titles,
      load: (id) => getLiveItem(portalUrl, token, referer, id),
      remove: (live) => deleteLiveItem(portalUrl, token, referer, live),
    })
    const deletedIds = result.deleted.map((row) => row.id)
    if (deletedIds.length) {
      await pool.query(
        `delete from items where org_id = $1 and item_id = any($2::text[])`,
        [org.org_id, deletedIds],
      ).catch(() => {})
    }
    const response: Record<string, unknown> = {
      ok: result.ok,
      message: result.message,
      deleted_items: result.deleted.map((row) => ({ item_id: row.id, title: row.title, type: null })),
      skipped_items: result.skipped.map((row) => ({ item_id: row.id, title: row.title, type: null, reason: row.reason })),
      failed_items: result.failed.map((row) => ({ item_id: row.id, title: row.title, type: null, reason: row.reason })),
      blocking_items: result.blocking.map((row) => ({ item_id: row.id, title: row.title, type: null })),
    }
    if (canViewNotificationSummary) {
      response.notification_summary = await notificationSummary(
        notificationPreparationError,
        notificationContext,
        result.deleted.map((row) => ({ id: row.id, title: row.title })),
        user.username,
      )
    }
    res.json(response)
  } catch (error) {
    if (error instanceof ExpiredTokenError) {
      tokens.delete(tokenKey)
      res.json({ needs_password: true })
      return
    }
    res.status(502).json({ error: error instanceof Error ? error.message : 'ArcGIS deletion failed.' })
  }
}

export async function editContent(req: Request, res: Response) {
  const portalUrl = readPortalUrl(req.body?.portal_url)
  const password = typeof req.body?.password === 'string' ? req.body.password : undefined
  const action = req.body?.action
  const itemId = req.body?.item_id
  if (!portalUrl || (req.body?.password !== undefined && typeof req.body.password !== 'string')) {
    res.status(400).json({ error: 'A valid portal URL is required.' })
    return
  }
  if (action !== 'access' && action !== 'update') {
    res.status(400).json({ error: 'Unknown edit operation.' })
    return
  }
  if (typeof itemId !== 'string' || !/^[0-9a-f]{32}$/i.test(itemId)) {
    res.status(400).json({ error: 'A valid ArcGIS item ID is required.' })
    return
  }
  const changes = action === 'update' ? readEditChanges(req.body?.changes) : null
  if (action === 'update' && !changes) {
    res.status(400).json({ error: 'The item changes are invalid.' })
    return
  }

  const org = await findPortalAccount(portalUrl)
  if (!org) {
    res.status(404).json({ error: 'The ArcGIS account for this portal is unavailable.' })
    return
  }
  const itemResult = await pool.query<{ title: string }>(
    `select title from items where org_id = $1 and item_id = $2`,
    [org.org_id, itemId],
  )
  if (!itemResult.rows[0]) {
    res.status(404).json({ error: 'Item not found in this inventory.' })
    return
  }

  const referer = portalReferer(portalUrl)
  const tokenKey = `${portalUrl.toLowerCase()}|${org.username.toLowerCase()}`
  try {
    const cached = await cachedToken(tokenKey, portalUrl, org.username, password)
    if (!cached) {
      res.json({ needs_password: true })
      return
    }
    const token = cached.token
    const user = await getPortalUser(portalUrl, token, referer)
    tokens.set(tokenKey, cached)
    const live = await getLiveItem(portalUrl, token, referer, itemId)
    if (!live) {
      res.status(404).json({ error: 'The item is unavailable in the portal.' })
      return
    }

    if (action === 'access') {
      res.json({ permissions: getItemEditPermissions(live, user), item: live })
      return
    }
    if (!changes) {
      res.status(400).json({ error: 'The item changes are invalid.' })
      return
    }
    const result = await updateLiveItem(portalUrl, token, referer, live, user, changes)
    if (result.needs_password) tokens.delete(tokenKey)
    await rememberItemEdit(org.org_id, itemId, changes, result)
    res.json(result)
  } catch (error) {
    if (error instanceof ExpiredTokenError) {
      tokens.delete(tokenKey)
      res.json({ needs_password: true })
      return
    }
    res.status(502).json({ error: error instanceof Error ? error.message : 'ArcGIS item update failed.' })
  }
}

async function cachedToken(key: string, portalUrl: string, username: string, password: string | undefined) {
  let cached = tokens.get(key)
  if (!cached || cached.expiresAt <= Date.now() + 30_000) {
    if (!password) return null
    cached = await generatePortalToken(portalUrl, username, password)
  }
  return cached
}

async function findPortalAccount(portalUrl: string) {
  const found = await pool.query<{ org_id: string; username: string | null }>(
    `select o.org_id::text, coalesce(
       (select signed_in_username from report_runs
        where org_id = o.org_id and status = 'succeeded'
        order by started_at desc limit 1),
       c.username
     ) as username
     from organizations o
     left join connections c on c.id = o.connection_id
     where o.url = $1`,
    [portalUrl],
  )
  const org = found.rows[0]
  if (!org?.username) return null
  return { org_id: org.org_id, username: org.username }
}

async function rememberItemEdit(
  orgId: string,
  itemId: string,
  changes: EditItemChanges,
  result: { metadata: { status: string }; sharing: { status: string }; ownership: { status: string } },
) {
  const title = result.metadata.status === 'updated' ? changes.metadata.title ?? null : null
  const snippet = result.metadata.status === 'updated' ? changes.metadata.snippet ?? null : null
  const description = result.metadata.status === 'updated' ? changes.metadata.description ?? null : null
  const tags = result.metadata.status === 'updated' && changes.metadata.tags ? changes.metadata.tags : null
  const access = result.sharing.status === 'updated' ? changes.access ?? null : null
  const owner = result.ownership.status === 'updated' ? changes.owner ?? null : null
  if (!title && snippet == null && description == null && !tags && !access && !owner) return
  await pool.query(
    `update items set
       title = coalesce($3, title),
       snippet = coalesce($4, snippet),
       description = coalesce($5, description),
       tags = coalesce($6, tags),
       access = coalesce($7, access),
       owner_username = coalesce($8, owner_username)
     where org_id = $1 and item_id = $2`,
    [orgId, itemId, title, snippet, description, tags, access, owner],
  ).catch(() => {})
}

async function notificationSummary(
  preparationError: string | null,
  context: Awaited<ReturnType<typeof prepareDeletionNotifications>> | null,
  deleted: { id: string; title: string }[],
  username: string,
) {
  try {
    if (preparationError) {
      return { notifications: [failedNotice(preparationError)] }
    }
    if (!context) return { notifications: [failedNotice('Notification preparation did not return a result.')] }
    return await sendDeletionNotifications(context, deleted, username)
  } catch {
    return { notifications: [failedNotice('Email notifications could not be completed.')] }
  }
}

function failedNotice(reason: string) {
  return { username: null, email: null, affected_items: [], status: 'failed', reason }
}

function readEditChanges(value: unknown): EditItemChanges | null {
  if (!isRecord(value) || Object.keys(value).some((key) => !['metadata', 'access', 'owner'].includes(key))) return null
  if (!isRecord(value.metadata) ||
      Object.keys(value.metadata).some((key) => !['title', 'snippet', 'description', 'tags'].includes(key))) {
    return null
  }
  const metadata: EditItemChanges['metadata'] = {}
  for (const key of ['title', 'snippet', 'description'] as const) {
    const field = value.metadata[key]
    if (field !== undefined) {
      if (typeof field !== 'string') return null
      metadata[key] = field
    }
  }
  if (value.metadata.tags !== undefined) {
    if (!Array.isArray(value.metadata.tags) || value.metadata.tags.some((tag) => typeof tag !== 'string')) return null
    metadata.tags = value.metadata.tags
  }
  const changes: EditItemChanges = { metadata }
  if (value.access !== undefined) {
    if (value.access !== 'private' && value.access !== 'org' && value.access !== 'public') return null
    changes.access = value.access
  }
  if (value.owner !== undefined) {
    if (typeof value.owner !== 'string' || value.owner.length > 200) return null
    changes.owner = value.owner
  }
  return changes
}

function readPortalUrl(value: unknown) {
  if (typeof value !== 'string') return null
  try {
    const url = new URL(value.trim())
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null
    return url.toString().replace(/\/$/, '')
  } catch {
    return null
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
