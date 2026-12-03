# Outreach SMS release evidence - 3 December 2026

Baseline: independently verified main and actual production READY d6da5e2e01f2dee6986f0642381bfac2833d241d.

Integrated the eight-file purchased-lead outreach SMS feature and four-file confirmed appointment email/calendar wording patch. No dependencies or environment changes. Protected email API adds optional per-send permission and SMS preview/status metadata; existing send authorization remains.

Repository migration `20261203042126_purchased_lead_outreach_sms.sql` applied through Supabase as database history **20261203045054**, name `purchased_lead_outreach_sms`, before application deployment. Do not replay based on timestamp differences.

Read-only before/after full-row digest checks confirmed all 292 communications, 24 SMS jobs, SMS preferences and settings unchanged (excluding new nullable columns). All 13 template content digests unchanged; only intended published shared template 0cf76a77-d432-41ec-85ff-79a18a5181d5 gained the SMS marker. Zero historical SMS snapshots or outreach jobs created. All four affected functions remain SECURITY INVOKER with execution restricted to postgres/service_role. Existing RLS retained. SMS scheduler active; recent runs succeeded. No customer writes or additional test sends performed by this release.

Coordinator validation: type-check, lint, all 954 tests, isolated actual SQL queue/dispatch/consent/idempotency/ACL tests, production build and diff check passed. No real message transport was exercised. Live authenticated composer verification remains separate from these automated checks.
