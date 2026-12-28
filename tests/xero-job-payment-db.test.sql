-- Disposable full schema; no provider side effects.
begin;
do $test$
declare a uuid:=gen_random_uuid(); b uuid:=gen_random_uuid(); ca uuid:=gen_random_uuid(); cb uuid:=gen_random_uuid();
  ja uuid:=gen_random_uuid(); jb uuid:=gen_random_uuid(); u uuid:=gen_random_uuid(); o text:=gen_random_uuid()::text; i text:=gen_random_uuid()::text;
begin
  insert into public.subscribers(id,name,job_prefix,subscription_status) values(a,'Payment fixture A','PFA','active'),(b,'Payment fixture B','PFB','active');
  insert into public.customers(id,subscriber_id) values(ca,a),(cb,b);
  insert into public.jobs(id,subscriber_id,customer_id,scheduled_date,payment_type) values(ja,a,ca,current_date,'cash'),(jb,b,cb,current_date,'cash');
  insert into public.xero_job_payment_claims(subscriber_id,job_id,xero_tenant_id,xero_invoice_id,amount_pence,payment_method,account_key,recorded_by,payment_date)
  values(a,ja,o,i,1000,'cash','fixture',u,current_date);
  begin
    insert into public.xero_job_payment_claims(subscriber_id,job_id,xero_tenant_id,xero_invoice_id,amount_pence,payment_method,account_key,recorded_by,payment_date)
    values(a,ja,o,i,1000,'cash','fixture',u,current_date);
    raise exception 'duplicated job payment claim';
  exception when unique_violation then null;end;
  begin
    insert into public.xero_job_payment_claims(subscriber_id,job_id,xero_tenant_id,xero_invoice_id,amount_pence,payment_method,account_key,recorded_by,payment_date)
    values(b,jb,o,i,1000,'cash','fixture',u,current_date);
    raise exception 'duplicated Xero invoice payment claim';
  exception when unique_violation then null;end;
  if has_table_privilege('authenticated','public.xero_job_payment_claims','SELECT') or has_table_privilege('authenticated','public.xero_job_payment_claims','INSERT') or has_table_privilege('anon','public.xero_job_payment_claims','SELECT') then
    raise exception 'ordinary clients can access receipt claims';
  end if;
end $test$;
rollback;
select 'xero_direct_payment_claim_db_passed' as result,(select count(*) from public.xero_job_payment_claims) as remaining_claims;