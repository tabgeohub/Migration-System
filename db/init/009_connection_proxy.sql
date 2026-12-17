alter table connections add column if not exists http_proxy text;
alter table connections add column if not exists https_proxy text;
