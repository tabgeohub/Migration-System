import { useEffect, useState, type FormEvent, type ReactNode } from 'react'
import { api } from '../api'
import { StatusPill } from '../components/ui'
import { blank, formatWhen } from '../format'
import type { UserRow } from '../types'

export type UserActionMode = 'add' | 'view' | 'edit' | 'delete' | 'enable' | 'disable'

type ConnectionChoice = { id: string; name: string; portal_url: string; username: string }

const titles: Record<UserActionMode, string> = {
  add: 'Add user',
  view: 'View user',
  edit: 'Edit user',
  delete: 'Delete user',
  enable: 'Enable user',
  disable: 'Disable user',
}

export function UserActionDialog({
  mode,
  user,
  portalUrl,
  onClose,
  onChanged,
}: {
  mode: UserActionMode
  user?: UserRow
  portalUrl: string
  onClose: () => void
  onChanged: () => void
}) {
  const [portal, setPortal] = useState(portalUrl)
  const [account, setAccount] = useState('')
  const [connections, setConnections] = useState<ConnectionChoice[]>([])
  const [username, setUsername] = useState('')
  const [accountPassword, setAccountPassword] = useState('')
  const [firstName, setFirstName] = useState('')
  const [lastName, setLastName] = useState('')
  const [fullName, setFullName] = useState(user?.full_name ?? '')
  const [email, setEmail] = useState(user?.email ?? '')
  const [description, setDescription] = useState('')
  const [role, setRole] = useState(user?.role_name ?? '')
  const [userType, setUserType] = useState(user?.user_type ?? '')
  const [reassignTo, setReassignTo] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const [panel, setPanel] = useState<UserActionMode>(mode)
  const [profile, setProfile] = useState(user)

  useEffect(() => {
    if (mode !== 'add' || portalUrl) return
    let active = true
    api<{ items: ConnectionChoice[] }>('/connections')
      .then((result) => {
        if (!active) return
        setConnections(result.items)
        if (result.items.length === 1) {
          setPortal(result.items[0].portal_url)
          setAccount(result.items[0].username)
        }
      })
      .catch((caught: unknown) => {
        if (active) setError(caught instanceof Error ? caught.message : 'Could not load connections.')
      })
    return () => {
      active = false
    }
  }, [mode, portalUrl])

  async function submit(event: FormEvent) {
    event.preventDefault()
    const args = buildArgs(panel, {
      username: user?.username || username,
      accountPassword,
      firstName,
      lastName,
      fullName,
      email,
      description,
      role,
      userType,
      reassignTo,
      original: profile,
    })
    if (panel === 'edit' && isRecord(args.changes) && Object.keys(args.changes).length === 0) {
      setError('Change at least one field.')
      return
    }
    setBusy(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const result = await api<unknown>('/user-operations', {
        method: 'POST',
        body: JSON.stringify({
          portal_url: portal,
          ...(account ? { username: account } : {}),
          password,
          operation: operationName(panel),
          args,
        }),
      })
      const outcome = describeResult(result)
      if (!outcome.ok) {
        setError(outcome.message)
        return
      }
      setNotice(outcome.message)
      onChanged()
      if (panel === 'delete') {
        onClose()
        return
      }
      if (profile && (panel === 'disable' || panel === 'enable')) {
        setProfile({ ...profile, disabled: panel === 'disable' })
      }
      if (profile && panel === 'edit') {
        setProfile({
          ...profile,
          full_name: fullName.trim() || profile.full_name,
          email: email.trim() || profile.email,
          role_name: role.trim() || profile.role_name,
          user_type: userType.trim() || profile.user_type,
        })
      }
      setPanel('view')
      setPassword('')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'The user operation failed.')
    } finally {
      setBusy(false)
    }
  }

  function choose(next: UserActionMode) {
    setPanel((current) => (current === next ? 'view' : next))
    setError(undefined)
    setNotice(undefined)
  }

  const viewing = mode === 'view' && profile
  const changing = panel === 'edit' || panel === 'delete' || panel === 'disable' || panel === 'enable'

  return (
    <div
      className="dialog-backdrop-enter fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-ink/30 px-4 py-12"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="user-action-title"
        className="dialog-panel-enter w-full max-w-lg rounded-xl border border-line bg-card px-5 py-4 shadow-xl"
        onClick={(event) => event.stopPropagation()}
      >
        <h2 id="user-action-title" className="text-lg font-semibold text-ink">{titles[viewing ? panel : mode]}</h2>
        <p className="mt-1 text-sm text-muted">
          {profile ? profile.username : 'Creates the account in the portal that was last read by a saved connection.'}
        </p>
        {viewing && (
          <>
            <dl className="mt-4 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 rounded-lg bg-paper px-3 py-2 text-sm">
              <Detail label="Name" value={profile.full_name} />
              <Detail label="Email" value={blank(profile.email)} />
              <Detail label="User type" value={blank(profile.user_type)} />
              <Detail label="Role" value={blank(profile.role_name)} />
              <Detail label="Last login" value={formatWhen(profile.last_login_at)} />
              <Detail label="Activity" value={activityLabel(profile.activity_status)} />
              <Detail label="Items" value={String(profile.items_owned)} />
              <div className="contents">
                <dt className="text-muted">Status</dt>
                <dd><StatusPill value={profile.disabled ? 'disabled' : 'active'} /></dd>
              </div>
            </dl>
            <div className="mt-4 flex items-center gap-2">
              <IconButton label="Edit" active={panel === 'edit'} onClick={() => choose('edit')}>
                <PencilIcon />
              </IconButton>
              <IconButton
                label={profile.disabled ? 'Enable' : 'Disable'}
                active={panel === 'enable' || panel === 'disable'}
                onClick={() => choose(profile.disabled ? 'enable' : 'disable')}
              >
                {profile.disabled ? <EnableIcon /> : <DisableIcon />}
              </IconButton>
              <IconButton label="Delete" danger active={panel === 'delete'} onClick={() => choose('delete')}>
                <TrashIcon />
              </IconButton>
            </div>
          </>
        )}
        {(mode === 'add' || changing) && (
        <form className="mt-4 space-y-3" onSubmit={submit}>
          {mode === 'add' && !portalUrl && (
            <Field label="Portal">
              {connections.length > 0 ? (
                <select
                  required
                  value={connections.find((connection) => connection.portal_url === portal && connection.username === account)?.id ?? ''}
                  onChange={(event) => {
                    const selected = connections.find((connection) => connection.id === event.target.value)
                    setPortal(selected?.portal_url ?? '')
                    setAccount(selected?.username ?? '')
                  }}
                  className={inputClass}
                >
                  <option value="">Choose a portal</option>
                  {connections.map((connection) => (
                    <option key={connection.id} value={connection.id}>
                      {connection.name} · {connection.username}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  required
                  type="url"
                  value={portal}
                  onChange={(event) => setPortal(event.target.value)}
                  placeholder="https://host/portal"
                  className={inputClass}
                />
              )}
            </Field>
          )}
          {mode === 'add' && (
            <>
              <Field label="Username">
                <input required minLength={6} maxLength={24} value={username} onChange={(event) => setUsername(event.target.value)} className={inputClass} />
              </Field>
              <Field label="Account password">
                <input required minLength={8} type="password" autoComplete="new-password" value={accountPassword} onChange={(event) => setAccountPassword(event.target.value)} className={inputClass} />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="First name">
                  <input required value={firstName} onChange={(event) => setFirstName(event.target.value)} className={inputClass} />
                </Field>
                <Field label="Last name">
                  <input required value={lastName} onChange={(event) => setLastName(event.target.value)} className={inputClass} />
                </Field>
              </div>
            </>
          )}
          {(mode === 'add' || panel === 'edit') && (
            <>
              {panel === 'edit' && (
                <Field label="Full name">
                  <input value={fullName} onChange={(event) => setFullName(event.target.value)} className={inputClass} />
                </Field>
              )}
              <Field label="Email">
                <input required={mode === 'add'} type="email" value={email} onChange={(event) => setEmail(event.target.value)} className={inputClass} />
              </Field>
              {panel === 'edit' && (
                <Field label="Description">
                  <textarea value={description} onChange={(event) => setDescription(event.target.value)} className={inputClass} rows={3} />
                </Field>
              )}
              <div className="grid grid-cols-2 gap-3">
                <Field label="Role">
                  <input value={role} onChange={(event) => setRole(event.target.value)} placeholder="org_user" className={inputClass} />
                </Field>
                <Field label="User type">
                  <input value={userType} onChange={(event) => setUserType(event.target.value)} className={inputClass} />
                </Field>
              </div>
            </>
          )}
          {panel === 'delete' && (
            <Field label="Reassign content to">
              <input value={reassignTo} onChange={(event) => setReassignTo(event.target.value)} placeholder="Leave empty to refuse when the user owns items" className={inputClass} />
            </Field>
          )}
          {(panel === 'delete' || panel === 'enable' || panel === 'disable') && (
            <p className="rounded-lg bg-paper px-3 py-2 text-sm text-muted">
              {panel === 'delete'
                ? 'Deletion is refused while this account still owns items, unless those items are reassigned. The portal does not delete the items from here.'
                : `${panel === 'enable' ? 'Enable' : 'Disable'} ${profile?.username ?? 'this account'} in the portal.`}
            </p>
          )}
          <Field label="Password for the saved portal account">
            <input required type="password" autoComplete="current-password" value={password} onChange={(event) => setPassword(event.target.value)} className={inputClass} />
          </Field>
          {error && <p className="text-sm text-danger">{error}</p>}
          {notice && <p className="text-sm text-ink">{notice}</p>}
          <div className="flex justify-end gap-2 pt-1">
            <button type="button" onClick={onClose} className="rounded-lg border border-line px-3 py-1.5 text-sm text-ink">
              Close
            </button>
            <button type="submit" disabled={busy} className="rounded-lg bg-teal px-3 py-1.5 text-sm text-white disabled:opacity-60">
              {busy ? 'Working…' : panel === 'delete' ? 'Delete' : panel === 'disable' ? 'Disable' : panel === 'enable' ? 'Enable' : 'Save'}
            </button>
          </div>
        </form>
        )}
        {viewing && !changing && (
          <div className="mt-4 flex justify-end">
            {notice && <p className="mr-auto self-center text-sm text-ink">{notice}</p>}
            <button type="button" onClick={onClose} className="rounded-lg border border-line px-3 py-1.5 text-sm text-ink">
              Close
            </button>
          </div>
        )}
      </div>
    </div>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block text-sm text-muted">
      {label}
      <div className="mt-1">{children}</div>
    </label>
  )
}

const inputClass = 'block w-full rounded-lg border border-line bg-card px-3 py-2 text-sm text-ink'

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="contents">
      <dt className="text-muted">{label}</dt>
      <dd className="text-ink">{value}</dd>
    </div>
  )
}

