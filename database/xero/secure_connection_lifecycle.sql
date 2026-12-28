-- Release candidate: apply before deploying Xero lifecycle code.
-- Never automatically resolve an existing duplicate organisation.
begin;
alter table public.xero_connections alter column tenant_id drop not null;
alter table public.xero_connections
  add column if not exists connection_revision uuid not null default gen_random_uuid(),
  add column if not exists refresh_lease_id uuid,
  add column if not exists refresh_lease_until timestamptz;
create unique index if not exists xero_connections_unique_selected_tenant
  on public.xero_connections(tenant_id) where tenant_id is not null;
alter table public.xero_connections enable row level security;
revoke all on public.xero_connections from public, anon, authenticated;
grant select,insert,update,delete on public.xero_connections to service_role;
commit;
