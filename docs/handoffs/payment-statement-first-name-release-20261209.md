# Payment statement first-name release - 9 December 2026

Verified actual production READY/main baseline a82829ed9014ae57da8905edac8fb6bd06cd784a (dpl_6ZtV5bpuHiHwdmQq7UnHmKPnaYu2). Integrated exact3file b3b0 patch: paymentPlanStatementEmail.ts, payment-plans.test.mjs and feature handoff. Other checkouts clean except preserved e018CSVoutputs.

Greeting uses first trimmed whitespace-separated contact-name part, preserves hyphens/apostrophes and escapes HTML; no name yields Hi there. Both HTML/text and preview/mock-send tested. Saved names, amounts, recipients, signatures, duplicate protection and historical snapshots unchanged.

No migration/API/schema/environment/dependency changes. Full1006tests/type-check/lint/productionbuild/diff passed. Text-only actual renderer/service tests; no authenticated production visual/email-client test, no real emails/SMS or record writes.

Pre-release full-row sorted MD5 preservation evidence:

| Table | Rows | Digest |
|---|---:|---|
| cleaners | 557 | 03ec821c06339e2d4a2a49f74d49fff9 |
| contract_sale_payments | 17 | a6bc5c5775b39d4ddd81a708a29b425b |
| contract_sale_payment_allocations | 15 | b03ef3e1a8ad7554030bbe032bfa3647 |
| contract_sale_payment_plans | 5 | 55faab0c8774d3a584073f8909d96c00 |
| contract_sale_payment_plan_instalments | 12 | 6252f4159fa1a33e544ab4a00328cbd0 |
| contract_sale_invoices | 10 | 8cdc476ebf3d864f6e8187c4e76096bc |
| contract_product_sales | 11 | e3f668d2d36a326113a6633620c1630b |
| cleaner_payment_plan_statements | 0 | d41d8cd98f00b204e9800998ecf8427e |

