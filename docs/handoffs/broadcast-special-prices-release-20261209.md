# Broadcast special prices release - 9 December 2026

Baseline main and actual production READY independently verified a32fd42ba746f4258bd2dab466c510c2d47885c4, deployment dpl_8MD3uPGxyyXkrzDradFNsJFaQ9YV. Integrated exact11 intended b3b0 files described in broadcast-special-prices-20261209.md. All other current checkouts clean except unrelated preserved e018 CSVs.

Broadcast-only optional per-contract GST-inclusive offers; preview/send show original/Now/savings and save immutable campaign JSON. Product standard prices, sales, annual values and commissions unchanged. Existing Do Not Deal not_sent guard retained. API adds optional productOffers; campaign JSON adds optional offerPriceIncGstCents. No new endpoint, migration, environment or dependency changes.

Validation: type-check, lint, all999 tests, production build, diff check and isolated actual campaign SQL passed. Exact live function body MD5 a6868ddefba02901aa7d0b863bc2cbd4 matches the isolated tested source. Source actual-workspace mocked desktop/mobile browser tests passed; coordinator visually inspected the mobile fixture. Authenticated live UI/send not exercised; no customer test writes or messages authorized.

Rollback caveat: keep offer-aware renderer and worker together while discounted campaigns have unsent recipients; otherwise pause/review before downgrade. Never reset recipient delivery statuses.

Pre-release full-row sorted MD5 preservation evidence:

| Table | Rows | Digest |
|---|---:|---|
| contract_products | 23 | 2d6bf2539bd3c3cdf21ec7cc81d5a723 |
| contract_product_sales | 11 | e3f668d2d36a326113a6633620c1630b |
| contract_sale_invoices | 10 | 8cdc476ebf3d864f6e8187c4e76096bc |
| contract_sale_payments | 17 | a6bc5c5775b39d4ddd81a708a29b425b |
| contract_commission_assignments | 9 | 10c81413e29f7d21035e8a1fe0ea01a8 |
| contract_commission_claims | 7 | 4bd14dc5e34ef0d801862a2b3e6def13 |
| contract_commission_payouts | 7 | 8d81c031811ea21e43dcb31615cf2643 |
| cleaner_broadcast_campaigns | 26 | bbf83bb488b05a67fd63d94ec4881a40 |
| cleaner_broadcast_campaign_products | 98 | b3dbc26732bcee5e64691f10945c082a |
| cleaner_broadcast_recipients | 7332 | 711bf6f0f987b37b329688a59cde8fcf |

