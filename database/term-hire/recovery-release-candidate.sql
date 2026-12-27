-- RELEASE CANDIDATE ONLY. Apply in isolated staging first. No existing rows changed.
begin;
alter table public.email_settings add column if not exists term_hire_grace_hours integer not null default 48 check(term_hire_grace_hours between 1 and 168),
 add column if not exists term_hire_xero_tax_rate_name text,
 add column if not exists term_hire_last_scan_at timestamptz,
 add column if not exists term_hire_scan_issue text,
 add column if not exists term_hire_last_dispatch_at timestamptz;
alter table public.email_outbox add column if not exists recovery_cycle date,
 add column if not exists recovery_kind text,
 add column if not exists recovery_body text,
 add column if not exists recovery_grace_hours integer,
 add column if not exists recovery_claimed_at timestamptz,
 add column if not exists recovery_delivered_at timestamptz,
 add column if not exists recovery_failed_at timestamptz,
 add column if not exists recovery_extension_id uuid;
create unique index if not exists term_hire_recovery_receipt_once on public.email_outbox(recovery_extension_id) where recovery_kind='receipt' and recovery_extension_id is not null;
create unique index if not exists term_hire_recovery_once on public.email_outbox(subscriber_id,job_id,recovery_cycle,template_key) where recovery_kind='reminder';
-- Keep the legacy mailbox intact; only server code may write the recovery metadata.
alter table public.email_outbox enable row level security;
revoke insert,update,delete on public.email_settings from anon,authenticated;
revoke insert,update,delete on public.email_templates from anon,authenticated;
revoke all on public.email_outbox from anon,authenticated;
grant select,insert,update,delete on public.email_outbox to service_role;
-- Protected payment and action records remain server-only.
alter table public.term_hire_actions enable row level security;
alter table public.term_hire_events enable row level security;
alter table public.term_hire_extensions enable row level security;
revoke all on public.term_hire_actions,public.term_hire_events,public.term_hire_extensions from public,anon,authenticated;
grant select,insert,update,delete on public.term_hire_actions,public.term_hire_events,public.term_hire_extensions to service_role;
-- Staging must verify existing column grants do not expose recovery payloads.
revoke select(recovery_body),update(recovery_body,recovery_cycle,recovery_kind,recovery_grace_hours,recovery_claimed_at,recovery_delivered_at,recovery_failed_at,recovery_extension_id) on public.email_outbox from anon,authenticated;
-- Current hire cycle, not historic reminder status. No scheduled-date fallback.
create or replace function public.term_hire_recovery_rows(p_tenant uuid)
returns table(id uuid,subscriber_id uuid,customer_id uuid,job_number text,job_status text,delivery_actual_date date,collection_actual_date date,cancelled_at timestamptz,collection_date date,term_hire_exempt boolean,term_hire_suppressed boolean,term_hire_auto_collection_due boolean,term_hire_status text,hire_end date,email text,phone text,customer_name text,site_postcode text,site_address text,skip_name text,notice_queued_at timestamptz,notice_accepted_at timestamptz,notice_failed_at timestamptz,notice_deadline timestamptz)
language sql stable security invoker set search_path=public,pg_temp as $$
 with base as (
 select j.*,c.email,c.phone,c.term_hire_exempt,coalesce(nullif(c.company_name,''),nullif(concat_ws(' ',c.first_name,c.last_name),''),'Unknown customer') as customer_name,
 coalesce(j.term_hire_end_date,j.term_hire_extended_until,j.delivery_actual_date+coalesce(case when c.term_hire_days_override>0 then c.term_hire_days_override end,case when s.term_hire_days>0 then s.term_hire_days end,case when e.term_hire_default_days>0 then e.term_hire_default_days end,14)) as hire_end,
 st.name as skip_name, e.term_hire_grace_hours
 from public.jobs j
 join public.subscribers s on s.id=j.subscriber_id
 left join public.customers c on c.id=j.customer_id and c.subscriber_id=j.subscriber_id
 left join public.email_settings e on e.subscriber_id=j.subscriber_id
 left join public.skip_types st on st.id=j.skip_type_id and st.subscriber_id=j.subscriber_id
 where j.subscriber_id=p_tenant and j.job_status='delivered' and j.delivery_actual_date is not null and j.collection_actual_date is null and j.cancelled_at is null
 )
 select b.id,b.subscriber_id,b.customer_id,b.job_number,b.job_status,b.delivery_actual_date,b.collection_actual_date,b.cancelled_at,b.collection_date,coalesce(b.term_hire_exempt,false),coalesce(b.term_hire_suppressed,false),coalesce(b.term_hire_auto_collection_due,false),b.term_hire_status,b.hire_end,b.email,b.phone,b.customer_name,b.site_postcode,concat_ws(', ',b.site_name,b.site_address_line1,b.site_address_line2,b.site_town,b.site_postcode),b.skip_name,
 o.created_at,o.sent_at,coalesce(o.recovery_failed_at,case when o.status='failed' and o.recovery_delivered_at is null then o.recovery_claimed_at end),
 least(case when o.recovery_failed_at is null and lower(trim(o.to_email))=lower(trim(b.email)) then o.recovery_delivered_at+make_interval(hours=>coalesce(o.recovery_grace_hours,48)) end,
 n.deadline)
 from base b
 left join lateral (select * from public.email_outbox x where x.subscriber_id=b.subscriber_id and x.job_id=b.id and x.customer_id=b.customer_id and x.recovery_kind='reminder' and x.template_key='term_hire_final_notice' and x.recovery_cycle=b.hire_end order by x.created_at desc limit 1) o on true
 left join lateral (select min((x.metadata->>'deadline')::timestamptz) as deadline from public.term_hire_events x where x.subscriber_id=b.subscriber_id and x.job_id=b.id and x.customer_id=b.customer_id and x.event_type='recovery_phone_notice' and x.metadata->>'cycle'=b.hire_end::text) n on true
 $$;
