-- Use the exact site already resolved by CRM sync. Direct bookings reach this
-- trigger when their request gets a booking ID, after CRM sync has run.
-- Proposals reach it when the reviewer confirms, in the same transaction as
-- the calendar update, so a calendar conflict also rolls back the site link.
CREATE OR REPLACE FUNCTION public.link_confirmed_partner_booking_site()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.bookings AS booking
  SET site_id = site.id
  FROM public.crm_opportunities AS opportunity
  JOIN public.clients AS contact ON contact.organisation_id = opportunity.organisation_id
  JOIN public.sites AS site ON site.id = opportunity.site_id
    AND site.organisation_id = opportunity.organisation_id
  WHERE booking.id = NEW.booking_id
    AND booking.partner_request_id = NEW.id
    AND booking.opportunity_id = opportunity.id
    AND booking.client_id = contact.id
    AND booking.site_id IS NULL
    AND booking.status NOT IN ('completed', 'cancelled')
    AND booking.inspection_status IS DISTINCT FROM 'cancelled'
    AND site.is_active
    AND site.city::text = booking.inputs->>'city'
    AND public.crm_site_identity_key(site.address, site.suburb, site.postcode, site.city)
      = public.crm_site_identity_key(
        booking.inputs->>'address', booking.inputs->>'suburb', booking.inputs->>'postcode', site.city
      );
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.link_confirmed_partner_booking_site() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.link_confirmed_partner_booking_site() TO service_role;

CREATE OR REPLACE TRIGGER partner_confirmed_booking_site
AFTER UPDATE OF booking_id, decision_status ON public.partner_booking_requests
FOR EACH ROW WHEN (
  NEW.booking_id IS NOT NULL
  AND NEW.decision_status = 'confirmed'
  AND NOT NEW.contact_review_required
  AND (
    (NEW.request_kind = 'booking' AND OLD.booking_id IS NULL AND OLD.decision_status = 'confirmed')
    OR (NEW.request_kind = 'request' AND OLD.booking_id = NEW.booking_id AND OLD.decision_status = 'pending')
  )
)
EXECUTE FUNCTION public.link_confirmed_partner_booking_site();
