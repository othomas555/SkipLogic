# Tenant job numbering and privileged database functions

28 December 2026. Applied and verified on SkipLogic Staging only. No existing/live jobs were changed.

## Release order

1. database/jobs/tenant_job_numbering.sql — verify every existing active subscriber has a unique, nonblank job prefix; resolve duplicates manually. Back up and pause writes for the migration. The counter floor preserves existing reference numbers and the legacy AROC sequence high-water mark. No existing job numbers are renumbered.
2. database/jobs/protect_job_references.sql — prevent ordinary client prefix edits and reference changes or foreign-prefix injection. Privileged imports/maintenance preserve explicit historic references.
3. database/xero/restrict_legacy_token_columns.sql — legacy Xero access and refresh token columns on subscribers are no longer readable by normal clients. Nonsecret column reads are retained. Explicit-column browser queries are required; review any wildcard subscriber reads before rollout. This is a permissions finding, not proof that the columns contain actual credentials.

## Verification
Run tests/hosted-legacy-rpc-numbering.test.sql on a disposable full-schema test database. Hosted staging test passed, including both create_job_event overloads, alloc_job_number, log_job_override and get_my_run, active/inactive/driver/other-tenant cases, six-digit numbering, collision avoidance, reference tampering, positive legitimate subscriber read and denial of legacy token reads. Test rows rolled back. Existing SECURITY DEFINER warnings on the five intentional client-callable RPCs are expected; the tested cases passed but this is not a blanket security certification. Retain RPC tests for future migrations.

A prior hosted Xero lifecycle SQL test and seven GitHub workflows passed. No live Vercel, Xero, Resend or Stripe activity was performed. Before commercial release, verify real client and provider flows, credential rotation where appropriate, and production prefix/counter preflight.
