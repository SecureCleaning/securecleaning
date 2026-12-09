# Cleaner payment plans and combined statements

## Status and ownership

Ready implementation owned by the Admin Improvements chat in `/Users/lyle/.codex/worktrees/b3b0/securecleaning-codex-handoff-20260331-144602`, branch `codex/client-deletion-booking-lineage-20260924`. Started from clean, independently verified production `ce54597eb22c043393315833455f900097e8e89a`. Immediately before handoff, fetched main and independently inspected the actual `securecleaning.com.au` alias again: both remain that SHA, deployment `dpl_DvRS3gkvfcg6LCt9AAHfjvowF7s1`, READY.

The user requested a page showing outstanding, due and overdue plans by cleaner, covering multiple sites, with the ability to email a combined payment schedule. **No deployment or real customer send is authorized by this readiness handoff.** SC owns release integration. Preserve SC's separate pending Lyle brochure-sender patch and all other concurrent work.

## Result

Invoices now links to Payment plans for owner/manager and regional-agent accounts. The page groups by cleaner ID (never email), shows actual site names to authorized staff, and lists each instalment's due date, scheduled amount, paid amount, remaining amount and status. Summary cards show total outstanding, overdue, due today and the following seven days. Search supports cleaner/contact/email/site/locality/product/sale references. Filters include awaiting acceptance, settled/current plans and plans needing review.

The cleaner's email statement combines every outstanding agreed plan within the sender's permitted region(s), regardless of the list filter. It uses public contract references/localities, sale and invoice references; restricted client names and street addresses are omitted. The branded HTML and plain-text versions include the full schedule, cleared payments and balances. Preview displays the actual recipient, sender, reply-to, CC and complete email. Explicit review and Confirm & send are required. The current signed-in staff member's Team Access signature, reply address and CC are resolved using the existing cleaner email service. No emails are sent by visiting, filtering, previewing or refreshing.

## Financial rules

- Only allocations backed by a confirmed payment on the same sale reduce the invoice balance. Pending/rejected payments do not reduce it; pending payments are shown separately as informational.
- The schedule is the remaining invoice amount at plan creation. Deduct `opening_paid_cents` from confirmed receipts before applying later payments to the earliest instalment first, matching the existing payment-plan editor.
- Partial payments retain exact cents. Past due means a due date earlier than the displayed Melbourne business date; today is distinct. Next seven days excludes today and includes day seven.
- Proposed schedules and cancelled/replaced plans do not inflate debt; cancelled sales are excluded. Settled plans remain accessible under All current and settled plans.
- Invalid schedules, totals that do not reconcile with the invoice, cleared payments below the opening balance or above the invoice, unpaid plans marked settled, void invoices and multiple current accepted plans are flagged and excluded from totals. Statements for that cleaner are blocked until reviewed.
- Read-only production financial check: all three current active plans reconciled (invoice/schedule cents 330000, 495000, 440000; opening zero; each had 50000 confirmed cents). No row was changed.

## Files

- `src/lib/paymentPlanPolicy.ts`: pure grouping, FIFO allocation, due-date classification and reconciliation.
- `src/lib/paymentPlanStatementEmail.ts`: branded, escaped HTML/plain-text multi-site statement.
- `src/lib/paymentPlans.ts`: authorized report and preview/send/history service, fresh preview check and durable delivery claim.
- `src/app/api/admin/payment-plans/route.ts`: new private GET and guarded POST endpoint.
- `src/components/admin/PaymentPlanDirectory.tsx`: report, filters, responsive schedule tables, accessible native preview dialog and history.
- `src/components/admin/InvoiceDirectory.tsx`: Payment plans link only.
- `src/app/admin/invoices/payment-plans/page.tsx`: owner/manager page and agent redirect.
- `src/app/availability/invoices/[assigneeId]/payment-plans/page.tsx`: authenticated own-profile agent page.
- `supabase/migrations/20261208232822_cleaner_payment_plan_statements.sql`: new report function and isolated statement ledger.
- `tests/payment-plans.test.mjs`: financial, privacy, stale preview, delivery/idempotency, authorization and route tests.
- `tests/integration/payment-plans-postgres.mjs`: actual SQL fixture execution.
- `tests/integration/payment-plans-browser.mjs`: actual React UI with mocked API and external network blocked.
- This handoff.

## Migration, API and delivery controls

