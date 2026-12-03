-- Future, reviewed outreach only. Never backfill past communications or change preferences.
BEGIN;
ALTER TABLE public.crm_email_templates ADD COLUMN sms_notification text
  CHECK (sms_notification IS NULL OR sms_notification = 'purchased_lead_first_outreach');
UPDATE public.crm_email_templates SET sms_notification='purchased_lead_first_outreach'
WHERE name='Purchased lead - first outreach' AND visibility='shared' AND status='published';
ALTER TABLE public.crm_communications ADD COLUMN outreach_sms_snapshot jsonb;
ALTER TABLE public.sms_jobs ADD COLUMN crm_communication_id uuid;
CREATE UNIQUE INDEX sms_crm_communication_once ON public.sms_jobs(crm_communication_id) WHERE crm_communication_id IS NOT NULL;
CREATE INDEX sms_crm_opportunity ON public.sms_jobs(entity_ref, mobile) WHERE purpose='purchased_lead_first_outreach';

-- Shared enqueue/dispatch guard. Use saved CRM identity, never a browser-supplied phone.
CREATE FUNCTION public.sms_crm_block_reason(p_communication uuid)
RETURNS text LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE c public.crm_communications%ROWTYPE; o public.crm_opportunities%ROWTYPE;
 cl public.clients%ROWTYPE; lead public.leads%ROWTYPE; snap jsonb; city text;
BEGIN
 SELECT * INTO c FROM public.crm_communications WHERE id=p_communication;
 IF NOT FOUND OR c.status<>'sent' OR nullif(trim(c.provider_message_id),'') IS NULL THEN RETURN 'email_not_confirmed'; END IF;
 snap:=c.outreach_sms_snapshot;
 IF snap IS NULL OR snap->>'kind' IS DISTINCT FROM 'purchased_lead_first_outreach' THEN RETURN 'sms_not_requested'; END IF;
 IF c.follow_up_to_id IS NOT NULL OR c.follow_up_quote_send_id IS NOT NULL THEN RETURN 'not_initial_outreach'; END IF;
 SELECT * INTO o FROM public.crm_opportunities WHERE id=c.opportunity_id;
 IF NOT FOUND OR o.stage IN ('won','lost','cancelled') OR o.primary_contact_id IS DISTINCT FROM c.contact_id THEN RETURN 'opportunity_changed'; END IF;
 SELECT * INTO cl FROM public.clients WHERE id=c.contact_id;
 IF NOT FOUND OR public.sms_mobile(cl.phone) IS DISTINCT FROM snap->>'mobile'
 OR lower(trim(cl.email)) IS DISTINCT FROM lower(trim(c.to_email)) THEN RETURN 'contact_changed'; END IF;
 SELECT l.* INTO lead FROM public.leads l JOIN public.crm_opportunity_intakes i ON i.lead_id=l.id
 WHERE i.opportunity_id=o.id ORDER BY i.linked_at ASC LIMIT 1;
 IF NOT FOUND OR lead.contact_basis IS DISTINCT FROM 'purchased_lead' THEN RETURN 'not_purchased_lead'; END IF;
 IF lower(trim(lead.email)) IS DISTINCT FROM lower(trim(c.to_email)) THEN RETURN 'contact_changed'; END IF;
 IF o.site_id IS NOT NULL THEN SELECT s.city INTO city FROM public.sites s WHERE s.id=o.site_id; END IF;
 city:=coalesce(city,lead.city);
 IF city IS NULL OR city NOT IN ('sydney','melbourne','brisbane') THEN RETURN 'unknown_timezone'; END IF;
 IF (CASE city WHEN 'sydney' THEN 'Australia/Sydney' WHEN 'melbourne' THEN 'Australia/Melbourne' WHEN 'brisbane' THEN 'Australia/Brisbane' END)
 IS DISTINCT FROM snap->>'zone' THEN RETURN 'unknown_timezone'; END IF;
 IF coalesce(snap->>'mobile','') !~ '^614[0-9]{8}$' THEN RETURN 'invalid_mobile'; END IF;
 IF EXISTS(SELECT 1 FROM public.crm_email_suppressions WHERE email_normalized=lower(trim(c.to_email))) THEN RETURN 'contact_suppressed'; END IF;
 IF EXISTS(SELECT 1 FROM public.sms_preferences WHERE mobile=snap->>'mobile' AND (opted_out OR NOT consent)) THEN RETURN 'sms_opted_out'; END IF;
 IF snap->>'permissionConfirmed' IS DISTINCT FROM 'true' AND NOT EXISTS(
 SELECT 1 FROM public.sms_preferences WHERE mobile=snap->>'mobile' AND consent AND NOT opted_out) THEN RETURN 'sms_consent_missing'; END IF;
 RETURN NULL;