revoke all on function public.term_hire_recovery_rows(uuid) from public,anon,authenticated;
grant execute on function public.term_hire_recovery_rows(uuid) to service_role;

-- Serialize management overrides, verified telephone contact, and collection flagging.
create or replace function public.term_hire_recovery_action(p_tenant uuid,p_job uuid,p_actor uuid,p_action text,p_cycle date,p_reason text default null,p_days integer default null)
returns boolean language plpgsql security invoker set search_path=public,pg_temp as $$
declare r record; s record; role_name text; deadline timestamptz;
begin
 perform 1 from public.jobs where id=p_job and subscriber_id=p_tenant for update;
 if not found then return false; end if;
 select * into r from public.term_hire_recovery_rows(p_tenant) where id=p_job;
 if not found or r.hire_end is distinct from p_cycle or (p_action<>'call_note' and (r.collection_date is not null or r.term_hire_exempt or r.term_hire_suppressed or r.term_hire_status is not distinct from 'collection_requested')) then return false; end if;
 select * into s from public.email_settings where subscriber_id=p_tenant;
 if not found or not s.term_hire_enabled then return false; end if;
 if p_action='awaiting_collection' then
   if p_actor is not null or not s.term_hire_auto_book_collection or r.hire_end>(timezone('Europe/London',now())::date) or r.notice_deadline is null or r.notice_deadline>now() then return false; end if;
   if r.term_hire_auto_collection_due then return true; end if;
   update public.jobs set term_hire_auto_collection_due=true,term_hire_status='awaiting_collection' where id=p_job and subscriber_id=p_tenant;
 elsif p_action in ('phone_notice','call_note','free_extension') then
   select role into role_name from public.profiles where id=p_actor and subscriber_id=p_tenant and is_active=true;
   if role_name is null or role_name not in ('owner','platform_admin','admin','office') or length(trim(coalesce(p_reason,'')))<3 or length(p_reason)>1000 then return false; end if;
   if p_action='free_extension' then
     if role_name not in ('owner','platform_admin') or p_days is null or p_days not between 1 and 90 then return false; end if;
     update public.jobs set term_hire_end_date=greatest(r.hire_end,(timezone('Europe/London',now())::date))+p_days,term_hire_extended_until=greatest(r.hire_end,(timezone('Europe/London',now())::date))+p_days,term_hire_auto_collection_due=false,term_hire_status='extended' where id=p_job and subscriber_id=p_tenant;
   elsif p_action='phone_notice' then
     if r.hire_end>(timezone('Europe/London',now())::date) or r.notice_deadline is not null then return false; end if;
     deadline=now()+make_interval(hours=>s.term_hire_grace_hours);
   end if;
 else return false;
 end if;
 insert into public.term_hire_events(subscriber_id,job_id,customer_id,channel,event_type,metadata)
 values(p_tenant,p_job,r.customer_id,'system','recovery_'||p_action,jsonb_build_object('actor',p_actor,'cycle',p_cycle,'reason',p_reason,'days',p_days,'deadline',deadline));
 return true;
