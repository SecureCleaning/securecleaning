# Payment statement wording and agent CC release - 9 December 2026

Baseline independently verified main and actual production READY86e0ff7a15d83d122da3f7f44e72ae25d94d2fd0, deployment dpl_jS68gDq1sNh6BFPVEMrNB3BmSXmV. Integrated exact7files from b3b0; see payment-statement-wording-20261209.md for file list and behavior. No other ready code; unrelated e018CSVoutputs preserved.

Subject/message edit per email with reset and per-cleaner local drafts. Optional regional CC comes from active uniquely linked Team Access accounts, server-revalidated for every included site. Sender copy/From/Reply-To/signature unchanged. Changed wording/CC invalidates preview; report-based duplicate protection cannot be bypassed with edits. No payment calculations or existing rows modified.

No migrations, environment or dependency changes. Existing protected POST adds read-only email-options action and optional subject/message/ccAgentIds on preview/send. Existing payload snapshot supports edits. No new endpoint.

Validation: type-check/lint/all1005tests/production build/diff passed. Source actual-component/renderer mocked desktop/mobile browser checks passed; coordinator inspected mobile screenshot and recipient/dedupe code. Authenticated production visual verification remains pending staff login. No customer emails/SMS or test writes performed.

Pre-release preservation counts/full-row sorted MD5:

| Table | Rows | Digest |
|---|---:|---|
| contract_sale_payments | 17 | a6bc5c5775b39d4ddd81a708a29b425b |
| contract_sale_payment_allocations | 15 | b03ef3e1a8ad7554030bbe032bfa3647 |
| contract_sale_payment_plans | 5 | 55faab0c8774d3a584073f8909d96c00 |
| contract_sale_payment_plan_instalments | 12 | 6252f4159fa1a33e544ab4a00328cbd0 |
| contract_sale_invoices | 10 | 8cdc476ebf3d864f6e8187c4e76096bc |
| contract_product_sales | 11 | e3f668d2d36a326113a6633620c1630b |
| contract_commission_assignments | 9 | 10c81413e29f7d21035e8a1fe0ea01a8 |
| contract_commission_claims | 7 | 4bd14dc5e34ef0d801862a2b3e6def13 |
| contract_commission_payouts | 7 | 8d81c031811ea21e43dcb31615cf2643 |
| cleaner_payment_plan_statements | 0 | d41d8cd98f00b204e9800998ecf8427e |

