# Secure Cleaning quote workbench | Free machine clean

Prepared for release review on 22 December 2026. The owner wants to review the feature before it goes live. No commit, push, deployment, CRM write, campaign launch or message delivery was performed.

## Owner walkthrough

1. Open the regular Melbourne quote from the CRM. In Firm Quote Draft, look below Scope summary and above the consumables option. Check site eligibility and delivery capacity with Commercial Deep Cleans.
2. Tick Include free machine clean. Select a hard-floor machine scrub or carpet extraction and enter the measured area. The limit is 100 m² in total for the single treatment. The optional area name is client-visible. Leave keys, security information and internal notes out.
3. Save the quote, review the customer document, then open the quote email. Preview the email to check the separate $0.00 inclusion under the regular price. The CRM still requires an explicit send. Saving a reviewed document can update an existing client link even if you do not send an email.
4. To change or remove the offer, edit the checkbox and save a revised final. A saved final version with an offer requires a fresh preview in the workbench after edits. If the previous version was sent, follow the usual versioned revision process. The old dashboard shortcut for sending remote estimates redirects staff via an explanation to the workbench when an offer is present.

## Integration

The working folder is /Users/lyle/Documents/Playground/securecleaning-codex-handoff-20260331-144602. Baseline 33ffa8b8ea2b1729d98c90fef76a07cedc2c01f6 matched the ready production deployment and origin/main before editing. The implementation is complete in the working files. Include all new files. The standalone offline demo uses the same changed components and a synthetic quote. It belongs in the private marketing folder only.

The optional firmQuoteDraft.machineClean field contains method (scrub or extraction), sqm (positive, at most two decimal places, up to 100) and optional area (at most 80 characters). Off means omitted. It persists in the existing workflow and versioned document JSON. No migration, dependencies, credentials, environment changes, public enquiry fields, pricing updates or template edits are required. The initial review now returns documentVersion. Both admin and agent email endpoints check the saved version for offers. The editor requires an email preview, and the server validates the final version and offer. Existing access checks and send claims remain in place.

Eligibility uses the original and revised Melbourne city and the regular service schedule. Staff confirm the site is new, the agreed area fits the site and the job can be delivered. There is no automated site-history lookup, CDC booking or separate CDC invoice. The feature appears only on reviewed final documents. Never use the synthetic demo to store client details.

## Validation

All 1,053 repository tests passed in the CRM checkout. Type checking, linting, the production build and git diff --check passed. The isolated build used fixture credentials and NODE_OPTIONS=--max-old-space-size=6144 after the default heap proved insufficient. The 21 source and test files matched the validated copy byte for byte. Automated checks cover both methods, invalid inputs, regular price, removal, quote scope, archived PDF, public output, saved email versions, recipient routing and mocked provider delivery. Safari verified a 65 m² hard-floor inclusion with a $325 recurring visit, matching customer and email previews and reopening. The demo uses in-memory save responses and a plain-text message field in place of the rich editor. No live database or provider test.

## Release checks

After approval, recheck production and origin/main, reconcile any concurrent edits and run the project validation suite. After deployment, use a designated test record to confirm the unchecked default, saved selection, final quote, scope and email preview, including removal and re-preview. Stop before delivery unless separately authorised. An older app version may omit machineClean if it rewrites an offer-bearing quote, so avoid changing those quotes during rollback.

## Files in the application change
- src/app/api/admin/quotes/[ref]/send/route.ts
- src/app/api/admin/quotes/[ref]/workflow/route.ts
- src/app/api/availability-agent/[assigneeId]/quotes/[ref]/send/route.ts
- src/app/api/availability-agent/[assigneeId]/quotes/[ref]/workflow/route.ts
- src/app/quote/[ref]/page.tsx
- src/components/admin/QuoteWorkflowEditor.tsx
- src/components/quote/QuoteResultView.tsx
- src/lib/adminOperations.ts
- src/lib/email.ts
- src/lib/finalQuoteWorkflow.ts
- src/lib/publicQuoteDocument.ts
- src/lib/quoteWorkflow.ts
- src/lib/quoteWorkflowData.ts
- src/lib/scopeOfWorks.ts
- src/lib/securityInput.ts
- tests/inspection-sms.test.mjs
- tests/quote-email-cc.test.mjs
- src/components/admin/MachineCleanFields.tsx
- src/components/quote/MachineCleanSummary.tsx
- src/lib/machineClean.ts
- tests/machine-clean.test.mjs
