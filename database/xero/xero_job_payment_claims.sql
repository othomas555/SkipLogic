-- Durable, server-only ledger for a single full direct-job Xero receipt.
begin;
create table if not exists public.xero_job_payment_claims (
  subscriber_id uuid not null references public.subscribers(id),
  job_id uuid not null references public.jobs(id),
  xero_tenant_id text not null,
  xero_invoice_id text not null,
  amount_pence integer not null check(amount_pence>0),
  payment_method text not null check(payment_method in ('cash','card')),
  account_key text not null check(length(account_key)>0),
  recorded_by uuid not null,
  recorded_reference text,
  payment_date date not null,
  xero_payment_id text,
  claimed_at timestamptz not null default now(),
  completed_at timestamptz,
  primary key(subscriber_id,job_id),
  unique(job_id),
  unique(xero_tenant_id,xero_invoice_id)
);
alter table public.xero_job_payment_claims enable row level security;
revoke all on public.xero_job_payment_claims from public,anon,authenticated;
grant select,insert,update on public.xero_job_payment_claims to service_role;
commit;