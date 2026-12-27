create role anon; create role authenticated; create role service_role bypassrls;
create schema auth;
create function auth.uid() returns uuid language sql as $$select null::uuid$$;
create table public.subscribers(id uuid primary key,term_hire_days integer);
create table public.email_settings(subscriber_id uuid primary key,term_hire_default_days integer,term_hire_enabled boolean,term_hire_auto_book_collection boolean, is_enabled boolean default true, term_hire_email_enabled boolean default true, term_hire_final_notice_enabled boolean default true, term_hire_reminder_1_days_before integer default 4, term_hire_reminder_2_days_before integer default 2, term_hire_extension_price_per_week numeric default 10,from_email text default 'fixture@example.invalid');
create table public.email_templates(id uuid primary key default gen_random_uuid());
create table public.customers(id uuid primary key,subscriber_id uuid,email text,phone text,company_name text,first_name text,last_name text,term_hire_exempt boolean,term_hire_days_override integer);
create table public.skip_types(id uuid primary key,subscriber_id uuid,name text);
create table public.profiles(id uuid primary key,subscriber_id uuid,role text,is_active boolean);
create table public.jobs(id uuid primary key,subscriber_id uuid,customer_id uuid,skip_type_id uuid,job_number text,job_status text,delivery_actual_date date,collection_actual_date date,cancelled_at timestamptz,collection_date date,term_hire_end_date date,term_hire_extended_until date,hire_extension_days integer,term_hire_suppressed boolean,term_hire_status text,term_hire_auto_collection_due boolean,term_hire_extension_pending boolean,term_hire_extension_pending_at timestamptz,site_name text,site_address_line1 text,site_address_line2 text,site_town text,site_postcode text);
create table public.email_outbox(id uuid primary key default gen_random_uuid(),subscriber_id uuid,job_id uuid,customer_id uuid,template_key text,to_email text not null,subject_snapshot text,status text not null default 'queued',provider text not null default 'resend',provider_message_id text,error text,created_at timestamptz default now(),sent_at timestamptz);
create table public.term_hire_events(id uuid primary key default gen_random_uuid(),subscriber_id uuid,job_id uuid,customer_id uuid,channel text,event_type text,template_key text,recipient text,metadata jsonb,created_at timestamptz default now());
create table public.term_hire_extensions(id uuid primary key default gen_random_uuid(),subscriber_id uuid,job_id uuid,customer_id uuid,weeks integer,amount numeric,status text,paid_at timestamptz,stripe_session_id text unique,stripe_payment_intent_id text,old_hire_end_date date,new_hire_end_date date,xero_invoice_id text,xero_invoice_number text,xero_invoice_status text,xero_invoice_created_at timestamptz);
create table public.term_hire_actions(id uuid primary key default gen_random_uuid(),subscriber_id uuid,job_id uuid,customer_id uuid,token text unique,action_type text,status text,expires_at timestamptz,used_at timestamptz,metadata jsonb);

-- Model the exposed-role privileges and service role table access in Supabase.
grant usage on schema public,auth to authenticated,service_role;
grant select,update on public.jobs,public.customers to authenticated;
grant select on public.profiles to authenticated;
grant select,insert,update,delete on public.email_outbox,public.email_settings,public.email_templates,public.term_hire_actions,public.term_hire_events,public.term_hire_extensions to authenticated;
grant select,insert,update,delete on all tables in schema public to service_role;
