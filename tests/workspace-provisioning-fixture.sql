-- Disposable CI PostgreSQL fixture; never run on the live Supabase database.
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE SCHEMA auth;
CREATE TABLE auth.users(id uuid PRIMARY KEY);
CREATE TABLE public.subscribers (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, slug text UNIQUE,
 company_name text, primary_email text, job_prefix text, status text DEFAULT 'trial',
 plan text DEFAULT 'pro', subscription_status text, trial_ends_at timestamptz,
 public_booking_enabled boolean NOT NULL DEFAULT false
);
CREATE TABLE public.profiles (
 id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
 subscriber_id uuid NOT NULL REFERENCES public.subscribers(id), email text NOT NULL,
 full_name text, role text NOT NULL DEFAULT 'owner', is_active boolean DEFAULT true
);
CREATE TABLE public.jobs(id uuid PRIMARY KEY DEFAULT gen_random_uuid(), job_number text UNIQUE);
CREATE TABLE public.subscriber_job_counters(subscriber_id uuid PRIMARY KEY REFERENCES public.subscribers(id),next_job_number int NOT NULL CHECK(next_job_number>0));
ALTER TABLE public.subscribers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.subscriber_job_counters ENABLE ROW LEVEL SECURITY;
GRANT USAGE ON SCHEMA public TO anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO service_role;
INSERT INTO auth.users(id) VALUES
('10000000-0000-0000-0000-000000000001'),
('10000000-0000-0000-0000-000000000002'),
('10000000-0000-0000-0000-000000000003'),
('10000000-0000-0000-0000-000000000004');
-- Existing disabled membership; must never reactivate or create a duplicate tenant.
INSERT INTO public.subscribers(id,name,slug,job_prefix) VALUES('20000000-0000-0000-0000-000000000001','Existing','existing','ORIGINAL');
INSERT INTO public.profiles(id,subscriber_id,email,role,is_active) VALUES('10000000-0000-0000-0000-000000000003','20000000-0000-0000-0000-000000000001','inactive@example.test','owner',false);
