# Cleaner-only site induction invitations

## Staff workflow

In Product Sales, open the sale and select Inspection. Skip the independent availability request in step 1. In step 2, choose **Cleaner only**, check the date and location, select **Preview cleaner confirmation**, verify the recipient, then choose **Schedule & send to cleaner only**. New appointments default to **Client and cleaner**. The latest saved selection is shown on reopening the inspection.

This still schedules the inspection and keeps the staff calendar and private staff email copy. Only the cleaner receives an external email and calendar invitation. The action creates no client message or client SMS request. It cannot recall an earlier invitation, cancel an earlier SMS request or control forwarding outside Secure Cleaning.

## Changes

- `src/components/admin/ContractSaleInspectionPanel.tsx` adds the recipient choice, conditional editor, matching preview, explicit send label, delivery feedback and wrapping for narrow screens.
- `src/lib/contractSales.ts` uses the same authorised sale data for rendering and delivery. The optional `recipientMode` on `inspection-confirmations.preview` and `inspection.schedule` accepts `both` or `cleaner_only`. Omission preserves the existing two-recipient request and fingerprint. The cleaner-only preview returns `client: null` and excludes the client draft and request ID from validation and delivery. Scheduling returns `recipientMode` and `alreadySent` alongside the inspection ID.
- The workspace derives the latest selection from the existing subject snapshots. Cleaner-only requests leave the client wording snapshots empty. Earlier message history stays intact. Prior outcomes at the same instant remain available, including when the database uses a UTC offset instead of a Z suffix. A previous unselected client failure does not cause another client send. Provider keys are specific to sale, start time, role and mailbox. The staff calendar retains internal notes. External calendar descriptions use the recipient's own message.
- `tests/fixtures/induction.mjs`, `tests/inspection-sms.test.mjs` and `tests/integration/induction-recipients-browser.mjs` exercise the service and browser controls with isolated storage, email, SMS and calendar integrations.

## Validation and rollout

Based on verified main and production `2ab2161e128375ea1dd628537cb5f6ff353d4718`. Type checking, lint, 1,022 automated tests, production build and whitespace checks passed. Reviewed the real panel in isolated Chrome at 1360 px and 390 px with fictional data. Confirmed preview invalidation, recipient switching, draft retention, narrow-screen wrapping, selected delivery, shared-address rejection, permissions and retry behaviour. Delivery and permissions checks used simulated services. No live booking, provider delivery or production UI test took place.

Release the panel and service together through SC Deploy. No migration, environment, dependency or new route is required. After deployment, refresh older tabs and check the recipient labels before sending. If rolling back, the old interface only offers both recipients.
