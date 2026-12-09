# Payment statement first-name greeting - 9 December 2026

User: "can you change it to just first name only for the email". Applies to the payment-plan statement greeting only. Implementation complete; no new deployment request in this turn.

Source checkout: `/Users/lyle/.codex/worktrees/b3b0/securecleaning-codex-handoff-20260331-144602`. Started clean after independently verifying fetched main and actual `securecleaning.com.au` READY alias at `a82829ed9014ae57da8905edac8fb6bd06cd784a` (`dpl_6ZtV5bpuHiHwdmQq7UnHmKPnaYu2`).

## Files and behavior

- `src/lib/paymentPlanStatementEmail.ts`: use the first whitespace-separated part of the saved contact name in both HTML and plain text. Trim leading/trailing whitespace; preserve hyphens/apostrophes; escape the HTML greeting. Missing/blank names use `Hi there,` instead of a business name. Example: `Simone Care` becomes `Hi Simone,`.
- `tests/payment-plans.test.mjs`: update escaping coverage and verify first-name greeting in preview and mocked delivery, including whitespace, hyphen/apostrophe names and missing-name fallback. Confirm the stored contact name is unchanged.
- This handoff file.

No database query, migration, dependency, environment variable, API/data-contract or payment calculation changes. No customer/contact/payment records were edited. No emails/SMS were sent. Sender signatures, CC, subject/message editing and duplicate protection are unchanged. Historical sent snapshots are not altered.

## Validation and remaining work

- Type-check and lint passed.
- All 1,006 tests passed (`npm test -- --test-concurrency=2`, authorized local test server).
- Production build passed with synthetic build-only public configuration and 8 GB Node heap.
- `git diff --check` passed.
- Focused actual-renderer/service tests verify identical preview and sent greeting. Reviewed the source diff; no new browser or mail-client visual QA was performed for this text-only change.
- Evidence: `/tmp/statement-first-name-{focused,types,lint,tests,build}.log`.

Ready for SC integration when release is authorized. Reverify the live/main baseline and preserve concurrent work. No migration, backfill, record adjustment or test send is required. The report currently supplies the combined contact name, so extraction uses its first word; no additional cleaner lookup or name-field migration is introduced.
