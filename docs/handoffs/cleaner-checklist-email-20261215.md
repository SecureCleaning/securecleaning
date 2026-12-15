# Completed site checklist for the cleaner

Ready for a future SC release. On 15 December 2026 the clean b3b0 checkout, fetched main and the READY production alias matched `d2cf4ff9818c3d01af451bffe50eff7e10e9daae`. This handoff does not request deployment.

## Workflow

1. Open Product Sales, Inspection, New site checklist. Save and print the compact worksheet to take on site.
2. Transcribe the paper answers and save again. The two formerly paper-only fields are now editable. Print remains a compact one-page worksheet. The email PDF expands populated answers and notes onto as many pages as needed.
3. Select the optional scope of works or alarm and keyholder fields as appropriate. The email includes client contact details, site access instructions and additional notes. Keep private notes in Activity. Review all free text before sending.
4. Choose **Email checklist to cleaner**. Review the address, PDF and email. **Send PDF to cleaner** goes only to the linked cleaner, with replies to the sending staff member. A repeat of the same PDF needs a fresh preview and explicit confirmation. Follow Up history shows the message and delivery status.

The typed checklist can be sent before or after operational handover. The existing sale permissions apply regardless of deposit or agreement state. Sending has no effect on inspections, handover, agreements or payments. Cancelled sales cannot send. Archive the handwritten copy after handover, once the transcription is saved. The upload locks the typed fields and stays private.

## Integration

- `src/components/admin/ContractSaleInspectionPanel.tsx` and `src/components/admin/ContractSaleChecklistEmail.tsx` implement transcription, options, review and confirmation.
- `src/app/api/admin/contract-sales/route.ts` adds rate-limited, private `checklist-email.preview` and `checklist-email.send` actions to the existing authenticated POST. Both take saleId, updatedAt, includeScope and includeSecurity. Send adds the preview fingerprint, requestId and explicit resend flag.
- `src/lib/contractSales.ts` returns the saved checklist updatedAt and accepts scopeReviewed and clientInstructions in existing JSON. Older saves that omit these fields preserve saved answers.
- `src/lib/contractSaleChecklistPdf.ts`, `src/lib/contractSaleInspectionEmail.ts` and `src/lib/contractSaleChecklistEmail.ts` generate the attachment, branded email and server-side recipient and preview checks. The existing PDF fonts support Western European text. Check unsupported characters in preview. The attachment limit is 2.5 MB.
- `src/lib/contractSaleScopeEmail.ts` and `src/lib/contractSaleCleanerPdfDelivery.ts` share the existing private follow-up ledger, exact attachment archive, audit and provider handling. An unresolved delivery blocks another send until reviewed. Checklist delivery checks the previous successful send again after claiming the pending row.
- No migration, new endpoint, dependency or environment change. No backfill. Preserve all files together when integrating.

## Checks

Tests and fixtures are in `tests/contract-sale-checklist-email.test.mjs`, `tests/contract-sale-scope-email.test.mjs`, `tests/fixtures/checklist-email.mjs`, `tests/fixtures/induction.mjs` and `tests/integration/induction-recipients-browser.mjs`.

Type-check, lint, 42 focused tests, all 1,033 tests with concurrency 2, production build with synthetic configuration and whitespace checks passed. Local Chromium at 1360 and 390 pixels exercised transcription, save, preview, cancellation, simulated cleaner-only delivery, scope and duplicate confirmation. Visually inspected the email previews and rendered PDFs including the three-page continuation case. Live UI and real provider delivery remain untested. No production writes or messages.
