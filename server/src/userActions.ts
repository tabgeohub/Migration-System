import type { Request, Response } from 'express'
import { runUserOperation } from './collector.js'
import { pool } from './db.js'

const operations = new Set([
  'get_user_inventory',
  'create_user',
  'update_user',
  'delete_user',
  'enable_user',
  'disable_user',
])

export async function userOperation(req: Request, res: Response) {
  const portalUrl = readPortalUrl(req.body?.portal_url)
  const requestedUsername = typeof req.body?.username === 'string' ? req.body.username.trim() : ''
  const password = typeof req.body?.password === 'string' ? req.body.password : ''
  const operation = typeof req.body?.operation === 'string' ? req.body.operation : ''
  const args = isRecord(req.body?.args) ? req.body.args : null
  if (!portalUrl) {
    res.status(400).json({ error: 'A valid portal URL is required.' })
    return
  }
  if (!password) {
    res.status(400).json({ error: 'Enter the password for the saved portal account.' })
    return
  }
  if (!operations.has(operation) || !args) {
    res.status(400).json({ error: 'Unknown user operation.' })
    return
  }
  if (JSON.stringify(args).length > 100_000) {
    res.status(400).json({ error: 'The user operation is too large.' })
    return
  }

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
  if (!org?.username) {
    res.status(404).json({ error: 'The ArcGIS account for this portal is unavailable.' })
    return
  }
  let username = org.username
  if (requestedUsername) {
    const saved = await pool.query<{ username: string }>(
      `select username from connections
       where portal_url = $1 and lower(username) = lower($2)
       limit 1`,
      [portalUrl, requestedUsername],
    )
    if (!saved.rows[0]) {
      res.status(404).json({ error: 'That account is not saved on this portal.' })
      return
    }
    username = saved.rows[0].username
  }

  try {
    const result = await runUserOperation({
      portalUrl,
      username,
      password,
      operation,
      args,
    })
    await rememberUserChange(org.org_id, operation, args, result)
    const target = targetUsername(operation, args)
    await pool.query(
      `insert into activity_events (actor, action, target) values ($1, $2, $3)`,
      [req.auth?.username ?? 'operator', userActionLabel(operation), `${target} · ${portalUrl}`],
    )
    res.json(result)
  } catch (error) {
    res.status(502).json({ error: error instanceof Error ? error.message : 'The user operation failed.' })
  }
}

async function rememberUserChange(
  orgId: string,
  operation: string,
  args: Record<string, unknown>,
  result: unknown,
) {
  if (!isRecord(result)) return
  try {
    if (operation === 'enable_user' || operation === 'disable_user') {
      const rows = Array.isArray(result.results) ? result.results : []
      for (const row of rows) {
        if (!isRecord(row) || row.success !== true || typeof row.username !== 'string') continue
        await pool.query(
          `update users set disabled = $3 where org_id = $1 and lower(username) = lower($2)`,
          [orgId, row.username, operation === 'disable_user'],
        )
      }
    }
    if (operation === 'update_user' && result.success === true && typeof args.username === 'string') {
      const changes = isRecord(args.changes) ? args.changes : {}
      const fullName = typeof changes.fullname === 'string' ? changes.fullname : null
      const email = typeof changes.email === 'string' ? changes.email : null
      if (fullName || email) {
        await pool.query(
          `update users set
             full_name = coalesce($3, full_name),
             email = coalesce($4, email)
           where org_id = $1 and lower(username) = lower($2)`,
          [orgId, args.username, fullName, email],
        )
      }
    }
    if (operation === 'delete_user' && result.success === true && typeof args.username === 'string') {
      await pool.query(
        `delete from users where org_id = $1 and lower(username) = lower($2)`,
        [orgId, args.username],
      )
    }
  } catch {
    // The portal change already succeeded. A local inventory row can wait for the next collection.
  }
}

function targetUsername(operation: string, args: Record<string, unknown>) {
  if (typeof args.username === 'string' && args.username) return args.username
  if (operation === 'create_user' && isRecord(args.users) && typeof args.users.username === 'string') {
    return args.users.username
  }
  return 'user'
}

function userActionLabel(operation: string) {
  if (operation === 'create_user') return 'added a portal user'
  if (operation === 'update_user') return 'edited a portal user'
  if (operation === 'delete_user') return 'deleted a portal user'
  if (operation === 'enable_user') return 'enabled a portal user'
  if (operation === 'disable_user') return 'disabled a portal user'
  return 'viewed a portal user'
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