END $$;

CREATE FUNCTION public.sms_queue_crm_outreach() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
DECLARE s public.sms_settings%ROWTYPE; snap jsonb; why text; j uuid;
BEGIN
 IF NEW.status<>'sent' OR nullif(trim(NEW.provider_message_id),'') IS NULL OR NEW.outreach_sms_snapshot IS NULL THEN RETURN NEW; END IF;
 IF OLD.status='sent' THEN RETURN NEW; END IF;
 snap:=NEW.outreach_sms_snapshot;
 IF snap->>'kind' IS DISTINCT FROM 'purchased_lead_first_outreach' THEN RETURN NEW; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('crm-outreach-sms:'||NEW.opportunity_id::text,0));
 SELECT * INTO s FROM public.sms_settings WHERE id;
 why:=public.sms_crm_block_reason(NEW.id);
 IF NOT EXISTS(SELECT 1 FROM public.crm_email_templates WHERE id=NEW.template_id AND sms_notification='purchased_lead_first_outreach' AND status='published') THEN why:='template_disabled'; END IF;
 IF snap->>'liveEnabled' IS DISTINCT FROM 'true' OR NOT coalesce(s.auto_enabled,false) THEN why:='automation_disabled'; END IF;
 IF snap->>'message' IS DISTINCT FROM 'Secure Cleaning: We''ve emailed you about your cleaning enquiry. Please check your inbox and junk folder. We''ll be in touch shortly. Reply STOP to opt out.' THEN why:='sms_content_changed'; END IF;
 IF EXISTS(SELECT 1 FROM public.sms_jobs WHERE purpose='purchased_lead_first_outreach' AND entity_ref=NEW.opportunity_id::text
 AND mobile=snap->>'mobile' AND status NOT IN ('skipped','cancelled','failed')) THEN why:='outreach_already_notified'; END IF;
 INSERT INTO public.sms_jobs(purpose,entity_type,entity_ref,crm_communication_id,automatic,mobile,template,time_zone,due_at,status,reason,actor_id)
 VALUES('purchased_lead_first_outreach','crm_opportunity',NEW.opportunity_id::text,NEW.id,true,coalesce(snap->>'mobile',''),coalesce(snap->>'message',''),
 CASE WHEN snap->>'zone' IN ('Australia/Sydney','Australia/Melbourne','Australia/Brisbane') THEN snap->>'zone' ELSE 'Australia/Sydney' END,
 public.sms_next_time(now()+make_interval(mins=>coalesce(s.delay_minutes,5)),
 CASE WHEN snap->>'zone' IN ('Australia/Sydney','Australia/Melbourne','Australia/Brisbane') THEN snap->>'zone' ELSE 'Australia/Sydney' END),
 CASE WHEN why IS NULL THEN 'queued' ELSE 'skipped' END,why,coalesce(snap->>'actorId','crm_email'))
 ON CONFLICT (crm_communication_id) WHERE crm_communication_id IS NOT NULL DO NOTHING RETURNING id INTO j;
 IF j IS NOT NULL THEN
 INSERT INTO public.admin_audit_log(entity_type,entity_ref,action,details)
 VALUES('crm_opportunity',NEW.opportunity_id::text,'sms.outreach.recorded',jsonb_build_object('smsJobId',j,'communicationId',NEW.id,'reason',why));
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER sms_queue_crm_outreach AFTER UPDATE OF status ON public.crm_communications
FOR EACH ROW EXECUTE FUNCTION public.sms_queue_crm_outreach();

-- A reviewed snapshot cannot be changed after email transmission starts.
CREATE FUNCTION public.sms_crm_snapshot_immutable() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 IF NEW.outreach_sms_snapshot IS DISTINCT FROM OLD.outreach_sms_snapshot AND
 (OLD.outreach_sms_snapshot IS NOT NULL OR OLD.status<>'sending') THEN RAISE EXCEPTION 'SMS snapshot is immutable'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER sms_crm_snapshot_immutable BEFORE UPDATE OF outreach_sms_snapshot ON public.crm_communications
FOR EACH ROW EXECUTE FUNCTION public.sms_crm_snapshot_immutable();

