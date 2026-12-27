\set ON_ERROR_STOP on
do $$
declare t uuid:='00000000-0000-0000-0000-000000000001'; c uuid:='00000000-0000-0000-0000-000000000002'; j uuid:='00000000-0000-0000-0000-000000000003'; office uuid:='00000000-0000-0000-0000-000000000004'; owner uuid:='00000000-0000-0000-0000-000000000005'; other uuid:='00000000-0000-0000-0000-000000000006'; cycle date:=current_date-2; r record;
begin
 insert into subscribers values(t,14),(other,14);
 insert into email_settings(subscriber_id,term_hire_default_days,term_hire_enabled,term_hire_auto_book_collection) values(t,14,true,true);
 insert into customers(id,subscriber_id,email,phone,first_name,last_name,term_hire_exempt) values(c,t,'fixture@example.invalid','123','Test','Customer',false);
 insert into profiles values(office,t,'office',true),(owner,t,'owner',true);
 insert into jobs(id,subscriber_id,customer_id,job_number,job_status,delivery_actual_date,term_hire_end_date,term_hire_suppressed) values(j,t,c,'FIXTURE','delivered',cycle-14,cycle,false);
 insert into email_outbox(subscriber_id,job_id,customer_id,template_key,to_email,status,created_at) values(t,j,c,'term_hire_final_notice','fixture@example.invalid','pending',now()-interval '6 months');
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
 if (select term_hire_end_date from jobs where id=j)<>current_date+7 then raise exception 'incorrect extension';end if;
 cycle=current_date+7;
 insert into term_hire_extensions(subscriber_id,job_id,customer_id,weeks,amount,status,stripe_session_id,recovery_cycle,recovery_account_id,recovery_expected_pence) values(t,j,c,1,10,'pending','cs_live_fixture',cycle,'acct_fixture',1000);
 if term_hire_recovery_payment('cs_live_fixture','acct_other',1000,'pi_fixture',true)<>'invalid' then raise exception 'wrong account';end if;
 if term_hire_recovery_payment('cs_live_fixture','acct_fixture',1,'pi_fixture',true)<>'invalid' then raise exception 'wrong amount';end if;
 if term_hire_recovery_payment('cs_live_fixture','acct_fixture',1000,'pi_fixture',true)<>'paid' then raise exception 'payment failed';end if;
 if term_hire_recovery_payment('cs_live_fixture','acct_fixture',1000,'pi_fixture',true)<>'paid' then raise exception 'retry failed';end if;
 if (select term_hire_end_date from jobs where id=j)<>cycle+7 then raise exception 'duplicate extension';end if;
 if exists(select 1 from term_hire_recovery_rows(other)) then raise exception 'cross tenant list';end if;
end $$;
