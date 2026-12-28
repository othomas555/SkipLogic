# Isolated staging deployment

Use the development branch `internal-launch-readiness`. Do not merge to main or change the existing Vercel project. Its Git deployments remain disabled for this branch. The staging project is a separate project with its own environment settings and database. The first Vercel deployment can be classified as production **within the new staging project**; it must never point at the existing live Vercel project.

## Database release gate

The separate hosted staging database has been initialised from a schema-only baseline. It has the recovery migration, operational-subscription guard and platform fee range check. Hosted synthetic transaction tests have verified workspace provisioning (including retry and inactive-user denial), subscription state enforcement, isolation, term hire recovery and the 872-message backlog safeguard. Test transactions were rolled back. This is not proof of provider acceptance or a deployed UI.

Before any rollout, verify the target project ID, migration history, all public-table RLS settings, legacy privileged function review, and zero real customer data. Create test accounts using Supabase Auth Admin only (not production users). Configure approved test tenants and sample jobs with reserved `example.invalid` customer email addresses. Use the staged plan catalogue with test-only Stripe prices only when a Stripe test account is ready.

## Environment settings

Use the staging project dashboard and Vercel's own secret environment-variable UI; never commit, paste into chat, or reuse production credentials. The initial mode deliberately rejects working email, Xero, map and payment credentials. Use the legacy Supabase anon and service-role JWT keys of **the staging project** for the current SDK and guard; only the anon key is browser-facing. The JWT payload check is a consistency check, not a signature verification or a replacement for Supabase authentication.

| Setting | Value / action |
|---|---|
| SKIPLOGIC_DEPLOYMENT_MODE | staging |
| SKIPLOGIC_STAGING_PROJECT_REF | staging project ref from its dashboard |
| SKIPLOGIC_PRODUCTION_PROJECT_REF | different production project ref (identifier, not key) |
| NEXT_PUBLIC_SUPABASE_URL | staging Supabase HTTPS origin |
| SUPABASE_URL | same explicit staging origin |
| NEXT_PUBLIC_SUPABASE_ANON_KEY | staging legacy anon key |
| SUPABASE_SERVICE_ROLE_KEY | staging legacy service role key; server-only secret |
| SKIPLOGIC_STAGING_SITE_ORIGIN | separate staging HTTPS origin |
| NEXT_PUBLIC_SITE_URL | same staging HTTPS origin |
| NEXT_PUBLIC_APP_URL / NEXT_PUBLIC_BASE_URL | unset or same staging origin |
| NEXT_PUBLIC_SUPABASE_PROJECT_URL | unset or same staging database origin |
| SKIPLOGIC_STAGING_PROVIDER_MODE | disabled |
| STRIPE_SECRET_KEY | sk_test_fixture_only (not a working key; required for module imports) |
| NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY | pk_test_fixture_only or unset |
| RESEND_API_KEY | unset or re_fixture_only |
| TERM_HIRE_RECOVERY_ENABLED | false initially; can enable office actions after synthetic users and data exist |
| TERM_HIRE_SEND_ENABLED | false |
| TERM_HIRE_EXTENSION_CHECKOUT_ENABLED | false |
| TERM_HIRE_XERO_ENABLED | false |
| CRON_SECRET | unset initially |
| XERO_CLIENT_ID / XERO_CLIENT_SECRET / XERO_REDIRECT_URI | unset |
| STRIPE_WEBHOOK_SECRET / STRIPE_CONNECT_* / RESEND_WEBHOOK_SECRET | unset initially |
| GOOGLE_MAPS_API_KEY | unset |

Use a separate Vercel project with no production environment copied. Deploy manually with the custom `vercel.staging.json` (no cron schedules; development configuration requires staging mode). The CLI supports explicit project selection and a local config: verify the intended Vercel scope and project ID before invoking.

```sh
vercel deploy --scope YOUR_SCOPE --project YOUR_STAGING_PROJECT --local-config vercel.staging.json
```

Do not use this command with the live project. Do not enable automated deployments on the current development branch. No deployment is triggered by these repository changes.

## Acceptance sequence

1. Confirm the separate Supabase project and origin, stage environment variables and build guard. With providers disabled, verify sign-in, new workspace creation, subscription restrictions, office/owner/driver roles, live booking workflow against synthetic jobs, scheduler and recovery UI.
2. Set `SKIPLOGIC_STAGING_PROVIDER_MODE=stripe-test` only after creating dedicated Stripe test keys, a connected test operator, test catalogue prices and signed test-only webhooks. Do not use live keys. Webhook handling deliberately does not extend a production hire from a test-mode payment; the real applied-payment transaction is independently verified with simulated inputs in isolated staging.
3. Resend and Xero remain blocked in the current staging guard; implement and verify an exact test-recipient allowlist and selected Xero Demo Company enforcement before enabling provider credentials. Do not allow a live customer recipient or live Xero organisation. Do not equate provider acceptance to confirmed email delivery.
4. Run smoke checks, review exceptions and document provider response evidence. No production deployment or configuration change without explicit owner approval.

## Existing verification commands

```sh
node --test tests/staging-environment.test.mjs
```

The development build workflow runs these checks and the existing synthetic browser acceptance suite. This workflow does not deploy. The guard is checked at Next.js startup/build and before creating the server database client; a successful build does not establish that staging provider secrets or the real deployment have been configured.