end $$;
revoke all on function public.term_hire_recovery_action(uuid,uuid,uuid,text,date,text,integer) from public,anon,authenticated;
grant execute on function public.term_hire_recovery_action(uuid,uuid,uuid,text,date,text,integer) to service_role;

-- Ordinary browser writes cannot extend an already delivered hire or bypass its collection flag.
create or replace function public.protect_term_hire_control() returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
begin
 if current_user in ('authenticated','anon') then
   if tg_table_name='jobs' and (new.term_hire_end_date is distinct from old.term_hire_end_date or new.term_hire_extended_until is distinct from old.term_hire_extended_until or new.hire_extension_days is distinct from old.hire_extension_days or new.term_hire_auto_collection_due is distinct from old.term_hire_auto_collection_due or new.term_hire_suppressed is distinct from old.term_hire_suppressed or new.term_hire_status is distinct from old.term_hire_status) then
     raise exception 'Hire changes require the protected office API' using errcode='42501';
   end if;
 end if;
 return new;
end $$;
drop trigger if exists protect_term_hire_control on public.jobs;
create trigger protect_term_hire_control before update on public.jobs for each row execute function public.protect_term_hire_control();
create or replace function public.protect_customer_hire_policy() returns trigger language plpgsql security invoker set search_path=public,pg_temp as $$
begin
 if current_user in ('authenticated','anon') and ((tg_op='INSERT' and (new.term_hire_exempt is true or new.term_hire_days_override is not null)) or (tg_op='UPDATE' and (new.term_hire_exempt is distinct from old.term_hire_exempt or new.term_hire_days_override is distinct from old.term_hire_days_override))) then
  if not exists(select 1 from public.profiles where id=auth.uid() and subscriber_id=new.subscriber_id and is_active and role in ('owner','platform_admin')) then
   raise exception 'Company owner required to change customer hire policy' using errcode='42501';
  end if;
 end if;
 return new;
end $$;
drop trigger if exists protect_customer_hire_policy on public.customers;
create trigger protect_customer_hire_policy before insert or update on public.customers for each row execute function public.protect_customer_hire_policy();
-- Connected payment intent: one checkout per hire cycle, no duplicate charges across reminder links.
alter table public.term_hire_extensions add column if not exists recovery_cycle date,
 add column if not exists recovery_account_id text,
 add column if not exists recovery_expected_pence integer,
 add column if not exists recovery_review boolean not null default false,
 add column if not exists recovery_live boolean,
 add column if not exists recovery_xero_invoice_claimed_at timestamptz,
 add column if not exists recovery_xero_payment_claimed_at timestamptz,
 add column if not exists recovery_xero_tenant_id text,
 add column if not exists recovery_xero_contact_id text,
 add column if not exists recovery_xero_account_key text,
 add column if not exists recovery_xero_sales_code text,
 add column if not exists recovery_xero_tax_type text,
 add column if not exists recovery_xero_payment_id text,
 add column if not exists recovery_xero_state text,
 add column if not exists recovery_xero_error text;
