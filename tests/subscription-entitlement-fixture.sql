\set ON_ERROR_STOP on
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA auth;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$SELECT nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
GRANT USAGE ON SCHEMA auth,public TO authenticated,anon,service_role;
CREATE TABLE public.subscribers(id uuid PRIMARY KEY, subscription_status text,trial_ends_at timestamptz,grace_ends_at timestamptz,locked_at timestamptz, name text);
CREATE TABLE public.profiles(id uuid PRIMARY KEY,subscriber_id uuid,is_active boolean);
DO $$DECLARE t text; BEGIN FOREACH t IN ARRAY ARRAY[
'activity_events','booking_blackouts','customers','driver_runs','drivers','email_outbox','email_settings','email_templates','ewc_codes','invoice_settings','job_events','job_issues','job_overrides','job_photos','jobs','permit_settings','postcode_zone_prices','postcode_zones','skip_types','staff','staff_holidays','subscriber_job_counters','term_hire_actions','term_hire_events','term_hire_extensions','term_hire_reminder_log','vehicle_alert_runs','vehicles','waste_outlets','waste_transfers_out','wtn_counters','wtn_record_items','wtn_records','wtn_settings','xero_connections','xero_invoice_creation_locks','xero_monthly_invoice_jobs','xero_monthly_invoices']
LOOP EXECUTE format('CREATE TABLE public.%I(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),subscriber_id uuid NOT NULL,note text)',t);END LOOP;END$$;
GRANT SELECT ON public.profiles,public.subscribers TO authenticated;
GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO service_role;
GRANT SELECT,INSERT,UPDATE,DELETE ON public.jobs TO authenticated;
ALTER TABLE public.jobs ENABLE ROW LEVEL SECURITY;
CREATE POLICY fixture_own_jobs ON public.jobs FOR ALL TO authenticated USING (subscriber_id=(SELECT p.subscriber_id FROM profiles p WHERE p.id=auth.uid())) WITH CHECK (subscriber_id=(SELECT p.subscriber_id FROM profiles p WHERE p.id=auth.uid()));
INSERT INTO public.subscribers(id,subscription_status,trial_ends_at,grace_ends_at,locked_at) VALUES
('10000000-0000-0000-0000-000000000001','active',now()-interval '1 day',null,null),
('10000000-0000-0000-0000-000000000002','canceled',null,now()+interval '1 day',null),
('10000000-0000-0000-0000-000000000003','trialing',now()+interval '1 day',null,null),
('10000000-0000-0000-0000-000000000004','past_due',null,now()+interval '1 day',null),
('10000000-0000-0000-0000-000000000005','trialing',now()-interval '1 day',null,null),
('10000000-0000-0000-0000-000000000006',null,null,null,null),
('10000000-0000-0000-0000-000000000007','active',null,null,now()),
('10000000-0000-0000-0000-000000000008','past_due',null,now()-interval '1 day',null);
INSERT INTO public.profiles SELECT id,id,true FROM public.subscribers;
INSERT INTO public.jobs(subscriber_id,note) SELECT id,'existing job' FROM public.subscribers;
-- A legacy SECURITY DEFINER write simulates a bypass of ordinary row policies.
CREATE FUNCTION public.fixture_definer_write(p_sub uuid) RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,public,pg_temp AS $$INSERT INTO public.job_overrides(subscriber_id,note) VALUES(p_sub,'rpc')$$;
REVOKE ALL ON FUNCTION public.fixture_definer_write(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.fixture_definer_write(uuid) TO authenticated, anon;