function activityLabel(status: UserRow['activity_status']) {
  if (status === 'active') return 'Active'
  if (status === 'inactive') return 'Inactive'
  if (status === 'never_logged_in') return 'Never logged in'
  return 'Unknown'
}

export function UserViewButton({ onClick }: { onClick: () => void }) {
  return (
    <IconButton label="View" onClick={onClick}>
      <EyeIcon />
    </IconButton>
  )
}

function IconButton({
  label,
  onClick,
  active = false,
  danger = false,
  children,
}: {
  label: string
  onClick: () => void
  active?: boolean
  danger?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      aria-pressed={active}
      onClick={onClick}
      className={`rounded-md border p-1.5 transition ${
        danger
          ? active
            ? 'border-danger bg-danger text-white'
            : 'border-line text-danger hover:border-danger hover:bg-danger hover:text-white'
          : active
            ? 'border-teal bg-teal text-white'
            : 'border-line text-ink hover:border-teal hover:text-teal'
      }`}
    >
      {children}
    </button>
  )
}

function EyeIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6S2 12 2 12Z" />
      <circle cx="12" cy="12" r="2.5" />
    </svg>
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

function DisableIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <circle cx="12" cy="12" r="8" />
      <path d="m7 7 10 10" />
    </svg>
  )
}

