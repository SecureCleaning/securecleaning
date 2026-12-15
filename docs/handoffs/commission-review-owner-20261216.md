# Commission reviews and manual assignments to Lyle

Ready for SC Deploy review. No deployment requested for this patch. The starting commit was `80d8978a1bcc5f9562fac59281b26792b4627060` on main and the verified production alias. Production checks were read-only.

## What changes

- `src/components/admin/CommissionsWorkspace.tsx` shows the client and site suburb alongside the sale reference in reviews, assignment and revision displays. The owner can select Lyle for either or both roles on ordinary sales and see his share before confirming. At the current defaults, that is 20% per role or 40% combined on eligible amounts excluding GST. Corrections preserve locked rates.
- `src/lib/commissions.ts` adds optional clientName and suburb labels to owner sales and assignments, sourceName to assigned rows and a nullable ownerRecipient to the commissions GET response. It includes sales without balances and falls back to CRM business or contact name and product suburb where needed. The existing agents list stays restricted to active agents. No POST contract changes.
- `supabase/migrations/20261215220555_manual_owner_commission_recipient.sql` permits Lyle's specific active Team Access owner identity in manual assignment, correction and invoice receipt checks. Changing that account's identity in future requires reviewing both the service and SQL. No new role or privileges. No changes to automatic attribution, enquiry-source rules, existing rates or eligibility of payments.

## Rollout

1. Recheck production and main. Compare the current definitions of manage_contract_commission and record_received_commission_invoice with the reviewed predecessors. The migration aborts on unexpected body hashes or clause counts. Investigate drift before proceeding.
2. On release authorisation, capture financial and staff record counts and digests, apply the migration before the app and verify the digests are unchanged. Check that execution remains limited to the service role for application access. No backfill, retries, live assignments or messages. No dependency or environment changes.
3. With owner access, check review labels and both selectors without saving. Keep enquiry-source selection restricted to agents. The active owner must be explicitly selected for ordinary assignments. The change does not resolve any sale automatically.

## Validation

- `tests/commission-review.test.mjs` covers labels, fallbacks, role scoping and the separate owner option.
- `tests/integration/commission-revisions-postgres.mjs` ran against isolated PGlite with the real migration. It verified preservation, permissions, eligibility, mixed and combined allocations, stale rates, invoice replay, correction locks and payout. The invoice, enquiry-source and attribution SQL suites also passed.
- `tests/integration/commission-sources-browser.mjs` exercised the real component with mocked data at 1280 and 390 pixels. Reviewed the cards and assignment form visually. No live authenticated UI or financial writes tested.
- Type-check, lint, all 1,034 tests, production build with synthetic configuration and whitespace checks passed.
