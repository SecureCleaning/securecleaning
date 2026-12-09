# Broadcast-only special prices — 9 December 2026

## Request and release status

The user approved the interactive design and requested: "implement changes". Implementation is complete and ready for the next explicitly authorized SC release. This task has not committed, pushed, migrated, deployed or sent customer messages.

Source checkout: `/Users/lyle/.codex/worktrees/b3b0/securecleaning-codex-handoff-20260331-144602`.

Started from independently verified production/main `4fc18485708f31bb0eef0d2e8d06033a883e6f1a`. During implementation, production moved to `a32fd42ba746f4258bd2dab466c510c2d47885c4` (actual domain READY deployment `dpl_8MD3uPGxyyXkrzDradFNsJFaQ9YV`). Preserved this task's changes, fast-forwarded to that exact release and reapplied only the task patch. All validation below is on `a32fd42` plus this patch. The newer Do Not Deal `outcome === 'not_sent'` broadcast rejection handling remains intact.

## Behaviour

- Products > Broadcasts > Choose available products now includes "Special pricing for this email". Each included contract has an optional checkbox and GST-inclusive offer input.
- Enabled offers start blank; a positive price strictly below the current purchase price is required, with at most two decimal places. The UI shows the original price, the new price and dollar/percentage saving.
- Unselected products cannot retain hidden active offers. Changing state, completing the queued request or explicitly starting a new broadcast clears offers. Reusable subject/message templates do not store special prices.
- Preview and send share the same renderer. Discounted cards show "Special offer", crossed-out original price, "Now" price and saving. Other cards retain normal pricing. Annual contract value is unchanged. Fractional-dollar amounts are retained, rather than rounded to whole dollars.
- HTML and plain-text versions include the offer. Customer wording explains that it applies to this email, is subject to availability and can be discussed by replying with the contract reference; the general jobs page still shows standard prices.
- Any offer edit invalidates the preview. Inputs are disabled while a preview/send action is pending. The server rejects unselected/inaccessible products, invalid prices, fabricated/stale original prices and a send whose offer no longer matches its preview.
- Offers are copied into campaign product snapshots, never into `contract_products`. The worker uses saved snapshots, so later product edits do not alter queued offer prices. Final recipient HTML/text preserves the exact sent offer for history.
- An idempotency key cannot change, acquire or lose saved offers. After RPC creation the service reloads persisted snapshots and checks them before queueing, including concurrent same-key races. Existing campaign/recipient leases, provider idempotency, suppression checks, unknown-outcome handling and sent-recipient skips are preserved.
- Existing normal-price broadcasts keep their old fingerprint format and continue without offer fields.
- Broadcast grid and fieldset width constraints now allow the editor and preview to fit a phone.

## Exact intended files (11)

1. `src/components/admin/BroadcastSpecialPrices.tsx` — new offer editor.
2. `src/components/admin/ContractProductsWorkspace.tsx` — selection/draft validation, preview/send payload, resets and mobile layout.
3. `src/lib/contractProductBroadcastOffers.ts` — integer-cent parsing, validation, snapshot offers and price presentation.
4. `src/lib/contractProductBroadcasts.ts` — preview binding, snapshot checks, email rendering, worker continuation and text alternative.
5. `tests/contract-product-broadcast-offers.test.mjs` — eight behavioural regression cases.
6. `tests/fixtures/broadcast-offers.mjs` — fictional mocked service/database/provider fixture.
7. `tests/background-broadcast-delivery.test.mjs` — supplies the new helper to the existing delivery fixture; all duplicate/uncertain-delivery tests retained.
8. `tests/contract-products.test.mjs` — updates the old source assertion to follow the extracted saved-products loader.
9. `tests/integration/broadcast-offers-browser.mjs` — actual workspace and email renderer, isolated browser with mocked APIs.
10. `tests/integration/broadcast-offers-postgres.mjs` — existing campaign function executed in isolated PostgreSQL.
11. This handoff.

## API/storage and prerequisites

No database migration, environment setting or dependency change is required. Existing `product_snapshot` JSON accepts the additional optional field and the deployed campaign function preserves it verbatim (verified using its exact current definition in PGlite).

