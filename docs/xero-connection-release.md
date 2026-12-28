# Xero connection lifecycle — release candidate

Only the internal-launch-readiness branch and SkipLogic Staging database were changed. No provider requests, real tokens, customer records or live deployment were involved.

## What changed

- Connection, organisation selection and disconnect require an active company owner/platform administrator; ordinary staff can read selected connection metadata. The status endpoint does not rotate credentials and returns no tokens.
- Cryptographically random PKCE verifier and signed ten-minute OAuth state bind the browser, initiating user and workspace, plus the connection revision. The callback checks active ownership and subscription before and after provider exchange, then conditionally writes.
- Xero connections are filtered using the authentication event for the current consent; only organisation ID and display name are retained in the new connection's choices.
- The selected organisation is unique across workspaces. Multiple choices can be stored before selection (the old database NOT NULL constraint made this impossible). Reconnect must authorise the existing selected organisation; the selection endpoint cannot silently switch it.
- A 90-second lease serialises refresh on each workspace connection. Token writes require the current revision and lease; a deleted/replaced connection cannot be restored by an in-flight refresh. Provider requests have 20-second deadlines.
- Settings shows the selected organisation name, owner-only controls and reconnect guidance.

## Release procedure
Before application deployment, inspect existing Xero association duplicates and backup/rollback plan. Apply database/xero/secure_connection_lifecycle.sql on the correct isolated database first. A duplicate selected organisation causes the unique index to fail; review it manually, never delete or reassign existing links automatically. This script was applied to staging on 28 December 2026. tests/xero-connection-db.test.sql ran in a rolled-back staging transaction; no Xero connection rows remained. JS regression tests run alongside the development build.

## Remaining gates
- Test with an approved Xero demo organisation and dedicated app credentials, including consent, multi-organisation selection, refresh and reconnect; the initial staging deployment guard intentionally rejects real Xero credentials.
- Xero may rotate tokens at the Xero-user/application level across organisations, not just within one workspace. Shared accountant logins across separate workspaces need a separate shared-token strategy or restriction before general launch. Real provider behaviour, application scopes and connection quotas need validation.
- Disconnect is local only, not a provider-side disconnect. Changing accounting organisation after disconnect requires accounting migration/reconciliation; existing customer and invoice IDs are not remapped. Do not change a live tenant's organisation without controlled verification.
- Invoice creation, monthly account invoicing, payment/refund idempotency, invoice reconciliation, token storage/encryption and provider delivery are separate release gates.
