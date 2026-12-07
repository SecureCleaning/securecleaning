# Partner site links and NSW assignment release

Verified production/main baseline: 94ded9df466922e6bc0c0bc3af390ebbcfdf506b.

New NSW CRM intakes default to Renata's active NSW account when no explicit or booking-selected agent takes priority. Existing owners and Cove source rules remain authoritative. Inspection availability coverage is unchanged. Assignment uses the existing text column with `regional_default`; no API shape, dependencies or environment changes.

Repository migration `20261207033537_partner_booking_site_link.sql` applied before app deployment as database history **20261207034306**, name `partner_booking_site_link`. Do not replay because timestamps differ. Its service-role-only SECURITY INVOKER trigger links only an exact active CRM site after a partner booking is confirmed and contact review is clear. Explicit site links and old records are preserved; no backfill.

Read-only full-row before/after digests matched for 24 bookings, 6 partner requests, 201 opportunities, 191 sites and 201 clients. Trigger condition, empty search path and restricted function ACL verified after migration. Renata's Team Access account and Sydney availability profile verified active. The earlier separately authorized Salsa Suave correction was not repeated.

No customer test bookings, rescheduling or messages. Isolated PostgreSQL checks cover direct booking, proposal confirmation/replay, collision rollback, held contacts, inactive/wrong sites, explicit links and ACL. Full application validation is recorded in the coordinator release report. New System GUI brochure/enquiry work is not part of this release and its active checkout must remain untouched.