CREATE OR REPLACE FUNCTION public.sms_dispatch(p_id uuid, p_token uuid, p_message text, p_payload jsonb, p_scope text)
RETURNS SETOF public.sms_jobs LANGUAGE plpgsql SECURITY INVOKER SET search_path = pg_catalog AS $$
DECLARE
  j public.sms_jobs%ROWTYPE;
  q public.quotes%ROWTYPE;
  pref public.sms_preferences%ROWTYPE;
  s public.sms_settings%ROWTYPE;
  why text;
  inspection_reason text;
  cooldown_until timestamptz;
BEGIN
  SELECT * INTO j FROM public.sms_jobs
  WHERE id = p_id AND lease_token = p_token AND status = 'leased' AND lease_until > now() FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('sms:' || j.mobile, 0));
  SELECT * INTO s FROM public.sms_settings WHERE id;
  SELECT * INTO pref FROM public.sms_preferences WHERE mobile = j.mobile FOR UPDATE;
  IF j.cancel_requested THEN why := 'cancelled';
  ELSIF j.automatic AND NOT s.auto_enabled THEN why := 'automation_disabled';
  ELSIF j.mobile !~ '^614[0-9]{8}$' THEN why := 'invalid_mobile';
  ELSIF pref.opted_out THEN why := 'sms_opted_out';
  ELSIF EXISTS (SELECT 1 FROM public.sms_quote_requests qr WHERE qr.quote_ref=j.quote_ref AND qr.mobile=j.mobile AND NOT qr.allowed) THEN why := 'quote_email_only';
  ELSIF j.purpose <> 'test' AND NOT coalesce(pref.consent, false) AND NOT (
    j.automatic AND (
      (j.purpose IN ('quote_followup', 'remote_quote_followup') AND EXISTS (
        SELECT 1 FROM public.sms_quote_requests qr WHERE qr.quote_ref=j.quote_ref AND qr.mobile=j.mobile AND qr.allowed
      )) OR (j.purpose='purchased_lead_first_outreach' AND j.entity_type='crm_opportunity' AND public.sms_crm_block_reason(j.crm_communication_id) IS NULL) OR (j.purpose IN ('inspection_request','inspection_confirmation','sale_inspection') AND EXISTS (
        SELECT 1 FROM public.sms_inspection_emails e WHERE e.id=j.inspection_email_id AND e.mobile=j.mobile
          AND e.entity_type=j.entity_type AND e.entity_ref=j.entity_ref
      ))
    )
  ) THEN why := 'sms_consent_missing';
  ELSIF public.sms_next_time(now(), j.time_zone) > now() THEN
    UPDATE public.sms_jobs SET status = 'queued', due_at = public.sms_next_time(now(), j.time_zone),
      lease_token = NULL, lease_until = NULL WHERE id = j.id;
    RETURN;
  ELSIF j.created_at < now() - interval '7 days' OR j.expires_at < now() THEN why := 'reminder_stale';
  END IF;
  IF j.entity_type='crm_opportunity' OR j.purpose='purchased_lead_first_outreach' THEN
    inspection_reason:=public.sms_crm_block_reason(j.crm_communication_id);
    IF inspection_reason IS NOT NULL THEN why:=coalesce(why,inspection_reason); END IF;
    IF NOT EXISTS(SELECT 1 FROM public.crm_communications c WHERE c.id=j.crm_communication_id
      AND c.opportunity_id::text=j.entity_ref AND c.outreach_sms_snapshot->>'mobile'=j.mobile
      AND c.outreach_sms_snapshot->>'message'=p_message AND c.outreach_sms_snapshot->>'zone'=j.time_zone
      AND j.purpose='purchased_lead_first_outreach' AND j.entity_type='crm_opportunity') THEN why:='sms_snapshot_changed'; END IF;
  END IF;
  IF j.entity_type IN ('booking','sale_inspection') THEN
    inspection_reason:=public.sms_inspection_block_reason(j.inspection_email_id);
    IF inspection_reason IS NOT NULL THEN why:=coalesce(why,inspection_reason); END IF;
  END IF;
  IF j.entity_type = 'quote' THEN
    SELECT * INTO q FROM public.quotes WHERE quote_ref = j.quote_ref FOR UPDATE;
    IF NOT FOUND OR q.valid_until < now() OR
       (j.purpose <> 'remote_quote_followup' AND q.final_quote_document_version IS DISTINCT FROM j.document_version) OR
       (j.purpose = 'remote_quote_followup' AND q.final_quote_document_version IS NOT NULL) OR
       q.status::text IN ('accepted', 'withdrawn', 'deleted', 'superseded', 'expired', 'declined', 'cancelled') OR
       q.firm_quote_workflow->>'status' IN ('accepted', 'withdrawn', 'deleted', 'superseded', 'expired', 'declined', 'cancelled') THEN
      why := 'quote_changed_or_removed';
    ELSIF j.purpose = 'remote_quote_followup' THEN
      IF public.sms_mobile(q.inputs->>'phone') IS DISTINCT FROM j.mobile THEN why := 'mobile_changed';
      ELSIF NOT EXISTS (SELECT 1 FROM public.sms_remote_quote_emails e WHERE e.quote_ref=j.quote_ref
        AND e.mobile=j.mobile AND lower(trim(e.recipient))=lower(trim(q.inputs->>'email'))
        AND nullif(trim(e.provider_message_id), '') IS NOT NULL) THEN why := 'email_not_confirmed'; END IF;
    ELSIF public.sms_mobile(q.final_quote_document->'inputs'->>'phone') IS DISTINCT FROM j.mobile THEN why := 'mobile_changed';
    ELSIF NOT EXISTS (
      SELECT 1 FROM public.quote_send_attempts a
      WHERE a.quote_ref = j.quote_ref AND a.document_version = j.document_version
        AND nullif(trim(a.provider_message_id), '') IS NOT NULL
        AND a.status IN ('provider_accepted', 'finalized')
    ) THEN why := 'email_not_confirmed'; END IF;
  END IF;
  IF j.first_attempt_at IS NOT NULL AND
     (j.first_attempt_at < now() - interval '23 hours' OR j.provider_scope IS DISTINCT FROM p_scope) THEN
    why := 'unknown_requires_reconciliation';
  END IF;
  IF j.first_attempt_at IS NULL THEN
    IF EXISTS (SELECT 1 FROM public.sms_jobs other WHERE other.id<>j.id AND other.mobile=j.mobile
      AND other.status IN ('submitting','unknown','review')) THEN why := 'recipient_cooldown';
    ELSE
      -- Space appointment notices and the two quote stages by a minute.
      -- Keep the existing daily limit between unrelated quote-only notices.
      SELECT max(other.first_attempt_at + CASE
        WHEN NOT j.automatic OR j.inspection_email_id IS NOT NULL OR other.inspection_email_id IS NOT NULL OR (other.quote_ref=j.quote_ref AND
          ((other.purpose='remote_quote_followup' AND j.purpose='quote_followup') OR
           (other.purpose='quote_followup' AND j.purpose='remote_quote_followup')))
        THEN interval '1 minute' ELSE interval '24 hours' END)
      INTO cooldown_until FROM public.sms_jobs other
      WHERE other.id<>j.id AND other.mobile=j.mobile AND other.status IN ('submitted','delivered');
      IF why IS NULL AND cooldown_until > now() THEN
        UPDATE public.sms_jobs SET status='queued', due_at=public.sms_next_time(cooldown_until,j.time_zone),
          lease_token=NULL,lease_until=NULL,updated_at=now() WHERE id=j.id;
        RETURN;
      END IF;
    END IF;
  END IF;
  IF why IS NOT NULL THEN
    UPDATE public.sms_jobs SET status = CASE WHEN first_attempt_at IS NULL THEN 'skipped' ELSE 'review' END,
      reason = why, lease_token = NULL, lease_until = NULL, updated_at = now() WHERE id = j.id;
    RETURN;
  END IF;
  IF j.request_payload IS NOT NULL AND j.request_payload IS DISTINCT FROM p_payload THEN
    RAISE EXCEPTION 'SMS payload changed';
  END IF;
  RETURN QUERY UPDATE public.sms_jobs SET status = 'submitting',
    first_attempt_at = coalesce(first_attempt_at, now()), attempt_count = attempt_count + 1,
    message = p_message, request_payload = p_payload, provider_scope = p_scope, updated_at = now()
    WHERE id = j.id RETURNING *;
END;
$$;
REVOKE ALL ON FUNCTION public.sms_crm_block_reason(uuid), public.sms_queue_crm_outreach(), public.sms_crm_snapshot_immutable() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.sms_crm_block_reason(uuid), public.sms_queue_crm_outreach(), public.sms_crm_snapshot_immutable() TO service_role;
COMMIT;
