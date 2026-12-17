-- One license snapshot per organization, plus the changes found against the
-- previous snapshot and the current unused, disabled, and total rows.

create table if not exists license_snapshots (
  org_id uuid primary key references organizations (org_id) on delete cascade,
  taken_at timestamptz not null,
  problems jsonb not null default '[]'::jsonb,
  payload jsonb not null
);

create table if not exists license_changes (
  change_id uuid primary key default gen_random_uuid(),
  org_id uuid not null references organizations (org_id) on delete cascade,
  username text not null,
  kind text not null,
  app text not null default '',
  item text not null default '',
  change text not null,
  old_value text,
  new_value text,
  source text not null default '',
  reason text not null default '',
  found_at timestamptz not null
);

create index if not exists license_changes_org_found_idx
  on license_changes (org_id, found_at desc);

create table if not exists license_unused (
  org_id uuid not null references organizations (org_id) on delete cascade,
  username text not null,
  kind text not null,
  app text not null default '',
  item text not null default '',
  usage text not null,
  last_login text,
  first_seen text,
  offline boolean not null default false,
  disabled boolean,
  primary key (org_id, username, kind, app, item)
);

create table if not exists license_disabled (
  org_id uuid not null references organizations (org_id) on delete cascade,
  username text not null,
  user_type text,
  licenses text not null default '',
  primary key (org_id, username)
);

create table if not exists license_totals (
  org_id uuid not null references organizations (org_id) on delete cascade,
  kind text not null,
  app text not null default '',
  item text not null default '',
  total integer,
  assigned integer not null,
  available integer,
  primary key (org_id, kind, app, item)
);