create unique index if not exists recovery_one_checkout_per_cycle on public.term_hire_extensions(subscriber_id,job_id,recovery_cycle) where recovery_cycle is not null;
create or replace function public.term_hire_recovery_payment(p_session text,p_account text,p_amount integer,p_intent text,p_live boolean)
returns text language plpgsql security invoker set search_path=public,pg_temp as $$
declare x record; r record; next_end date; result text;
begin
 select * into x from public.term_hire_extensions where stripe_session_id=p_session and recovery_account_id=p_account for update;
 if not found or x.recovery_expected_pence is distinct from p_amount or p_amount<=0 or p_live is null or (p_live and left(p_session,8)<>'cs_live_') or (not p_live and left(p_session,8)<>'cs_test_') or nullif(p_intent,'') is null then return 'invalid'; end if;
 if x.status='paid' then
   if x.recovery_live is distinct from p_live or x.stripe_payment_intent_id is distinct from p_intent then return 'invalid'; end if;
   return case when x.recovery_review then 'review' else 'paid' end;
 end if;
 if x.status<>'pending' then return 'invalid'; end if;
 perform 1 from public.jobs where id=x.job_id and subscriber_id=x.subscriber_id for update;
 select * into r from public.term_hire_recovery_rows(x.subscriber_id) where id=x.job_id;
 if not p_live then
   -- Never let a test payment extend a live hire. Isolated staging may exercise review.
   result='review';
 elsif not found or r.hire_end is distinct from x.recovery_cycle or r.customer_id is distinct from x.customer_id or r.collection_date is not null or r.term_hire_exempt or r.term_hire_suppressed or r.term_hire_status is not distinct from 'collection_requested' then
   result='review';
 else
   next_end=greatest(r.hire_end,(timezone('Europe/London',now())::date))+(x.weeks*7);
   update public.jobs set term_hire_end_date=next_end,term_hire_extended_until=next_end,hire_extension_days=coalesce(hire_extension_days,0)+x.weeks*7,term_hire_auto_collection_due=false,term_hire_status='extended',term_hire_extension_pending=false,term_hire_extension_pending_at=null where id=x.job_id and subscriber_id=x.subscriber_id;
   result='paid';
 end if;
 update public.term_hire_extensions set status='paid',paid_at=now(),amount=p_amount::numeric/100,stripe_payment_intent_id=p_intent,new_hire_end_date=case when result='paid' then next_end else new_hire_end_date end,recovery_review=(result='review'),recovery_live=p_live,recovery_xero_state=case when result='paid' and p_live then 'pending' else 'review' end where id=x.id;
 -- Payment application and the confirmation outbox entry are one transaction, exactly once.
 if result='paid' and nullif(trim(r.email),'') is not null then
   insert into public.email_outbox(subscriber_id,job_id,customer_id,template_key,to_email,subject_snapshot,status,provider,recovery_cycle,recovery_kind,recovery_body,recovery_extension_id)
   values(x.subscriber_id,x.job_id,x.customer_id,'term_hire_extension_confirmation',trim(r.email),'Your skip hire extension is confirmed','pending','resend',next_end,'receipt',
     '<p>Job: '||replace(replace(replace(coalesce(r.job_number,''),'&','&amp;'),'<','&lt;'),'>','&gt;')||'</p><p>Thank you. Your skip hire extension payment of £'||to_char(p_amount::numeric/100,'FM999999990.00')||' has been received.</p><p>Your new hire end date is '||to_char(next_end,'DD Mon YYYY')||'. Please contact the office if you need assistance.</p>',x.id)
   on conflict (recovery_extension_id) where recovery_kind='receipt' and recovery_extension_id is not null do nothing;
 end if;
 insert into public.term_hire_events(subscriber_id,job_id,customer_id,channel,event_type,metadata) values(x.subscriber_id,x.job_id,x.customer_id,'stripe','recovery_payment_'||result,jsonb_build_object('cycle',x.recovery_cycle,'amount',p_amount::numeric/100,'session_id',p_session,'live',p_live));
 return result;
end $$;
revoke all on function public.term_hire_recovery_payment(text,text,integer,text,boolean) from public,anon,authenticated;
grant execute on function public.term_hire_recovery_payment(text,text,integer,text,boolean) to service_role;

