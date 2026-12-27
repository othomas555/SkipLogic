\set ON_ERROR_STOP on
SET ROLE authenticated;
DO $test$
DECLARE i integer; sid uuid; allowed boolean; n bigint;
BEGIN
  FOR i IN 1..8 LOOP
    sid:=('10000000-0000-0000-0000-00000000000'||i)::uuid;
    PERFORM set_config('request.jwt.claim.sub',sid::text,false);
    allowed:=i IN (1,3,4);
    IF NOT EXISTS (SELECT FROM public.jobs WHERE subscriber_id=sid) THEN RAISE EXCEPTION 'historical read unexpectedly blocked'; END IF;
    BEGIN
      INSERT INTO public.jobs(subscriber_id,note) VALUES(sid,'new');
      IF NOT allowed THEN RAISE EXCEPTION 'unsubscribed insert succeeded %',i; END IF;
    EXCEPTION WHEN insufficient_privilege THEN IF allowed THEN RAISE; END IF; END;
    BEGIN
      UPDATE public.jobs SET note='updated' WHERE subscriber_id=sid;
      IF NOT allowed THEN RAISE EXCEPTION 'unsubscribed update succeeded %',i; END IF;
    EXCEPTION WHEN insufficient_privilege THEN IF allowed THEN RAISE; END IF; END;
    BEGIN
      PERFORM public.fixture_definer_write(sid);
      IF NOT allowed THEN RAISE EXCEPTION 'unsubscribed definer write succeeded %',i; END IF;
    EXCEPTION WHEN insufficient_privilege THEN IF allowed THEN RAISE; END IF; END;
    BEGIN
      DELETE FROM public.jobs WHERE subscriber_id=sid;
      IF NOT allowed THEN RAISE EXCEPTION 'unsubscribed delete succeeded %',i; END IF;
    EXCEPTION WHEN insufficient_privilege THEN IF allowed THEN RAISE; END IF; END;
  END LOOP;
  PERFORM set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000001',false);
  BEGIN
    PERFORM public.fixture_definer_write('10000000-0000-0000-0000-000000000003');
    RAISE EXCEPTION 'cross-tenant definer write succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END
$test$;
RESET ROLE;
SELECT set_config('request.jwt.claim.sub','',false);
SET ROLE anon;
DO $anon$
BEGIN
  BEGIN
    PERFORM public.fixture_definer_write('10000000-0000-0000-0000-000000000001');
    RAISE EXCEPTION 'anonymous definer write succeeded';
  EXCEPTION WHEN insufficient_privilege THEN NULL; END;
END
$anon$;
RESET ROLE;
SET ROLE service_role;
-- Paid customer fulfillment / billing updates can still complete for canceled tenant.
INSERT INTO public.jobs(subscriber_id,note) VALUES('10000000-0000-0000-0000-000000000002','paid fulfilment');
UPDATE public.subscribers SET subscription_status='active' WHERE id='10000000-0000-0000-0000-000000000002';
RESET ROLE;
SET ROLE authenticated;
SELECT set_config('request.jwt.claim.sub','10000000-0000-0000-0000-000000000002',false);
INSERT INTO public.jobs(subscriber_id,note) VALUES('10000000-0000-0000-0000-000000000002','recovered');
RESET ROLE;
