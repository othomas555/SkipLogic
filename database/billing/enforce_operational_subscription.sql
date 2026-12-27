-- Release candidate only. Do NOT apply to production until the matching API changes
-- and legacy-account review are approved. Adds no entitlement overrides.
-- A trigger sees auth.uid() even under a SECURITY DEFINER RPC. Existing RLS remains.
-- Trusted backend payment fulfilment/cron/admin calls intentionally bypass this
-- user-initiated mutation guard; their API entry points must authorize independently.
CREATE OR REPLACE FUNCTION public.enforce_operational_subscription()
RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER
SET search_path TO pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_user uuid := auth.uid();
  v_old uuid;
  v_new uuid;
  v_sub uuid;
  v_invoking_role text := current_setting('role', true);
BEGIN
  IF v_user IS NULL AND (
    (v_invoking_role = 'service_role' AND current_user IN ('service_role','postgres','supabase_admin'))
    OR (session_user IN ('postgres','supabase_admin') AND current_user IN ('postgres','supabase_admin')
      AND v_invoking_role IN ('none','postgres','supabase_admin'))
  ) THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;
  IF v_user IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE='42501';
  END IF;
  IF TG_OP <> 'INSERT' THEN v_old := (to_jsonb(OLD)->>TG_ARGV[0])::uuid; END IF;
  IF TG_OP <> 'DELETE' THEN v_new := (to_jsonb(NEW)->>TG_ARGV[0])::uuid; END IF;
  IF (TG_OP <> 'INSERT' AND v_old IS NULL) OR (TG_OP <> 'DELETE' AND v_new IS NULL) THEN
    RAISE EXCEPTION 'Company workspace required' USING ERRCODE='42501';
  END IF;
  IF TG_OP='UPDATE' AND v_old IS DISTINCT FROM v_new THEN
    RAISE EXCEPTION 'Company workspace cannot be reassigned' USING ERRCODE='42501';
  END IF;
  v_sub := coalesce(v_new,v_old);
  IF NOT EXISTS (
    SELECT 1 FROM public.profiles p JOIN public.subscribers s ON s.id=p.subscriber_id
    WHERE p.id=v_user AND p.is_active IS TRUE AND p.subscriber_id=v_sub
      AND s.locked_at IS NULL
      AND (s.subscription_status='active'
        OR (s.subscription_status='trialing' AND s.trial_ends_at>statement_timestamp())
        OR (s.subscription_status='past_due' AND s.grace_ends_at>statement_timestamp()))
  ) THEN
    RAISE EXCEPTION 'An active subscription is required' USING ERRCODE='42501';
  END IF;
  IF TG_OP='DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END;
$function$;
REVOKE ALL ON FUNCTION public.enforce_operational_subscription() FROM PUBLIC,anon,authenticated;
-- Trigger execution does not require direct EXECUTE permission for end users.
DO $install$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'activity_events','booking_blackouts','customers','driver_runs','drivers',
    'email_outbox','email_settings','email_templates','ewc_codes','invoice_settings',
    'job_events','job_issues','job_overrides','job_photos','jobs','permit_settings',
    'postcode_zone_prices','postcode_zones','skip_types','staff','staff_holidays',
    'subscriber_job_counters','term_hire_actions','term_hire_events','term_hire_extensions',
    'term_hire_reminder_log','vehicle_alert_runs','vehicles','waste_outlets','waste_transfers_out',
    'wtn_counters','wtn_record_items','wtn_records','wtn_settings',
    'xero_connections','xero_invoice_creation_locks','xero_monthly_invoice_jobs','xero_monthly_invoices'
  ] LOOP
    EXECUTE format('CREATE TRIGGER enforce_operational_subscription BEFORE INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION public.enforce_operational_subscription(%L)',t,'subscriber_id');
  END LOOP;
  CREATE TRIGGER enforce_operational_subscription BEFORE UPDATE ON public.subscribers
    FOR EACH ROW EXECUTE FUNCTION public.enforce_operational_subscription('id');
END;
$install$;
