-- Disposable full-schema staging only. Synthetic data; rollback.
begin;
insert into public.subscribers(id,name,job_prefix,subscription_status) values
('10000000-0000-4000-8000-000000000001','RPC fixture A','RPA','active'),
('10000000-0000-4000-8000-000000000002','RPC fixture B','RPB','active');
insert into auth.users(id,email) values
('20000000-0000-4000-8000-000000000001','rpc-owner@example.invalid'),
('20000000-0000-4000-8000-000000000002','rpc-driver@example.invalid'),
('20000000-0000-4000-8000-000000000003','rpc-inactive@example.invalid'),
('20000000-0000-4000-8000-000000000004','rpc-other-driver@example.invalid');
insert into public.drivers(id,subscriber_id,name,is_active) values
('30000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','Driver A',true),
('30000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002','Driver B',true);
insert into public.profiles(id,subscriber_id,email,role,is_active,driver_id) values
('20000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','rpc-owner@example.invalid','owner',true,null),
('20000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000001','rpc-driver@example.invalid','driver',true,'30000000-0000-4000-8000-000000000001'),
('20000000-0000-4000-8000-000000000003','10000000-0000-4000-8000-000000000001','rpc-inactive@example.invalid','owner',false,null),
('20000000-0000-4000-8000-000000000004','10000000-0000-4000-8000-000000000002','rpc-other-driver@example.invalid','driver',true,'30000000-0000-4000-8000-000000000002');
insert into public.customers(id,subscriber_id) values
('40000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001'),
('40000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002');
insert into public.jobs(id,subscriber_id,customer_id,job_status,site_name,scheduled_date) values
('50000000-0000-4000-8000-000000000001','10000000-0000-4000-8000-000000000001','40000000-0000-4000-8000-000000000001','booked','Fixture A site',current_date),
('50000000-0000-4000-8000-000000000002','10000000-0000-4000-8000-000000000002','40000000-0000-4000-8000-000000000002','booked','Fixture B site',current_date);
insert into public.driver_runs(subscriber_id,driver_id,run_date,items) values
('10000000-0000-4000-8000-000000000001','30000000-0000-4000-8000-000000000001',current_date,
'[{"type":"job","job_id":"50000000-0000-4000-8000-000000000001"},{"type":"job","job_id":"50000000-0000-4000-8000-000000000002"}]'),
('10000000-0000-4000-8000-000000000002','30000000-0000-4000-8000-000000000002',current_date,
'[{"type":"job","job_id":"50000000-0000-4000-8000-000000000002"}]');
do $number$
declare a uuid:='10000000-0000-4000-8000-000000000001'; ca uuid:='40000000-0000-4000-8000-000000000001'; n text;
begin
  if (select job_number from public.jobs where subscriber_id=a)<>'RPA-00001' or
     (select job_number from public.jobs where subscriber_id='10000000-0000-4000-8000-000000000002')<>'RPB-00001' then raise exception 'wrong automatic prefixes';end if;
  insert into public.jobs(subscriber_id,customer_id,scheduled_date,job_number) values(a,ca,current_date,'RPA-00002');
  insert into public.jobs(subscriber_id,customer_id,scheduled_date,job_number) values(a,ca,current_date,'') returning job_number into n;
  if n<>'RPA-00003' then raise exception 'collision or blank handling failed';end if;
  update public.subscriber_job_counters set next_job_number=100000 where subscriber_id=a;
  if public.alloc_job_number(a)<>'RPA-100000' then raise exception 'six-digit reference truncated';end if;
  begin insert into public.subscribers(name,job_prefix,subscription_status) values('Duplicate fixture',' rpa ','active'); raise exception 'duplicate normalized prefix accepted'; exception when unique_violation then null;end;
end $number$;
set local role authenticated;
do $test$
declare a uuid:='10000000-0000-4000-8000-000000000001'; b uuid:='10000000-0000-4000-8000-000000000002';
  ja uuid:='50000000-0000-4000-8000-000000000001'; jb uuid:='50000000-0000-4000-8000-000000000002';
  ca uuid:='40000000-0000-4000-8000-000000000001'; result jsonb; n text;