Existing authenticated `broadcast.preview` and `broadcast.send` actions accept an optional `productOffers` array:

```json
{
  "productOffers": [
    {
      "productId": "selected-product-uuid",
      "originalPriceIncGstCents": 200200,
      "offerPriceIncGstCents": 175050
    }
  ]
}
```

The original value is an expected-price check, not an authority: it must equal the product price fetched under the actor's existing permissions. The saved `purchasePriceIncGstCents` remains the original price; `offerPriceIncGstCents` is additive and broadcast-only. No new endpoint or permission is introduced. Original product prices, product-sale prices, commissions and existing campaign records are not backfilled or edited.

The existing background email worker must remain enabled; its setup is unchanged. Do not roll back to an offer-unaware renderer while discounted campaigns have unsent recipients, since the older renderer would ignore their optional offer field. Keep this renderer or pause/review those campaigns before rollback. Do not reset recipient statuses or auto-enrol historical campaigns.

## Validation and manual review

- `npm run type-check`: passed.
- `npm run lint`: passed; only the existing Next lint deprecation notice.
- `npm test -- --test-concurrency=2`: **999/999 passed**.
- Production build with synthetic Supabase placeholders and an 8 GB Node heap: passed. Initial default build hit the local 2 GB heap ceiling; the next attempt confirmed missing build-only environment values. Neither was an application failure; the final configured build passed.
- `git diff --check`: passed.
- Focused tests cover malformed/duplicate/negative/zero/fractional/too-high offers, exact cents, unchanged products/annual values, hidden/unavailable/wrong-state/inaccessible products, forged original prices, stale previews, post-preview price changes, immutable saved offers, concurrent creation and repeated delivery without resends. Existing unknown-outcome, quota and suppression tests pass.
- Isolated PostgreSQL test executed the current `create_cleaner_broadcast_campaign_v3` function and its ACL statements, verifying exact JSON offer/original/annual values, canonical product preservation, retry snapshots, recipient deduplication, legacy normal-price compatibility and no public/authenticated execution.
- Actual React workspace browser test passed with fictional data and all external traffic blocked. Verified independent offers, invalid-price blocking, preview invalidation, product/state changes, ordinary and special email cards, mock queue submission, exact persisted mock price and clearing the offer for a new broadcast.
- Desktop and 390 px phone editor/email screenshots visually inspected. No horizontal overflow. React review completed: derived draft validation, no added effects, stable product keys, labelled inputs, inline error descriptions and disabled pending controls; existing authorization remains server-side.
- No actual production records, email/SMS sends, customer test broadcasts or customer browser sessions were used. Native email-client delivery and authenticated production UI checks remain for post-release read-only QA; browser render verification is synthetic.

Reproduction:

```sh
npm run type-check
npm run lint
npm test -- --test-concurrency=2
NEXT_PUBLIC_SUPABASE_URL=https://build-only.invalid NEXT_PUBLIC_SUPABASE_ANON_KEY=synthetic-build-only NODE_OPTIONS=--max-old-space-size=8192 npm run build
PGLITE_MODULE=/tmp/sc-payment-plan-tests/node_modules/@electric-sql/pglite/dist/index.js node tests/integration/broadcast-offers-postgres.mjs
ESBUILD_MODULE=/Users/lyle/.npm/_npx/67eb4586ca667318/node_modules/esbuild/lib/main.js PLAYWRIGHT_MODULE=/Users/lyle/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright/index.mjs node --loader ./tests/ts-loader.mjs tests/integration/broadcast-offers-browser.mjs
git diff --check
```

Screenshots: `/tmp/broadcast-offers-editor-desktop.png`, `/tmp/broadcast-offers-editor-mobile.png`, `/tmp/broadcast-offers-email-desktop.png`, `/tmp/broadcast-offers-email-mobile.png`. These contain fictional examples only.

SC should freshly verify main/actual production, integrate the exact intended patch alongside other authorized ready work, rerun release checks and verify the exact READY alias. Do not send a real test email or edit any existing product/campaign as part of release QA.
