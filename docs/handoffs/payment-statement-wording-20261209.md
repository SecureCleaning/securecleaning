# Editable payment-plan statement emails - 9 December 2026

## Scope and status

User requested editable wording on the email accompanying a payment-plan statement, then added an optional checkbox to CC the regional agent when sending on their behalf. Implementation is complete and locally validated. This request does not itself authorize a new deployment. No production records, financial data, emails or SMS were changed/sent during implementation or testing.

Source: `/Users/lyle/.codex/worktrees/b3b0/securecleaning-codex-handoff-20260331-144602`.

Baseline independently verified from actual `securecleaning.com.au` READY alias and fetched main: `86e0ff7a15d83d122da3f7f44e72ae25d94d2fd0`, deployment `dpl_jS68gDq1sNh6BFPVEMrNB3BmSXmV`. Checkout was clean before editing.

## Exact files

- `src/components/admin/PaymentPlanDirectory.tsx`
- `src/lib/paymentPlanStatementPolicy.ts` (new)
- `src/lib/paymentPlanStatementEmail.ts`
- `src/lib/paymentPlans.ts`
- `tests/payment-plans.test.mjs`
- `tests/integration/payment-plans-browser.mjs`
- This handoff document.

## Behavior

- The selected cleaner has editable subject and multiline message fields, with Reset wording. Greeting, branded header, current financial statement, payment instructions and Team Access signature remain automatic.
- The message appears above the statement in HTML and plain text. User text is escaped; subject/message are validated and bounded (200/4,000 characters). Control characters and multiline subject injection are rejected.
- Drafts remain separate per cleaner while the page is open, including when switching filters or refreshing the report. No server-side saved template/default is changed. Reloading the page discards these unsent drafts.
- Optional CC checkboxes list active, uniquely linked Team Access regional profiles. Owners/managers may choose additional copies. Agents already receive their sender copy and cannot add other agents.
- A CC receives the whole statement, so the regional profile must match every outstanding included site's state. Proposed/settled schedules do not broaden this scope. A statement spanning multiple states has no additional regional-agent CC option; this intentionally avoids leaking another region's finances. No automatic statement splitting is added.
- CC emails come from Team Access, not browser-supplied email addresses. Profile/account activity, region and current email are rechecked on preview and send. Duplicates and any address equal to To are removed.
- Existing sender copy, From, Reply-To and sender signature are preserved. Copying an agent does not impersonate that agent or change reply routing.
- Preview shows all recipients and exact wording. Back to editing retains the draft. Edits discard the preview and review acknowledgement. Send uses the reviewed draft; server rebuilds the payload and requires its fingerprint to match.
- The existing financial-report duplicate key deliberately does not include subject, message or CC. Changing these cannot resend an already-sent or uncertain statement. Edited payloads are stored in the existing immutable-at-send payload snapshot.

## API/data contracts and rollout

No migrations, dependencies, environment variables or new endpoint are required. Existing report/history shapes remain unchanged.

Existing authenticated `POST /api/admin/payment-plans` accepts a new read-only `action: 'email-options'` with `cleanerId`, returning `{ ccAgents: [{ id, name, email, state }] }`. It reuses report access checks and route origin/size/rate protection.

Preview/send accept optional `subject`, `message`, `ccAgentIds: string[]` (Team Access IDs). Omission uses defaults and preserves the sender-only copy. Existing `payload_snapshot` JSON already supports the resulting subject/HTML/text/CC. No financial tables or payment calculations are modified.

## Verification

- `npm run type-check`: passed.
- `npm run lint`: passed, no warnings/errors.
- `npm test -- --test-concurrency=2`: all 1,005 passed. Initial restricted run could not open one existing localhost test server; authorized local-server rerun passed completely.
- `npm run build`: passed with `NEXT_PUBLIC_SUPABASE_URL=https://build-only.invalid`, `NEXT_PUBLIC_SUPABASE_ANON_KEY=synthetic-build-only`, `NODE_OPTIONS=--max-old-space-size=8192` (synthetic compile-time values only).
- `git diff --check`: passed.
- Focused suite covers custom HTML/text output and escaping, malformed input, financial-data preservation, preview fingerprint changes, altered/deactivated/out-of-region CC recipients, mixed-state confidentiality, deduplication, and prevention of resends after wording/CC edits.
- Actual React directory and actual email renderer exercised in isolated headless Chrome at desktop and 390px mobile widths. All APIs mocked and external requests blocked. Covers editing, blank-field gating, per-cleaner draft isolation, optional CC preview/send, fresh review after edits, keyboard/Escape focus return, existing statement filters/history/error handling and mobile layout.
- Inspected editor desktop/mobile and mobile email-preview screenshots. No customer mail-client delivery or authenticated live-page QA performed.

Browser reproduction (existing local tooling, no dependency changes):

```sh
ESBUILD_MODULE=/Users/lyle/.npm/_npx/67eb4586ca667318/node_modules/esbuild/lib/main.js PLAYWRIGHT_MODULE=/Users/lyle/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs node --loader ./tests/ts-loader.mjs tests/integration/payment-plans-browser.mjs
```

Evidence: `/tmp/statement-wording-{focused,tests,types,lint,build,browser}.log`; editor screenshots `/tmp/statement-wording-editor-desktop.png`, `/tmp/statement-wording-editor-mobile.png`.

## Remaining work

Route the ready patch through SC when deployment is authorized. Reverify main/actual READY before integration and preserve concurrent changes. No backfill or resend is required or authorized. Production visual QA remains for a signed-in staff session after release; do not send a test statement or alter financial records without explicit user authorization.