-- Customer requests collection without promising a date; only a matching current token is valid.
create or replace function public.term_hire_customer_collection(p_job uuid,p_token text)
returns boolean language plpgsql security invoker set search_path=public,pg_temp as $$
declare a record; r record;
begin
 select * into a from public.term_hire_actions where job_id=p_job and token=p_token and action_type='book_collection' and status in ('active','completed') and expires_at>now() for update;
 if not found or a.metadata->>'recovery_cycle' is null then return false; end if;
 perform 1 from public.jobs where id=p_job and subscriber_id=a.subscriber_id for update;
 select * into r from public.term_hire_recovery_rows(a.subscriber_id) where id=p_job;
 if not found or r.customer_id is distinct from a.customer_id or r.hire_end::text is distinct from a.metadata->>'recovery_cycle' then return false; end if;
 if a.status='completed' then return r.collection_date is not null or r.term_hire_status is not distinct from 'collection_requested'; end if;
 update public.jobs set term_hire_auto_collection_due=true,term_hire_status='collection_requested' where id=p_job and subscriber_id=a.subscriber_id and collection_date is null;
 update public.term_hire_actions set status='completed',used_at=now() where id=a.id;
 insert into public.term_hire_events(subscriber_id,job_id,customer_id,channel,event_type,metadata) values(a.subscriber_id,p_job,a.customer_id,'link','recovery_collection_requested',jsonb_build_object('cycle',r.hire_end));
 return true;
end $$;
revoke all on function public.term_hire_customer_collection(uuid,text) from public,anon,authenticated;
grant execute on function public.term_hire_customer_collection(uuid,text) to service_role;
-- Verify a receipt against the immutable, applied live payment and current customer identity.
create or replace function public.term_hire_receipt_valid(p_outbox uuid,p_tenant uuid)
returns boolean language sql stable security invoker set search_path=public,pg_temp as $$
 select exists(select 1 from public.email_outbox o join public.term_hire_extensions e on e.id=o.recovery_extension_id and e.subscriber_id=o.subscriber_id and e.job_id=o.job_id and e.customer_id=o.customer_id
 join public.customers c on c.id=e.customer_id and c.subscriber_id=e.subscriber_id
 where o.id=p_outbox and o.subscriber_id=p_tenant and o.recovery_kind='receipt' and o.template_key='term_hire_extension_confirmation' and e.status='paid' and e.recovery_live is true and not e.recovery_review and e.new_hire_end_date=o.recovery_cycle and lower(trim(c.email))=lower(trim(o.to_email)));
 $$;
revoke all on function public.term_hire_receipt_valid(uuid,uuid) from public,anon,authenticated;
grant execute on function public.term_hire_receipt_valid(uuid,uuid) to service_role;
-- Per-company health summary (excludes explicit test previews and preserves old queue counts).
create or replace function public.term_hire_recovery_health(p_tenant uuid)
returns jsonb language sql stable security invoker set search_path=public,pg_temp as $$
 select jsonb_build_object(
 'legacy_pending',count(*) filter (where recovery_cycle is null and status in ('pending','queued')),
 'queued',count(*) filter (where recovery_cycle is not null and recovery_kind in ('reminder','receipt') and status in ('pending','queued')),
 'stale_queued',count(*) filter (where recovery_cycle is not null and recovery_kind in ('reminder','receipt') and status in ('pending','queued') and created_at<now()-interval '24 hours'),
 'failed30',count(*) filter (where recovery_cycle is not null and recovery_kind in ('reminder','receipt') and created_at>=now()-interval '30 days' and (recovery_failed_at is not null or (status='failed' and recovery_delivered_at is null))),
 'unconfirmed30',count(*) filter (where recovery_cycle is not null and recovery_kind in ('reminder','receipt') and sent_at>=now()-interval '30 days' and recovery_delivered_at is null and recovery_failed_at is null),
 'latest_accepted_at',max(sent_at) filter(where recovery_cycle is not null and recovery_kind in ('reminder','receipt')),
 'latest_delivered_at',max(recovery_delivered_at) filter(where recovery_cycle is not null and recovery_kind in ('reminder','receipt'))
 ) from public.email_outbox where subscriber_id=p_tenant
 $$;
revoke all on function public.term_hire_recovery_health(uuid) from public,anon,authenticated;
grant execute on function public.term_hire_recovery_health(uuid) to service_role;
commit;
