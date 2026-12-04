-- Optional per-connection proxy. Empty means the machine-wide proxy settings, if any, are used.
alter table connections add column if not exists http_proxy text;
alter table connections add column if not exists https_proxy text;
