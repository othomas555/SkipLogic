-- Release candidate. Apply during a controlled write pause, after backup.
-- No existing job reference is changed. Duplicate current prefixes or integer
-- overflow cause a transaction failure rather than silently reassigning jobs.
begin;
lock table public.subscribers, public.jobs, public.subscriber_job_counters in share row exclusive mode;
create unique index if not exists subscribers_unique_job_prefix
  on public.subscribers(lower(btrim(job_prefix)))
  where nullif(btrim(job_prefix),'') is not null;

-- Bring tenant counters forward past ALL existing references for that prefix,
-- including legacy references erroneously allocated to another subscriber.
-- Preserve the old AROC sequence high-water mark (e.g. destroyed/reserved jobs).
with prefix_floor as (
  select s.id, greatest(1,coalesce(max(
    case when substring(j.job_number from length(btrim(s.job_prefix))+2) ~ '^[0-9]+$'
      then substring(j.job_number from length(btrim(s.job_prefix))+2)::numeric end
  ),0)+1,
  case when upper(btrim(s.job_prefix))='AROC' then (select last_value+1 from public.job_number_seq) else 1 end
  )::integer as next_number
  from public.subscribers s
  left join public.jobs j on upper(left(j.job_number,length(btrim(s.job_prefix))+1))=upper(btrim(s.job_prefix)||'-')
  where nullif(btrim(s.job_prefix),'') is not null group by s.id,s.job_prefix
)
insert into public.subscriber_job_counters(subscriber_id,next_job_number)
  select id,next_number from prefix_floor
on conflict(subscriber_id) do update
set next_job_number=greatest(public.subscriber_job_counters.next_job_number,excluded.next_job_number), updated_at=now();

create or replace function public.alloc_job_number(p_subscriber_id uuid)
returns text language plpgsql security definer
set search_path to 'pg_catalog','public','pg_temp'
as $function$
declare
  v_prefix text;
  v_next integer;
  v_job_number text;
begin
  if not (coalesce(current_setting('role',true),'')='service_role'
    or (coalesce(current_setting('role',true),'') in ('none','postgres','supabase_admin')
      and session_user in ('postgres','supabase_admin')))
    and not exists (select 1 from public.profiles p
      where p.id=auth.uid() and p.subscriber_id=p_subscriber_id and p.is_active is true
        and p.role in ('owner','office','admin','platform_admin')) then
    raise exception 'Tenant access denied' using errcode='42501';
  end if;
  select btrim(job_prefix) into v_prefix from public.subscribers where id=p_subscriber_id;
  if nullif(v_prefix,'') is null then
    raise exception 'Company job reference prefix is not configured' using errcode='22023';
  end if;
  insert into public.subscriber_job_counters(subscriber_id,next_job_number)
    values(p_subscriber_id,1) on conflict(subscriber_id) do nothing;
  select greatest(next_job_number,1) into v_next
    from public.subscriber_job_counters where subscriber_id=p_subscriber_id for update;
  -- Greater-than-five-digit numbers must never be truncated. Skip any
  -- already-used reference (historical manual/import jobs).
  loop
    v_job_number:=v_prefix||'-'||lpad(v_next::text,greatest(5,length(v_next::text)),'0');
    exit when not exists(select 1 from public.jobs where job_number=v_job_number);
    v_next:=v_next+1;
  end loop;
  update public.subscriber_job_counters
    set next_job_number=v_next+1,updated_at=now() where subscriber_id=p_subscriber_id;
  return v_job_number;
end
$function$;
revoke execute on function public.alloc_job_number(uuid) from public,anon;
grant execute on function public.alloc_job_number(uuid) to authenticated,service_role;
create or replace function public.assign_job_number()
returns trigger language plpgsql
set search_path to 'pg_catalog','public','pg_temp'
as $function$
begin
  if nullif(btrim(new.job_number),'') is null then
    new.job_number:=public.alloc_job_number(new.subscriber_id);
  end if;
  return new;
end
$function$;
commit;
