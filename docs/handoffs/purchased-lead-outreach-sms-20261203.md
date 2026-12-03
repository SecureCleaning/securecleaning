# Purchased lead first-outreach SMS

Implementation baseline: independently verified production READY `d6da5e2e01f2dee6986f0642381bfac2833d241d`, deployment `dpl_BHgm3UjGZiTtzsoPQYhoCaiXwwis`. This is a ready feature handoff, not a deployment request.

## Behaviour

The shared published `Purchased lead - first outreach` template receives a stable `sms_notification` marker. Renaming or editing its email does not lose the marker; other templates remain unchanged. A protected preview includes the exact saved contact mobile, SMS text and eligibility. It uses the same shared CRM workspace for owners/admins and agents, retaining existing opportunity/sender authorization.

SMS text:

> Secure Cleaning: We've emailed you about your cleaning enquiry. Please check your inbox and junk folder. We'll be in touch shortly. Reply STOP to opt out.

The composer offers a per-send SMS-permission attestation; existing explicit SMS consent also qualifies. Purchased-lead contact basis alone never grants SMS permission. An explicit SMS opt-out or email-only preference takes precedence. The attestation applies only to this notice and never alters global preferences. The server freezes it with actor ID and message in the communication snapshot, which cannot subsequently be changed. Changing SMS eligibility, mobile, permission or text invalidates the email preview fingerprint.

An AFTER UPDATE trigger queues only after the communication is finalized as sent with a nonempty provider message ID. Unknown/rejected sends, preparation and preview never queue SMS. Later reconciliation to sent can queue once. A transactional opportunity lock and prior-job check suppress another active/sent notice for the same opportunity/mobile. One unique job per communication makes repeat finalization safe. Skipped, cancelled and failed jobs do not prevent a new reviewed send.

Existing SMS worker, sending hours, delay, production gate, STOP handling, cooldown, credit checks, provider reconciliation and delivery receipts remain in use. Enqueue and dispatch recheck contact identity, purchased-lead basis, opportunity state, suppression and permission. Follow-up email links never qualify. The CRM activity list displays the linked SMS status and message; the existing SMS admin history/owner alerts continue to handle replies. No new agent reply-inbox capability is introduced.

## Files

- `src/lib/crmOutreachSms.ts`: read-only eligibility and preview preparation.
- `src/lib/clientCrmEmail.ts`: server-selected template policy, fingerprint and immutable snapshot.
- `src/lib/clientCrmData.ts`: template marker and permission-filtered opportunity SMS history.
- `src/components/admin/ClientCrmWorkspace.tsx`: permission attestation, preview warnings and activity status.
- `supabase/migrations/20261203042126_purchased_lead_outreach_sms.sql`: additive metadata, trigger, guards and narrowly extended dispatch function.
- `tests/crm-outreach-sms.test.mjs`: mocked real preview/send flows for owner and agent.
- `scripts/test-outreach-sms-database.mjs`: isolated actual PostgreSQL checks.
- This handoff.

## Release prerequisites

Apply the reviewed migration BEFORE application deployment. It adds nullable columns to templates, communications and SMS jobs, plus indexes and service-only functions/triggers. It marks only the named shared published template. It does not update historical communication snapshots, create jobs for old emails, change SMS preferences/settings, or send messages. Coordinator should verify that exactly the intended template is marked and business records/preferences are preserved.

No dependency or environment changes. Existing `SMS_LIVE_SEND_ENABLED`, production environment, `sms_settings.auto_enabled`, credentials and healthy scheduler are required; the implementation does not enable them. API additions: optional `smsPermissionConfirmed` on protected email preview/send input; additive `sms` preview result, `smsNotification` template result and communication `sms` summary. No new public endpoint.

Queue creation is part of existing communication finalization. A database failure follows the existing accepted-email/finalization-failed reconciliation path, never a blind email resend. Deploying without the migration would fail the new column reads; migration-first is required. Application rollback leaves additive schema safe and no old email is enrolled.

## Validation

- Full application tests: 952 passed.
- Type-check and lint passed.
- Isolated PGlite SQL: queue/dispatch, permission, late opt-out, changed phone/email, closed opportunity, follow-up exclusion, suppression, disabled automation, duplicate finalization/repeated initial outreach, reconciliation, immutable snapshot, sending hours, and denied public function access passed.
- Test runtime is pinned PGlite 0.3.14 under `/private/tmp/sc-outreach-sms-tests`, not an application dependency.
- Reproduce: `PGLITE_MODULE=/private/tmp/sc-outreach-sms-tests/node_modules/@electric-sql/pglite/dist/index.js node scripts/test-outreach-sms-database.mjs`.
- Production build and final diff check passed.
- Production schema/template metadata inspected read-only. No production migration or record writes, real email/SMS, or live UI testing performed. Owner/agent previews tested through the real server functions using mocked transports only.
