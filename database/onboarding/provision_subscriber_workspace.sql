-- Additive, service-role-only workspace provisioning. No existing rows are migrated.
-- The API validates the Supabase user and confirmed email before calling this RPC.
CREATE OR REPLACE FUNCTION public.provision_subscriber_workspace(
  p_user_id uuid, p_email text, p_company_name text, p_full_name text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER
SET search_path TO pg_catalog, public, pg_temp
AS $function$
DECLARE
  v_profile public.profiles%ROWTYPE;
  v_company text := btrim(coalesce(p_company_name, ''));
  v_name text := btrim(coalesce(p_full_name, ''));
  v_email text := btrim(coalesce(p_email, ''));
  v_base_slug text;
  v_slug text;
  v_prefix_base text;
  v_prefix text;
  v_id uuid;
  v_inserted_id uuid;
BEGIN
  IF p_user_id IS NULL OR char_length(v_company) NOT BETWEEN 1 AND 200
     OR char_length(v_name) NOT BETWEEN 1 AND 200
     OR char_length(v_email) NOT BETWEEN 3 AND 254 OR position('@' IN v_email) < 2 THEN
    RAISE EXCEPTION 'Invalid workspace details' USING ERRCODE='22023';
  END IF;

  -- Serialize retries for one authenticated user; no partial tenant survives an error.
  PERFORM pg_advisory_xact_lock(hashtextextended('skiplogic:workspace:' || p_user_id::text, 0));
  SELECT * INTO v_profile FROM public.profiles WHERE id = p_user_id;
  IF FOUND THEN
    IF v_profile.is_active IS NOT TRUE OR v_profile.role NOT IN ('owner','office','admin','platform_admin') THEN
      RAISE EXCEPTION 'Workspace access denied' USING ERRCODE='42501';
    END IF;
    RETURN jsonb_build_object('subscriber_id', v_profile.subscriber_id, 'already', true);
  END IF;

  v_base_slug := btrim(left(regexp_replace(lower(replace(v_company,'&',' and ')), '[^a-z0-9]+', '-', 'g'), 48), '-');
  IF v_base_slug = '' THEN v_base_slug := 'company'; END IF;
  v_prefix_base := upper(left(regexp_replace(v_company, '[^a-zA-Z0-9]', '', 'g'), 4));
  IF v_prefix_base = '' THEN v_prefix_base := 'SKIP'; END IF;

  -- Prefix allocation is independent of the public booking slug. Serialise new
  -- allocations and check both current prefixes and historical job numbers.
  PERFORM pg_advisory_xact_lock(hashtextextended('skiplogic:workspace:prefix', 0));
  FOR i IN 1..25 LOOP
    v_id := gen_random_uuid();
    v_prefix := v_prefix_base || upper(left(replace(v_id::text, '-', ''), 12));
    IF EXISTS (SELECT 1 FROM public.subscribers WHERE upper(job_prefix)=v_prefix)
       OR EXISTS (SELECT 1 FROM public.jobs WHERE upper(split_part(job_number, '-', 1))=v_prefix) THEN
      CONTINUE;
    END IF;
    v_slug := CASE WHEN i=1 THEN v_base_slug ELSE v_base_slug || '-' || left(replace(v_id::text,'-',''),8) END;
    INSERT INTO public.subscribers(id,name,slug,company_name,primary_email,job_prefix,
      status,plan,subscription_status,trial_ends_at,public_booking_enabled)
    VALUES(v_id,v_company,v_slug,v_company,v_email,v_prefix,
      'pending',NULL,'incomplete',NULL,false)
    ON CONFLICT (slug) DO NOTHING RETURNING id INTO v_inserted_id;
    EXIT WHEN v_inserted_id IS NOT NULL;
  END LOOP;
  IF v_inserted_id IS NULL THEN
    RAISE EXCEPTION 'Could not allocate a company workspace';
  END IF;

  INSERT INTO public.profiles(id,subscriber_id,email,full_name,role,is_active)
  VALUES(p_user_id,v_inserted_id,v_email,v_name,'owner',true);

  INSERT INTO public.subscriber_job_counters(subscriber_id,next_job_number)
  VALUES(v_inserted_id,1);

  RETURN jsonb_build_object('subscriber_id',v_inserted_id,'already',false);
END;
$function$;

REVOKE ALL ON FUNCTION public.provision_subscriber_workspace(uuid,text,text,text) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.provision_subscriber_workspace(uuid,text,text,text) TO service_role;
