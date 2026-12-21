# Optional sender copies for bulk cleaner email

Prepared against verified production and main commit `d325029f14eadcfc11f20f5660635d50ee2a5757`. The cleaner email change is ready for release review. No migration, configuration, dependency or worker infrastructure changes are required. Publishing the code does not send or schedule messages.

- `src/components/admin/CleanerEmailComposer.tsx` offers **CC the sender on each email** when at least two addresses are entered in Multiple cleaners. The option starts checked. A change invalidates the preview and confirmation.
- `src/components/admin/CleanerEmailDetails.tsx` shows Reply-To and CC separately.
- `src/lib/cleanerEmailPolicy.ts` validates the optional boolean `ccSender`. Single sends always copy the sender. An omitted option preserves previous preview and replay hashes. Explicit false for multiple recipients disables copies and the preview returns a null CC.
- `src/lib/cleanerEmailDelivery.ts` saves the effective CC setting in the existing delivery object and omits the CC field from provider requests when disabled. Replies still go to the selected sender. Resume uses the saved setting.
- `tests/cleaner-email-delivery.test.mjs` covers single and bulk defaults, validation, stale previews, replay, resumed sends and provider payloads.
- Type check, lint, 1,040 tests, the production build with `NODE_OPTIONS=--max-old-space-size=6144` and whitespace checks passed. The initial local build exceeded the default Node heap.
- A Chrome check used the local composer, simulated API requests and a substitute rich text editor. Two read-only previews from the updated local application verified the no-copy option with real lists. A separate internal test used the existing CRM renderer and mail service. No group send was performed.
- After release, preview a multi-recipient email with CC disabled. Verify the reply address and CC status. Change the checkbox and confirm the prior preview and authorisation are cleared. Stop before sending. Existing welcome and job broadcast flows are outside this change.
