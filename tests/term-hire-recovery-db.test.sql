\set ON_ERROR_STOP on
do $$
declare t uuid:='00000000-0000-0000-0000-000000000001'; c uuid:='00000000-0000-0000-0000-000000000002'; j uuid:='00000000-0000-0000-0000-000000000003'; office uuid:='00000000-0000-0000-0000-000000000004'; owner uuid:='00000000-0000-0000-0000-000000000005'; other uuid:='00000000-0000-0000-0000-000000000006'; today date:=timezone('Europe/London',now())::date; cycle date:=(timezone('Europe/London',now())::date)-2; r record; oid uuid; paid_id uuid; j2 uuid:='00000000-0000-0000-0000-000000000007'; j3 uuid:='00000000-0000-0000-0000-000000000008';
begin
 insert into subscribers values(t,14),(other,14);
 insert into email_settings(subscriber_id,term_hire_default_days,term_hire_enabled,term_hire_auto_book_collection) values(t,14,true,true);
 insert into customers(id,subscriber_id,email,phone,first_name,last_name,term_hire_exempt) values(c,t,'fixture@example.invalid','123','Test','Customer',false);
 insert into profiles values(office,t,'office',true),(owner,t,'owner',true);
 insert into jobs(id,subscriber_id,customer_id,job_number,job_status,delivery_actual_date,term_hire_end_date,term_hire_suppressed) values(j,t,c,'FIXTURE','delivered',cycle-14,cycle,false);
 insert into email_outbox(subscriber_id,job_id,customer_id,template_key,to_email,status,created_at) select t,j,c,'term_hire_final_notice','fixture@example.invalid','pending',now()-interval '6 months' from generate_series(1,872);
 if (select count(*) from email_outbox where recovery_cycle is not null)<>0 then raise exception 'legacy backlog unexpectedly eligible';end if;
 select * into r from term_hire_recovery_rows(t);
 if r.notice_deadline is not null or r.notice_queued_at is not null then raise exception 'legacy queue included';end if;
 if term_hire_recovery_action(t,j,null,'awaiting_collection',cycle) then raise exception 'collection without notice';end if;
 if term_hire_recovery_action(other,j,owner,'free_extension',cycle,'fixture',7) then raise exception 'cross tenant';end if;
 if term_hire_recovery_action(t,j,office,'free_extension',cycle,'fixture',7) then raise exception 'office override';end if;
 if not term_hire_recovery_action(t,j,office,'phone_notice',cycle,'Customer reached') then raise exception 'phone notice failed';end if;
 if term_hire_recovery_action(t,j,null,'awaiting_collection',cycle) then raise exception 'early collection';end if;
 update term_hire_events set metadata=jsonb_set(metadata,'{deadline}',to_jsonb((now()-interval '1 minute')::text)) where event_type='recovery_phone_notice';
 if not term_hire_recovery_action(t,j,null,'awaiting_collection',cycle) then raise exception 'collection not flagged';end if;
 if not (select term_hire_auto_collection_due from jobs where id=j) then raise exception 'flag missing';end if;
 if not term_hire_recovery_action(t,j,owner,'free_extension',cycle,'Approved fixture',7) then raise exception 'owner extension failed';end if;
 if (select term_hire_end_date from jobs where id=j)<>today+7 then raise exception 'incorrect extension';end if;
 cycle=today+7;
 insert into term_hire_extensions(subscriber_id,job_id,customer_id,weeks,amount,status,stripe_session_id,recovery_cycle,recovery_account_id,recovery_expected_pence) values(t,j,c,1,10,'pending','cs_live_fixture',cycle,'acct_fixture',1000);
 if term_hire_recovery_payment('cs_live_fixture','acct_other',1000,'pi_fixture',true)<>'invalid' then raise exception 'wrong account';end if;
 if term_hire_recovery_payment('cs_live_fixture','acct_fixture',1,'pi_fixture',true)<>'invalid' then raise exception 'wrong amount';end if;
 if term_hire_recovery_payment('cs_live_fixture','acct_fixture',1000,'pi_fixture',true)<>'paid' then raise exception 'payment failed';end if;
 if term_hire_recovery_payment('cs_live_fixture','acct_fixture',1000,'pi_fixture',true)<>'paid' then raise exception 'retry failed';end if;
 if (select term_hire_end_date from jobs where id=j)<>cycle+7 then raise exception 'duplicate extension';end if;

 if exists(select 1 from term_hire_recovery_rows(other)) then raise exception 'cross tenant list';end if;
 select id into paid_id from term_hire_extensions where stripe_session_id='cs_live_fixture';
 select id into oid from email_outbox where recovery_extension_id=paid_id;
 if oid is null or (select count(*) from email_outbox where recovery_extension_id=paid_id)<>1 then raise exception 'receipt missing or duplicated';end if;
 if not term_hire_receipt_valid(oid,t) or term_hire_receipt_valid(oid,other) then raise exception 'receipt tenant/eligibility';end if;
 if term_hire_recovery_payment('cs_live_fixture','acct_fixture',1000,'pi_wrong',true)<>'invalid' then raise exception 'different payment intent accepted';end if;
 update jobs set job_status='collected',collection_actual_date=today where id=j;
 if not term_hire_receipt_valid(oid,t) then raise exception 'valid receipt lost after collection';end if;
 update customers set email='changed@example.invalid' where id=c;
 if term_hire_receipt_valid(oid,t) then raise exception 'receipt sent to stale recipient';end if;
 update customers set email='fixture@example.invalid' where id=c;

 -- Accepted final notice is not delivered; grace starts at confirmed delivery, not queue time.
 cycle=today-2;
 insert into jobs(id,subscriber_id,customer_id,job_number,job_status,delivery_actual_date,term_hire_end_date,term_hire_suppressed) values(j2,t,c,'FIXTURE2','delivered',cycle-14,cycle,false);
 insert into email_outbox(subscriber_id,job_id,customer_id,template_key,to_email,status,created_at,sent_at,recovery_cycle,recovery_kind,recovery_body,recovery_grace_hours) values(t,j2,c,'term_hire_final_notice','fixture@example.invalid','sent',now()-interval '5 days',now()-interval '3 days',cycle,'reminder','Fixture',48) returning id into oid;
 select * into r from term_hire_recovery_rows(t) where id=j2;
 if r.notice_deadline is not null or r.notice_accepted_at is null then raise exception 'accepted email treated as delivered';end if;
 update email_outbox set recovery_delivered_at=now() where id=oid;
 select * into r from term_hire_recovery_rows(t) where id=j2;
 if r.notice_deadline is distinct from now()+interval '48 hours' then raise exception 'deadline incorrect';end if;
 if term_hire_recovery_action(t,j2,null,'awaiting_collection',cycle) then raise exception 'premature flag from accepted timestamp';end if;
 update email_outbox set recovery_failed_at=now() where id=oid;
 select * into r from term_hire_recovery_rows(t) where id=j2;
 if r.notice_deadline is not null or r.notice_failed_at is null then raise exception 'failed notice did not become exception';end if;

 -- Customer requests collection while payment is outstanding: collection wins and funds require review.
 insert into term_hire_extensions(subscriber_id,job_id,customer_id,weeks,amount,status,stripe_session_id,recovery_cycle,recovery_account_id,recovery_expected_pence) values(t,j2,c,1,10,'pending','cs_live_collection',cycle,'acct_fixture',1000);
 insert into term_hire_actions(subscriber_id,job_id,customer_id,token,action_type,status,expires_at,metadata) values(t,j2,c,'fixture-collection','book_collection','active',now()+interval '1 day',jsonb_build_object('recovery_cycle',cycle));
 if not term_hire_customer_collection(j2,'fixture-collection') or not term_hire_customer_collection(j2,'fixture-collection') then raise exception 'collection request/retry failed';end if;
 if (select count(*) from term_hire_events where job_id=j2 and event_type='recovery_collection_requested')<>1 then raise exception 'duplicate collection event';end if;
 if (select collection_date from jobs where id=j2) is not null then raise exception 'invented collection date';end if;
 if term_hire_recovery_payment('cs_live_collection','acct_fixture',1000,'pi_collect',true)<>'review' then raise exception 'late payment cancelled collection';end if;
 if (select term_hire_end_date from jobs where id=j2)<>cycle or (select term_hire_status from jobs where id=j2)<>'collection_requested' then raise exception 'collection altered by late payment';end if;
 if exists(select 1 from email_outbox where job_id=j2 and recovery_kind='receipt') then raise exception 'incorrect confirmation for unapplied payment';end if;
 if term_hire_recovery_action(t,j2,owner,'free_extension',cycle,'Customer collection requested',7) then raise exception 'override cancelled explicit collection request';end if;

 -- The real provider test-mode path is intentionally review-only and cannot affect a hire.
 insert into jobs(id,subscriber_id,customer_id,job_number,job_status,delivery_actual_date,term_hire_end_date,term_hire_suppressed) values(j3,t,c,'FIXTURE3','delivered',cycle-14,cycle,false);
 insert into term_hire_extensions(subscriber_id,job_id,customer_id,weeks,amount,status,stripe_session_id,recovery_cycle,recovery_account_id,recovery_expected_pence) values(t,j3,c,1,10,'pending','cs_test_fixture',cycle,'acct_fixture',1000);
 if term_hire_recovery_payment('cs_test_fixture','acct_fixture',1000,'pi_test',true)<>'invalid' then raise exception 'test session accepted as live';end if;
 if term_hire_recovery_payment('cs_test_fixture','acct_fixture',1000,'pi_test',false)<>'review' then raise exception 'test payment not quarantined';end if;
 if (select term_hire_end_date from jobs where id=j3)<>cycle or exists(select 1 from email_outbox where job_id=j3 and recovery_kind='receipt') then raise exception 'test payment altered hire or queue';end if;
 if has_table_privilege('authenticated','public.term_hire_extensions','UPDATE') or has_table_privilege('authenticated','public.term_hire_events','INSERT') or has_function_privilege('authenticated','public.term_hire_recovery_payment(text,text,integer,text,boolean)','EXECUTE') then raise exception 'financial write exposed to browser role';end if;
 if (select count(*) from email_outbox where recovery_cycle is null)<>872 then raise exception 'legacy audit rows modified';end if;
 if (term_hire_recovery_health(t)->>'legacy_pending')::integer<>872 or (term_hire_recovery_health(other)->>'legacy_pending')::integer<>0 or (term_hire_recovery_health(t)->>'failed30')::integer<>1 then raise exception 'email health aggregate incorrect or cross tenant';end if;

end $$;

-- Browser role cannot alter protected fields even when it has an ordinary jobs update grant.
set role authenticated;
do $$
begin
 begin
  update public.jobs set term_hire_end_date=term_hire_end_date+7 where job_number='FIXTURE3';
  raise exception 'ordinary browser extended hire';
 exception when insufficient_privilege then null;
 end;
end $$;
reset role;
