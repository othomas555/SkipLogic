begin;
set local lock_timeout='4s';
set local statement_timeout='12s';
revoke update(job_prefix) on public.subscribers from public,anon,authenticated;
create or replace function public.protect_job_reference()
returns trigger language plpgsql
set search_path to 'pg_catalog','public','pg_temp'
as $function$
declare v_prefix text;
begin
  if coalesce(current_setting('role',true),'') in ('anon','authenticated') then
    if tg_op='UPDATE' then
      if new.job_number is distinct from old.job_number then
        raise exception 'Job reference cannot be edited' using errcode='42501';
      end if;
      return new;
    end if;
    select btrim(job_prefix) into v_prefix from public.subscribers where id=new.subscriber_id;
    if nullif(v_prefix,'') is null or new.job_number is null
       or left(new.job_number,length(v_prefix)+1)<>v_prefix||'-'
       or substring(new.job_number from length(v_prefix)+2) !~ '^[0-9]+$' then
      raise exception 'Job reference must belong to your company' using errcode='42501';
    end if;
  end if;
  return new;
end
$function$;
create or replace trigger zz_protect_job_reference before insert or update on public.jobs
for each row execute function public.protect_job_reference();
revoke execute on function public.protect_job_reference() from public,anon,authenticated;
commit;
