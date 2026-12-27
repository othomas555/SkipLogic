\set ON_ERROR_STOP on
DO $test$
BEGIN
  IF has_function_privilege('anon','public.provision_subscriber_workspace(uuid,text,text,text)','EXECUTE')
    OR has_function_privilege('authenticated','public.provision_subscriber_workspace(uuid,text,text,text)','EXECUTE')
    OR NOT has_function_privilege('service_role','public.provision_subscriber_workspace(uuid,text,text,text)','EXECUTE') THEN
    RAISE EXCEPTION 'Incorrect RPC grants';
  END IF;
END $test$;
SET ROLE service_role;
DO $test$
DECLARE a jsonb; b jsonb; retry jsonb; x uuid; y uuid; before_count bigint; after_count bigint;
BEGIN
  a := public.provision_subscriber_workspace('10000000-0000-0000-0000-000000000001','one@example.test','Example Skips','First Owner');
  x := (a->>'subscriber_id')::uuid;
  retry := public.provision_subscriber_workspace('10000000-0000-0000-0000-000000000001','changed@example.test','Different Name','Changed');
  IF retry->>'subscriber_id' IS DISTINCT FROM x::text OR retry->>'already' <> 'true' THEN RAISE EXCEPTION 'Not idempotent'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.subscribers WHERE id=x AND name='Example Skips' AND company_name='Example Skips' AND primary_email='one@example.test' AND job_prefix ~ '^[A-Z0-9]+$' AND subscription_status='incomplete' AND trial_ends_at IS NULL AND plan IS NULL AND NOT public_booking_enabled) THEN RAISE EXCEPTION 'Incorrect subscriber provisioning'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.profiles WHERE id='10000000-0000-0000-0000-000000000001' AND subscriber_id=x AND role='owner' AND is_active AND email='one@example.test') THEN RAISE EXCEPTION 'Incorrect owner profile'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.subscriber_job_counters WHERE subscriber_id=x AND next_job_number=1) THEN RAISE EXCEPTION 'Missing counter'; END IF;
  b := public.provision_subscriber_workspace('10000000-0000-0000-0000-000000000002','two@example.test','Example Skips','Second Owner');
  y := (b->>'subscriber_id')::uuid;
  IF x=y OR (SELECT slug FROM public.subscribers WHERE id=x)=(SELECT slug FROM public.subscribers WHERE id=y) OR (SELECT job_prefix FROM public.subscribers WHERE id=x)=(SELECT job_prefix FROM public.subscribers WHERE id=y) THEN RAISE EXCEPTION 'Company collision'; END IF;
  SELECT count(*) INTO before_count FROM public.subscribers;
  BEGIN
    PERFORM public.provision_subscriber_workspace('10000000-0000-0000-0000-000000000003','inactive@example.test','Attempt','Inactive');
    RAISE EXCEPTION 'Inactive user unexpectedly provisioned';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.provision_subscriber_workspace('10000000-0000-0000-0000-000000000099','missing@example.test','Orphan Test','Missing Auth');
    RAISE EXCEPTION 'Missing FK unexpectedly accepted';
  EXCEPTION WHEN foreign_key_violation THEN NULL;
  END;
  SELECT count(*) INTO after_count FROM public.subscribers;
  IF before_count<>after_count THEN RAISE EXCEPTION 'Orphan tenant after failed profile insert'; END IF;
END $test$;
RESET ROLE;
