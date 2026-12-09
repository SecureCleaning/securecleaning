# Cleaner Do Not Deal release - 9 December 2026

Baseline independently verified: main and actual production READY 4fc18485708f31bb0eef0d2e8d06033a883e6f1a (dpl_Empg3JT7nyqmSKnLpzeQEpQ8gnTr).

Integrated exact 27-file e018 patch: owner-only registry UI/API, shared cleaner-detail badge, CSV and database intake guards, durable normalized contact identities and final To/Cc/Bcc checks on all three Resend POST transports. Includes focused tests and isolated SQL suite. Additive GET/POST /api/admin/cleaners/do-not-deal and optional doNotDeal detail flag. No environment/dependency changes.

Required migration applied before app: repository 20261209005127_cleaner_do_not_deal.sql -> database history 20261209010247, cleaner_do_not_deal. Do not replay because timestamps differ. Registry empty; no seed/backfill/enrollment. Six functions SECURITY INVOKER, empty search_path, service_role-only execution; private table RLS and service SELECT/INSERT only. Identity trigger enabled. Expected private-table RLS-no-policy informational advisory increases one; existing warnings unchanged.

Full validation: type-check, lint, 991 tests, production build, diff check passed. Actual isolated DND SQL suite plus cleaner-source and partner-intake suites passed. React review checked lazy collapsed listing, abort cleanup, owner authorization, labelled controls and mutation guards. Initial chained SQL command used wrong environment variable; rerun with PGLITE_MODULE passed. No authenticated production visual verification or real delivery test; previous release browser session needed staff login.

Other checkouts were clean at capture. Admin Improvements subsequently began broadcast-specific discount work; explicitly excluded as unfinished, preserve it on sync and reconcile the narrow broadcast failure-classification change separately.

No existing cleaner, suppression, customer, email history or financial record was changed. No emails/SMS were sent. Separate feature chat owns the user-authorized enrollment after release READY; release itself leaves list empty.

## Exact preservation before/after migration

All 15 full-row sorted MD5 checksums and counts unchanged:

| Table | Rows | Digest |
|---|---:|---|
| cleaners | 557 | 03ec821c06339e2d4a2a49f74d49fff9 |
| cleaner_comments | 2 | 82f47f1639f8c838711749a006771cd2 |
| cleaner_documents | 8 | 291d7b9605c92f9684acca95a8944a7d |
| cleaner_emails | 31 | 7776a42c5d50bf8a3e63a81a308f8285 |
| cleaner_email_batches | 0 | d41d8cd98f00b204e9800998ecf8427e |
| cleaner_broadcast_campaigns | 26 | bbf83bb488b05a67fd63d94ec4881a40 |
| cleaner_broadcast_recipients | 7332 | 711bf6f0f987b37b329688a59cde8fcf |
| cleaner_broadcast_suppressions | 146 | 6f066cc1c7d54fee55e5970f9660c23b |
| crm_email_suppressions | 3 | dde27757caa56008b9cce92a0ab7e689 |
| partner_cleaner_intakes | 2 | cdd07070a6ddda6586b99a9d08d62a70 |
| contract_product_sales | 11 | e3f668d2d36a326113a6633620c1630b |
| contract_sale_payments | 17 | a6bc5c5775b39d4ddd81a708a29b425b |
| contract_sale_payment_plans | 5 | 55faab0c8774d3a584073f8909d96c00 |
| contract_sale_invoices | 10 | 8cdc476ebf3d864f6e8187c4e76096bc |
| crm_communications | 293 | f32bfa32d3f32240516bcc491cc811ee |

