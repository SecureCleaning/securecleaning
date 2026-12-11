# Quote save compatibility release - 11 December 2026

Verified actual READY/main baseline e0cff5739b16a0289f0b0bd236b4a02655a0efc7. Exact frozen three-file patch from Misc Issues: QuoteWorkflowEditor.tsx, securityInput.ts and room-mopping-rates.test.mjs. All other current checkouts had no source changes; unrelated outputs preserved.

Changing mopping rates previously copied the render-only kind: room marker into the draft. The strict validator then rejected Save. The editor now converts the original draft room. Shared admin/agent validation accepts only the known literal room marker for already-open tabs; parseFirmQuoteDraft explicitly projects stored fields and strips it. Unknown fields and invalid marker values remain rejected. Pricing, descriptions, section titles and persisted JSON are preserved by regression coverage.

Full 1,016 tests, type-check, lint, production build using synthetic build credentials and diff check passed. No migration, dependencies, environment or persisted data changes. Request validation has one optional compatibility field; responses unchanged. No real quote saves, customer record writes, emails or SMS, and no interaction with the user's active browser tab. Existing-tab retry is covered synthetically; a real customer save is intentionally left to the user.
