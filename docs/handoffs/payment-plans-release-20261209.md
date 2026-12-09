# Payment plans and brochure sender release - 9 December 2026

Baseline independently verified: ce54597eb22c043393315833455f900097e8e89a, actual production READY dpl_DvRS3gkvfcg6LCt9AAHfjvowF7s1.

Integrated 13 payment-plan files from b3b0 and 8 coordinator brochure-sender files. See the two feature handoffs for exact files and contracts. Other current checkouts have no ready source changes; unrelated e018 CSV outputs preserved.

## Changes and rollout

Invoices > Payment plans groups agreed schedules by cleaner, shows remaining/overdue/due dates, and supports manual preview/review/send of a combined statement. Existing financial records are read-only. Brochure enquiries now use Lyle's verified owner account for From, Reply-To, signature and CC, independently of regional CRM assignment. Unrelated mail senders unchanged.

Migrations applied before app release:
- Repository 20261207052405_partner_information_owner_sender.sql -> DB 20261209000352, partner_information_owner_sender.
- Repository 20261208232822_cleaner_payment_plan_statements.sql -> DB 20261209000405, cleaner_payment_plan_statements.
Do not replay based on timestamp differences.

New report and reserve functions are SECURITY INVOKER, fixed search_path, service_role-only execution. Statement ledger has RLS and no anonymous/authenticated grants, zero rows after migration. Its expected no-policy informational advisory increased by one; other legacy advisor counts unchanged.

## Validation

Combined type-check, lint, all 976 tests, production build and diff check passed. Both isolated actual SQL migration suites passed. Initial brochure SQL test library path was missing; rerun using the installed payment-plan PGlite library passed. Source mocked browser desktop/mobile tests passed; production browser verification follows deployment. No dependencies or environment changes. Additive protected payment-plan endpoint, service-only report/ledger and brochure reserve v2; existing financial APIs unchanged.

Production report read-only verification returned all three active schedules with the expected invoice totals and cleared allocations. No financial records, customer test records, emails or SMS were created or changed by this release work.

## Existing-record preservation

All 20 table counts and full-row sorted MD5 checksums matched exactly before and after both migrations. Only the new nullable assigned_staff_id key is excluded from historical partner_information_requests comparison; existing CRM assignments are included unchanged.

| Table | Rows | Unchanged digest |
|---|---:|---|
| contract_sale_payments | 17 | a6bc5c5775b39d4ddd81a708a29b425b |
| contract_sale_payment_allocations | 15 | b03ef3e1a8ad7554030bbe032bfa3647 |
| contract_sale_payment_plans | 5 | 55faab0c8774d3a584073f8909d96c00 |
| contract_sale_payment_plan_instalments | 12 | 6252f4159fa1a33e544ab4a00328cbd0 |
| contract_sale_invoices | 10 | 8cdc476ebf3d864f6e8187c4e76096bc |
| contract_product_sales | 11 | e3f668d2d36a326113a6633620c1630b |
| contract_products | 23 | b4d283303c7b83914af2f37428f0b1c4 |
| contract_commission_assignments | 9 | 10c81413e29f7d21035e8a1fe0ea01a8 |
| contract_commission_claims | 7 | 4bd14dc5e34ef0d801862a2b3e6def13 |
| contract_commission_invoice_allocations | 7 | bbc07011423efdc12fc5a6725a88ca58 |
| contract_commission_payouts | 7 | 8d81c031811ea21e43dcb31615cf2643 |
| contract_commission_received_invoices | 1 | 1eadcdf8e3253de33a0ec1d4e01bc9db |
| contract_commission_revisions | 1 | 706c98036c096f13440ce05b07130a9e |
| contract_commission_settings | 1 | 0300d7995169b9ac400c29cd3d281a20 |
| commission_source_rules | 1 | 97ec0c4be9701f5b252bc89af36e5b56 |
| clients | 201 | 4565e79d38bbd8ee88db67882486b949 |
| crm_opportunities | 201 | 9410489f0fc7cd50fbc501477be07a08 |
| crm_opportunity_notes | 78 | 9783fb6bcdcd898e8e7a74231c798148 |
| crm_communications | 293 | f32bfa32d3f32240516bcc491cc811ee |
| partner_information_requests | 1 | 10d43920959765a0e3d194d3dbd5fc35 |