function EnableIcon() {
  return (
    <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <circle cx="12" cy="12" r="8" />
      <path d="m8.5 12.5 2.5 2.5 4.5-5" />
    </svg>
  )
}

function operationName(mode: UserActionMode) {
  if (mode === 'add') return 'create_user'
  if (mode === 'view') return 'get_user_inventory'
  if (mode === 'edit') return 'update_user'
  if (mode === 'enable') return 'enable_user'
  if (mode === 'disable') return 'disable_user'
  return 'delete_user'
}

function buildArgs(mode: UserActionMode, input: {
  username: string
  accountPassword: string
  firstName: string
  lastName: string
  fullName: string
  email: string
  description: string
  role: string
  userType: string
  reassignTo: string
  original?: UserRow
}) {
  if (mode === 'view' || mode === 'enable' || mode === 'disable') return { username: input.username }
  if (mode === 'delete') {
    return input.reassignTo.trim()
      ? { username: input.username, reassign_to: input.reassignTo.trim() }
      : { username: input.username }
  }
  if (mode === 'add') {
    const users: Record<string, string> = {
      username: input.username.trim(),
      password: input.accountPassword,
      firstname: input.firstName.trim(),
      lastname: input.lastName.trim(),
      email: input.email.trim(),
    }
    if (input.role.trim()) users.role = input.role.trim()
    if (input.userType.trim()) users.user_type = input.userType.trim()
    return { users, use_defaults: true }
  }
  const changes: Record<string, string> = {}
  if (input.fullName.trim() && input.fullName.trim() !== (input.original?.full_name ?? '')) changes.fullname = input.fullName.trim()
  if (input.email.trim() && input.email.trim() !== (input.original?.email ?? '')) changes.email = input.email.trim()
  if (input.description.trim()) changes.description = input.description.trim()
  if (input.role.trim() && input.role.trim() !== (input.original?.role_name ?? '')) changes.role = input.role.trim()
  if (input.userType.trim() && input.userType.trim() !== (input.original?.user_type ?? '')) changes.user_type = input.userType.trim()
  return { username: input.username, changes }
}

function describeResult(value: unknown) {
  if (!isRecord(value)) return { ok: true, message: 'Finished.' }
  if (typeof value.success === 'boolean' && typeof value.message === 'string') {
    return { ok: value.success, message: value.message }
  }
  if (Array.isArray(value.results)) {
    const lines = value.results.flatMap((row) => {
      if (!isRecord(row) || typeof row.message !== 'string') return []
      return [typeof row.username === 'string' ? `${row.username}: ${row.message}` : row.message]
    })
    const failed = value.results.filter((row) => isRecord(row) && row.success === false).length
    return {
      ok: failed === 0 && value.success !== false,
      message: lines.join(' ') || (failed === 0 ? 'Finished.' : 'The portal rejected the change.'),
    }
  }
  return { ok: value.success !== false, message: 'Finished.' }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
