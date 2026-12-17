# Invoices awaiting confirmation

Prepared on verified production and main commit `a9fec254077116bc2ff93392f3f486291a12e1ae`. No migration, configuration, dependency or background job changes.

- `src/components/admin/InvoiceDirectory.tsx` adds client and site suburb between purchaser and balance. A light orange row and amount label identify invoices with pending payments. Select **Awaiting confirmation** to narrow the list. Refresh after confirming or rejecting evidence in **Invoice & payments**.
- `src/lib/invoiceDirectory.ts` and `src/lib/invoiceDirectoryPolicy.ts` add `clientName`, `suburb` and `pendingCents` to the protected invoice GET response and accept `status=pending`. Client business falls back to the contact name. Site suburb falls back to the saved product suburb and then the current product suburb.
- The pending filter uses the existing composite payment-to-invoice foreign key before pagination. Totals use only pending evidence for each intended invoice on the authorised page. Cleared allocations still determine paid and outstanding amounts. Invoice status, payment confirmation, commission calculations and customer documents are unchanged.

## Checks

- `tests/invoice-directory.test.mjs` exercises the real query builder with mock responses, including role and region restrictions, payments against two invoices on one sale, filter pagination, fallbacks and rejected evidence. `tests/menu-configuration.test.mjs` separates pending evidence from the existing allocation pagination fixture.
- `tests/integration/invoice-directory-browser.mjs` exercises the real component with sample data and the built styles at five widths from 320 to 1280 pixels. Checked the highlight, link destinations, filter, empty state and clearance on refresh. Reviewed desktop and mobile screenshots.
- All 1,038 tests, type-check, lint, production build with synthetic configuration and whitespace checks passed. The database transport test requires local loopback access.
- Read-only production SQL verified the foreign key, client and suburb coverage on all 13 invoices, and zero pending payments at inspection. No live authenticated UI or end-to-end REST check. For release verification, inspect the list and filter without submitting financial changes or creating sample records.
