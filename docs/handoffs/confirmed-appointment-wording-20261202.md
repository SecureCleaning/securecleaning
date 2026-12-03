# Confirmed site inspection wording

## Request and baseline

The user requested clearer confirmation email and calendar invitation wording for appointments booked manually from a CRM lead. The previous email called the appointment confirmed but then said the team would review the request and arrange an inspection.

- Source checkout: `/Users/lyle/.codex/worktrees/b3b0/securecleaning-codex-handoff-20260331-144602`.
- Independently verified live production and main: `d6da5e2e01f2dee6986f0642381bfac2833d241d`.
- Actual READY production alias: `securecleaning.com.au`, deployment `dpl_BHgm3UjGZiTtzsoPQYhoCaiXwwis`.
- No deployment was requested for this change. Route release through SC when authorized.

## Changes

- `src/lib/email.ts`: confirmed CRM and direct partner bookings say a Secure Cleaning team member will attend; use Appointment details/reference and Confirmed inspection date labels; ask for site access; explain the walkthrough, quote and scope emailed after the visit, and customer review. Reply instructions cover rescheduling and access information.
- `src/lib/calendarInvite.ts`: the confirmed customer invitation describes attendance and the quote emailed after the visit, with matching access/change instructions.
- `tests/email-provider-routing.test.mjs`: exercise both confirmed sources through the real installed provider adapter with mocked transport. Verify customer copy, reply routing, unchanged times/UID/status, staff-only notes and separate staff notification. Existing provisional-request assertions verify that requests are not described as confirmed.

Unconfirmed/public request wording remains provisional. Appointment proposal/decline emails, product-sale induction emails, send triggers, recipients, SMS, persistence, calendar timing and private-note handling are unchanged. Existing sent messages are not modified or resent.

## Validation and release requirements

- Type-check and lint passed.
- All 950 tests passed. The restricted first run blocked a local HTTP listener in an unrelated database transport test; rerunning with that local capability allowed passed the entire suite.
- Production build passed with build-only synthetic Supabase values and a command-local 6 GB Node heap limit. Initial attempts exhausted the default 2 GB heap and then lacked the public Supabase build values; no production credentials were loaded and no project configuration changed.
- Diff whitespace check passed.
- Synthetic desktop (650 px) and mobile (390 px) email previews rendered and visually inspected. No horizontal overflow on mobile. Calendar content is tested after decoding and unfolding.
- Preview files: `/tmp/appointment-confirmation-preview.html`, `/tmp/appointment-confirmation-preview.ics`, `/tmp/appointment-confirmation-desktop.png`, `/tmp/appointment-confirmation-mobile.png`.
- No live customer email-client preview was sent. All rendering uses fictional data and mocked email/SMS delivery; browser page network is blocked.
- No migrations, environment, dependencies, API or data-contract changes.
- No customer records changed, calendar events created, emails or SMS sent. Production verification after deployment should remain read-only.
- Implementation complete and ready for SC. Main and actual READY production were rechecked and still matched `d6da5e2` before handoff.
