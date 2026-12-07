# Brochure enquiries for existing clients

User authorised implementation, migration and SC deployment, followed by one browser test to info@securecleaning.com.au owned by System GUI. Coordinator must not duplicate that send.

Baseline independently verified actual READY/main 370fc17c81e3cb0c316294790e9de62f0b6984dc. Other task checkouts clean apart from preserved unrelated CSVs.

Changed partnerInformation.ts, internal clientCrmEmail.ts context and PartnerInformationForm.tsx wording; two regression test files and isolated SQL script; new migration. A unique case-insensitive exact email reuses its single opportunity only when contact/site region and assigned regional sender match. Multiple contacts/opportunities, missing opportunity, or wrong region/owner require review. Existing client/site/opportunity/assignment/stage/reminder are preserved. Repeat request is appended using existing CRM notes helper with submitted details, internal notes and requested follow-up date; that date does not replace an existing reminder. Request replay creates neither another note nor another send.

Preview/send share submitted merge values, while recipient is checked against the freshly read authorised contact and guarded by SQL. The optional context is internal server-side only, never accepted from route input. Existing suppression, unresolved outcome, idempotency and PDF snapshot/history paths remain in use. No dependency or environment changes; protected endpoint shape unchanged; request JSON response from reserve gains reused_existing. No automatic retry of uncertain messages.

Repository migration 20261207050959_partner_information_existing_clients.sql applied before application as DB history 20261207051505, name partner_information_existing_clients. Do not replay based on timestamp differences. Service-only function permissions and trigger verified; request table remains empty before authorised browser test.

Validation: type-check, lint, all 964 tests, production build, diff check passed. Actual isolated SQL regression covers client reuse, unchanged stage/reminder, append-only note, recipient guard, ambiguity, region/owner restrictions, replay, new enquiry rollback and role ACLs. Mocked actual email transport confirms exact requested recipient, preview/send wording parity and rejection of body-supplied privileged context. No real sends or records written by coordinator.

Migration preservation: full-row count/hashes identical before/after for 201 clients, 201 opportunities, 77 notes, 202 leads, 191 sites, 292 communications and 24 bookings. Live authenticated UI/test send remains assigned to System GUI after exact READY verification; test outcome will be reported there.
