# Term hire revenue recovery — release and acceptance gates

**Development only. Do not apply this schema, configure production webhooks, deploy, send live mail, charge customers, or alter existing jobs without Owain's separate approval.** The only active connected Supabase project observed is production; the other project is inactive and was not restored. CI uses a disposable PostgreSQL 17 fixture and a local application with intercepted provider calls. This is not a hosted staging deployment or proof of real Resend/Stripe/Xero settlement.

## Release controls

All default to off unless exactly "true":

- TERM_HIRE_RECOVERY_ENABLED — master gate for new manual/automated recovery actions.
- TERM_HIRE_SEND_ENABLED — provider dispatch; must also have master enabled.
- TERM_HIRE_EXTENSION_CHECKOUT_ENABLED — new customer checkout; master also required. Existing signed payment confirmations still resolve a payment already taken.
- TERM_HIRE_XERO_ENABLED — hourly accounting processing and owner-only manual reconciliation; master also required.

The company must separately enable term hire, final notices and automatic collection and set its own grace period (default 48 hours). Vercel schedules the generator hourly, outbox at :10, accounting at :25. Verify plan, runtime limits and webhook configuration in staging. The development branch is explicitly excluded from Vercel deployment. Never point a staging app at the production DB or payment/email credentials.

## Email, payment and collection guarantees

Legacy email_outbox messages with NULL recovery_cycle are excluded by the new worker, not deleted or altered. The 872-row synthetic backlog and closed/changed-cycle jobs are tested. Each current reminder cycle/template is unique; the exact message, price quote, recipient and cycle are retained. The worker claims once, rechecks eligibility, sends with provider idempotency and signed correlation tags, and never blindly retries uncertain sends. Resend delivery webhooks require verified signature, matching tagged outbox row and actual primary recipient. Unrelated mail on the provider account is ignored. Acceptance isn't delivery. The 48-hour clock starts on confirmed delivery receipt or recorded successful phone notice; provider failure/missing email is a call exception. Per-company last completed reminder scan and outbox pass, old/new pending counts, failures, unconfirmed acceptance and latest delivery are visible in the action centre; a two-hour missed heartbeat is highlighted when automation is enabled. A worker pass never proves emails delivered. The worker excludes a current hire with confirmed notice/collection flag from further reminders.

Customer extension links require explicit click; the notice's quoted price and hire cycle are bound to the token. One customer checkout per cycle, on the operator's own Stripe Connect account only. The Stripe Connect webhook re-retrieves the session in the signed event account and verifies amount, mode, metadata, currency, session and intent. Test mode can record review in an isolated fixture but cannot extend a live hire. Paid receipt outbox creation and hire extension occur together in one transaction; each applied live extension gets at most one receipt. Missing/changed customer email is a visible review item, not a blind send. A customer collection request is explicit, idempotent, and flags the job without inventing a date. A paid extension cannot silently cancel an explicit collection request or a booked/collected job. An automatic overdue flag alone can be cleared by an applied payment before collection is booked. Owners may grant an audited free extension; ordinary office users cannot.

Legacy platform-account test payment webhooks are ignored, and a genuine legacy live payment produces an error/retry for manual reconciliation (not a silent hire extension). Before release, check Stripe for any outstanding platform-account term-hire payments/active checkout sessions and resolve them explicitly. No legacy platform checkout fallback.

## Xero accounting

New, applied, verified live extension payments are processed separately from checkout by the optional accounting worker. Owners may check/reconcile a payment via the Term Hire Action Centre. Settings require explicit extension sales account, card clearing account, exact active Xero tax-rate name and a selected organisation. The existing customer must match one unambiguous active Xero contact by account code, or name and email. No guesswork, no automatic new contacts or default tax assumptions.

Accounting uses a unique reference per extension, a durable invoice-creation claim and a separate durable payment-recording claim. Once a POST/PUT has been attempted, further checks may discover/verify the external object but cannot repeat that write blindly. Xero idempotency caches keys for only six minutes; durable local claims do not expire (https://developer.xero.com/documentation/guides/idempotent-requests/idempotency/). Invoice identity, amount, currency, contact, line, tax, reference, and the clearing payment's identity/account/reference/amount are verified before marking accounting complete. The invoice link alone is not proof of payment. Failed/uncertain accounting, changed config, refunds/disputes, late payment requiring review, and absent or ambiguous contacts need an owner/accounts review. Unresolved items stay visible even after 30 days. No automated refund or dispute resolution.

## Acceptance checklist

1. Run the development CI workflows; review synthetic browser screenshots and disposable PostgreSQL tests. All tests must use fixtures only; no real email, charge or Xero mutation.
2. Provision an approved separate staging project or a local full Supabase instance from schema only (no customer data), apply database/term-hire/recovery-release-candidate.sql, verify grants/constraints/triggers against the full schema, and confirm the browser-facing normal booking/edit/collection workflows.
3. Configure staging-only Resend destination, signing secret and safe recipient addresses; verify accepted, delayed, delivered, bounced and unrelated events, and validate exact action links. Confirm the worker cannot replay legacy messages.
4. Use Stripe test keys/connected test operator. Verify explicit checkout, correct tenant routing, amount, event signature, no accidental live extension, duplicate delivery, stale/collection-requested late payment review. The actual applied-payment transaction is separately exercised with a simulated live flag in disposable tests only. No test flag to mutate production.
5. Connect a Xero Demo Company (never Cox's Xero organisation), configure explicit accounts and tax rate, use synthetic invoice/payment scenarios to validate the API and owner review. Do not enable financial writes until approved. The mocked tests exercise recovery after lost invoice/payment responses but do not prove real Xero acceptance.
6. Review actual staged office screens and collection scheduler interaction, webhook health and failure alerts, migration/index performance, rollback controls, and approved release with global flags off initially. Enable per-tenant settings in controlled stages, check no pending legacy dispatch, then monitor genuine revenue, collection, receipt and accounting exceptions.

The migration changes schema/permissions and creates functions only; it does not rewrite existing hire or payment rows. Actual production and provider systems remain untouched by development.