begin
  perform set_config('request.jwt.claim.sub','20000000-0000-4000-8000-000000000001',true);
  if public.alloc_job_number(a)<>'RPA-100001' then raise exception 'wrong tenant reference'; end if;
  insert into public.jobs(subscriber_id,customer_id,scheduled_date) values(a,ca,current_date) returning job_number into n;
  if n<>'RPA-100002' then raise exception 'authenticated allocation failed';end if;
  begin insert into public.jobs(subscriber_id,customer_id,scheduled_date,job_number) values(a,ca,current_date,'RPB-77777'); raise exception 'foreign prefix accepted'; exception when insufficient_privilege then null;end;
  begin update public.jobs set job_number='RPA-77777' where id=ja; raise exception 'reference changed'; exception when insufficient_privilege then null;end;
  begin update public.subscribers set job_prefix='TAMPER' where id=a; raise exception 'prefix changed'; exception when insufficient_privilege then null;end;
  if not exists(select id from public.subscribers where id=a and subscription_status='active') then raise exception 'legitimate subscriber read blocked';end if;
  begin perform xero_access_token from public.subscribers where id=a;raise exception 'legacy Xero credential readable';exception when insufficient_privilege then null;end;
  perform public.create_job_event(ja,a,'note',now(),null,'synthetic');
  perform public.create_job_event(now(),'note',ja,'synthetic wrapper',null,a);
  perform public.log_job_override(a,ja,'fixture','synthetic');
  if (public.get_my_run(current_date)->>'ok')::boolean then raise exception 'office received driver identity'; end if;
  begin perform public.alloc_job_number(b); raise exception 'cross tenant allocation allowed'; exception when insufficient_privilege then null; end;
  begin perform public.create_job_event(jb,b,'note',now(),null,'synthetic'); raise exception 'cross tenant event allowed'; exception when insufficient_privilege then null; end;
  begin perform public.create_job_event(now(),'note',jb,'synthetic',null,b); raise exception 'cross tenant wrapper allowed'; exception when insufficient_privilege then null; end;
  begin perform public.log_job_override(b,jb,'fixture','synthetic'); raise exception 'cross tenant override allowed'; exception when insufficient_privilege then null; end;
  begin perform public.log_job_override(a,jb,'fixture','synthetic'); raise exception 'foreign job override allowed'; exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub','20000000-0000-4000-8000-000000000002',true);
  result:=public.get_my_run(current_date);
  if not (result->>'ok')::boolean or not (result->'jobs' ? ja::text) or result->'jobs' ? jb::text then raise exception 'driver job isolation failed'; end if;
  begin perform public.alloc_job_number(a); raise exception 'driver allocation allowed'; exception when insufficient_privilege then null; end;
  begin perform public.create_job_event(ja,a,'note',now(),null,'synthetic'); raise exception 'driver event allowed'; exception when insufficient_privilege then null; end;
  begin perform public.log_job_override(a,ja,'fixture','synthetic'); raise exception 'driver override allowed'; exception when insufficient_privilege then null; end;
  perform set_config('request.jwt.claim.sub','20000000-0000-4000-8000-000000000004',true);
  result:=public.get_my_run(current_date);
  if not (result->>'ok')::boolean or not (result->'jobs' ? jb::text) or result->'jobs' ? ja::text then raise exception 'other driver isolation failed'; end if;
  perform set_config('request.jwt.claim.sub','20000000-0000-4000-8000-000000000003',true);
  begin perform public.alloc_job_number(a); raise exception 'inactive owner allocation allowed'; exception when insufficient_privilege then null; end;
  begin perform public.create_job_event(ja,a,'note',now(),null,'synthetic'); raise exception 'inactive owner event allowed'; exception when insufficient_privilege then null; end;
  begin perform public.log_job_override(a,ja,'fixture','synthetic'); raise exception 'inactive override allowed'; exception when insufficient_privilege then null; end;
end $test$;
reset role;
do $test$ begin
 if (select count(*) from public.job_events where job_id='50000000-0000-4000-8000-000000000001')<>2 then raise exception 'unexpected event count';end if;
 if (select count(*) from public.job_overrides where job_id='50000000-0000-4000-8000-000000000001')<>1 then raise exception 'unexpected override count';end if;
 if exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname in ('alloc_job_number','create_job_event','get_my_run','log_job_override') and has_function_privilege('anon',p.oid,'EXECUTE')) then raise exception 'anon can execute privileged RPC';end if;
 if has_column_privilege('anon','public.subscribers','xero_access_token','SELECT') or has_column_privilege('authenticated','public.subscribers','xero_refresh_token','SELECT') then raise exception 'legacy token grants remain';end if;
 if not has_column_privilege('service_role','public.subscribers','xero_access_token','SELECT') then raise exception 'backend token access lost';end if;
end $test$;
rollback;
select 'legacy_rpc_numbering_and_privilege_regression_passed' as result, (select count(*) from public.subscribers) as remaining_tenants, (select count(*) from public.jobs) as remaining_jobs;