Apply the reviewed migration before deploying the application. It only creates a SECURITY INVOKER, service-role-only report function and a new RLS-enabled statement ledger with explicit SELECT/INSERT/UPDATE service privileges. No existing financial table, record, commission, schedule or payment is updated. Revoke inherited defaults before granting ledger access; DELETE is deliberately not granted. The report uses the existing active staff and state-access rules, computes all receipts in one database snapshot and avoids REST row-limit truncation. Agents are checked both in SQL and again in the service. History is restricted to their state. Owner/manager can view all states, matching existing invoice/product-sale access.

New endpoint: `GET /api/admin/payment-plans` returns `{ asOf, cleaners, assigneeId }`; POST supports `history`, `preview`, `send`, each with a cleanerId. Send also requires `reviewed`, current `fingerprint` and UUID `requestId`. Existing endpoint contracts are unchanged. Cross-origin, bounded-body, authentication, role/region and rate checks apply. Responses are private/no-store; unexpected errors do not expose database details.

Send rebuilds the statement from current records and Team Access before comparing the preview fingerprint. The ledger captures exact recipient/payload/actor/as-of date, provider ID and status. An unchanged financial statement to the same cleaner/email on the same business date is unique, including a repeat from another staff member. A database claim is written before the provider call; a per-request provider idempotency key protects transport retries. A cleaner with an unresolved sending/review_required attempt cannot receive another statement. Definitive provider rejection is recorded as failed; ambiguous outcomes or missing IDs require review; a lost final database update leaves the durable claim in sending. No automatic retries, recurring reminders, historical enrolment or bulk customer sends are introduced. The existing email helper's owner error notification remains in use on actual failed sends.

No environment or application dependency changes. PGlite 0.3.14 was installed with scripts disabled only in `/private/tmp/sc-payment-plan-tests` for isolated tests, not in the application.

## Validation and manual checks

- Full suite: 974 tests passed, including 10 new payment-plan tests.
- Type-check, lint, production build and diff check passed. Final completion is reconfirmed in the coordinator message.
- Actual migration executed in isolated PGlite with default privileges resembling Supabase. Verified owner/agent scope, disabled/viewer denial, cleared-only allocations, RLS, invoker-only function ACL, no public/authenticated access, duplicate/concurrent claims, service DELETE denial and unchanged hashes for all seven fixture business tables.
- Actual React browser fixture passed: two-site grouping, filters/search, complete email, private site-name omission, explicit review gate, keyboard Escape/focus restoration, duplicate feedback, uncertain-delivery warning retained through refresh, history and flagged-plan send block.
- Desktop and 390px phone layouts inspected. Financial tables scroll within their cards; page and email do not overflow. Phone search controls stack at usable widths.
- No live authenticated production UI check is possible until the migration/application are released. No production plan edits, booking changes, actual email/SMS sends or test customer writes occurred.

Reproduction:

```sh
npm run type-check
npm run lint
npm test -- --test-concurrency=2
NEXT_PUBLIC_SUPABASE_URL=https://build-only.invalid NEXT_PUBLIC_SUPABASE_ANON_KEY=synthetic-build-only NODE_OPTIONS=--max-old-space-size=6144 npm run build
PGLITE_MODULE=/private/tmp/sc-payment-plan-tests/node_modules/@electric-sql/pglite/dist/index.js node tests/integration/payment-plans-postgres.mjs
ESBUILD_MODULE=/Users/lyle/.npm/_npx/67eb4586ca667318/node_modules/esbuild/lib/main.js PLAYWRIGHT_MODULE=/Users/lyle/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs node --loader ./tests/ts-loader.mjs tests/integration/payment-plans-browser.mjs
git diff --check
```

Synthetic screenshots: `/tmp/payment-plans-desktop.png`, `/tmp/payment-plans-email.png`, `/tmp/payment-plans-mobile.png`, `/tmp/payment-plans-email-mobile.png`, `/tmp/payment-plans-customer-email.png`.

## Release checks and limits

SC must freshly verify live/main, review/apply this migration and preserve existing-table counts/digests before/after, integrate all authorized ready patches, rerun checks and verify the exact production alias. No migration has been applied by this task. After release, perform a read-only signed-in visit as owner and as regional agent. Preview only if authorized; do not use Confirm & send for QA against real cleaner records.

Statements are sent manually, one cleaner at a time. Dates use the explicitly labelled Melbourne business date. Separate cleaner records with a shared email remain separate groups. The email is a statement, not a new tax invoice or altered payment agreement. No PDF attachment or scheduled debt reminders are included. Provider acceptance is shown as Sent; it does not claim inbox delivery. Failed/uncertain attempts are deliberately not automatically retried; delivery review/reconciliation is an operational task, and there is no new force-resend or delivery-resolution control in this page.
