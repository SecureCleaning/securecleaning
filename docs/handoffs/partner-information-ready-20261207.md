# Telemarketing information enquiries

User approved the design and requested implementation and deployment through SC.
Source: c349 System GUI checkout. Baseline: independently verified production bade02bbcd914702397ecd91c3418df4ee5ea864, reconciled without overlapping changes.

## Behaviour

New Send information / brochure form above appointment search. Business name, first name, email and matching permitted locality required; phone, call notes and future follow-up date optional. Explicit client-request checkbox. Message preview is read-only; its footer explains that email preferences are appended on send. Submission saves a contacted CRM enquiry and sends through existing CRM preview/send helpers. No appointment or SMS is created.

Fixed shared published template: Telemarketing - Email Information. Read-only production discovery confirmed template 5151d615-8f9e-4e2e-b01d-aadcb0f086df version3 and Secure-Cleaning-Corporate-Capability-Statement.pdf,818241bytes. Code resolves by exact name and fails closed on missing/ambiguous template, SMS enabled, or attachment count other than one. Template HTML, subject and PDF are read from CRM; no recipient/template/sender supplied by browser is trusted. Sender is the first active permitted regional assignee's CRM staff profile, in booking priority order, without requiring an available calendar window.

Existing CRM contact reconciliation and suppression protections remain. Existing conflicting or active client records can require staff review instead of creating a duplicate or overwriting details. Follow-up stored at9am local on the selected future date, including if delivery needs review. Internal call notes do not enter the email.

## Migration and contracts

Apply 20261207034425_partner_information_enquiries.sql BEFORE application. Adds service-role-only RLS partner_information_requests and reserve_partner_information RPC. No historical updates. Transaction rechecks partner account/session/company/region/sender, creates CRM record and audit, deduplicates request UUID and identical submissions within10minutes, limits hourly intake. New opportunity FK is nullable ON DELETE SET NULL to preserve existing CRM deletion workflow. Atomic queued-to-sending claim prevents concurrent delivery. Uncertain outcomes remain review_required; never automatic retries. Existing CRM communication claim/history/suppression/follow-up logic reused.

New protected POST /api/partner-booking/information, action preview or send. Origin, size, session and rate protections. Preview returns only message/recipient/sender/attachment filenames. Submission receipt returns request reference and delivery status, no CRM identifiers. No environment/dependency changes.

## Validation

Type-check and lint passed. Full suite962tests passed. Focused7tests cover input/consent/region, fixed-template dispatch, read-only escaped preview, replay/claim/provider uncertainty, missing attachments, route protections, SSR form rendering. Isolated PostgreSQL script passed reserve/replay/dedupe/rollback/region/session/ACL; run with PGLITE_MODULE_PATH pointing to test-only PGlite installation. Browser inspected actual server-rendered form with compiled CSS in isolated localhost page (no customer data or functioning send). No live customer saves, sends, SMS or authenticated production form submission. Full build result reported in coordinator handoff.
