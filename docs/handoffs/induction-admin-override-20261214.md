# Early cleaner inductions

Prepared 14 December 2026 against verified production and main `ecf2e327ee8e9ab29a5610093247ab3b957ff1c7`. Awaiting an authorised SC Deploy release.

## Product Sales

Both the Inspection panel and the scheduling service previously required a signed cleaner agreement and a cleared deposit, even for a cleaner-only invitation. A read-only check confirmed both were outstanding for the reported sale. No previous inspection or cleaner invitation was recorded.

In Inspection step 2, an Owner selects Cleaner only and ticks Admin override for an active sale with either requirement outstanding. Preview the cleaner confirmation and review the time, location and message before scheduling. Check the calendar first. Partner bookings, deep cleans and travel time can block a slot. A changed appointment or recipient selection requires another preview.

The invitation and staff calendar copy retain the existing delivery and duplicate protection. The client receives no email, calendar invitation or SMS. Scheduling records the inspection and moves the sale to `inspection_scheduled` on success. It leaves the agreement, invoice, payments and handover requirements intact. A failed attempt can have an authorisation log without a successful booking. Check the scheduled event and delivery history before retrying.

## Files and contract

- `src/components/admin/ContractSaleInspectionPanel.tsx` adds the unchecked one-off control, outstanding checks and preview reset.
- `src/lib/contractSales.ts` validates the authenticated role and recipient mode, checks the latest agreement and allocated deposit, binds the exception to the preview, records authorisation and reports calendar conflicts.
- `tests/fixtures/induction.mjs`, `tests/inspection-sms.test.mjs` and `tests/integration/induction-recipients-browser.mjs` cover service and UI behaviour.

On the existing protected `/api/admin/contract-sales` endpoint, `inspection-confirmations.preview` and `inspection.schedule` accept optional `adminOverride: true` for the Owner with `recipientMode: 'cleaner_only'`. The preview returns `override` as null or the checked `agreementSigned` and `depositConfirmed` flags. Ordinary fingerprints are unchanged. The existing audit log records `contract_sale.inspection.override_authorised` before reservation and includes the exception on successful scheduling. No migrations, environment changes, new endpoints or dependencies. Release panel and service together. Refresh older tabs.

## Checks

Type-check, lint, 1,026 automated tests, production build with synthetic public configuration and whitespace checks passed. Browser checks at 1360 and 390 pixels used fictional records and intercepted requests. They covered the agent restriction, Owner opt-in, preview invalidation, recipient switching, cleaner and staff copies, calendar event and absence of client SMS. No production writes, live calendar booking or real messages. Authenticated production UI and real delivery remain untested.
