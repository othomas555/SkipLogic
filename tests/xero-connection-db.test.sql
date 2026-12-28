-- Run on disposable full-schema staging only; no provider requests.
begin;
do $test$
declare a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); org text:=gen_random_uuid()::text;
  revision uuid; lease uuid:=gen_random_uuid(); n integer;
begin
  insert into public.subscribers(id,name,job_prefix,subscription_status) values(a,'Xero fixture A','XFA','active'),(b,'Xero fixture B','XFB','active');
  insert into public.xero_connections(subscriber_id,tenant_id,access_token,refresh_token,expires_at)
    values(a,null,'fixture-a','fixture-refresh-a',now()+interval '30 minutes'),
          (b,null,'fixture-b','fixture-refresh-b',now()+interval '30 minutes');
  update public.xero_connections set tenant_id=org where subscriber_id=a returning connection_revision into revision;
  begin
    update public.xero_connections set tenant_id=org where subscriber_id=b;
    raise exception 'duplicate selected organisation permitted';
  exception when unique_violation then null; end;
  update public.xero_connections set refresh_lease_id=lease,refresh_lease_until=now()+interval '90 seconds'
    where subscriber_id=a and connection_revision=revision
    and (refresh_lease_until is null or refresh_lease_until<now());
  get diagnostics n=row_count;
  if n<>1 then raise exception 'could not claim refresh'; end if;
  update public.xero_connections set refresh_lease_id=gen_random_uuid()
    where subscriber_id=a and connection_revision=revision
    and (refresh_lease_until is null or refresh_lease_until<now());
  get diagnostics n=row_count;
  if n<>0 then raise exception 'duplicate refresh lease acquired'; end if;
  update public.xero_connections set refresh_token='fixture-rotated',connection_revision=gen_random_uuid(),refresh_lease_id=null,refresh_lease_until=null
    where subscriber_id=a and connection_revision=revision and refresh_lease_id=lease;
  get diagnostics n=row_count;
  if n<>1 then raise exception 'lease owner could not save'; end if;
  update public.xero_connections set refresh_token='fixture-overwritten' where subscriber_id=a and connection_revision=revision;
  get diagnostics n=row_count;
  if n<>0 then raise exception 'stale writer overwrote refresh'; end if;
  if has_table_privilege('anon','public.xero_connections','SELECT') or has_table_privilege('authenticated','public.xero_connections','SELECT') or
     has_table_privilege('authenticated','public.xero_connections','UPDATE') then raise exception 'client can access token table'; end if;
end
$test$;
rollback;
select 'xero_connection_db_passed' as result,(select count(*) from public.xero_connections) as remaining_connections;
