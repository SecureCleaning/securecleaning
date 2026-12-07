-- Additive follow-up: preserve existing client/opportunity fields and history.
BEGIN;
ALTER TABLE public.partner_information_requests ADD COLUMN reused_existing boolean NOT NULL DEFAULT false;
CREATE OR REPLACE FUNCTION public.reserve_partner_information(p_user_id uuid,p_session_version uuid,p_request_id uuid,p_input_hash text,p_inputs jsonb,p_sender_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE u partner_booking_users%ROWTYPE; c partner_booking_companies%ROWTYPE; s admin_staff_accounts%ROWTYPE;
 r partner_information_requests%ROWTYPE; opportunity uuid;
 matched_contact clients%ROWTYPE; matched_opportunity crm_opportunities%ROWTYPE;
 matches integer; existing boolean := false; record_city text;
BEGIN
 PERFORM pg_advisory_xact_lock(hashtextextended('partner-information:'||p_user_id::text,0));
 SELECT * INTO u FROM partner_booking_users WHERE id=p_user_id FOR SHARE;
 SELECT * INTO c FROM partner_booking_companies WHERE id=u.company_id FOR SHARE;
 SELECT * INTO s FROM admin_staff_accounts WHERE id=p_sender_id FOR SHARE;
 IF u.id IS NULL OR NOT u.active OR u.session_version IS DISTINCT FROM p_session_version OR NOT c.active
 OR (c.expires_at IS NOT NULL AND c.expires_at<=now()) OR NOT coalesce(p_inputs->>'city'=ANY(c.cities),false)
 OR s.id IS NULL OR NOT s.active OR s.role::text NOT IN ('owner','manager','agent')
 OR NOT coalesce(s.availability_assignee_id=ANY(c.assignee_ids),false)
 OR NOT EXISTS(SELECT 1 FROM availability_private_config ac,
 jsonb_array_elements(ac.content::jsonb->'assignees') a WHERE ac.key='availability.config'
 AND a->>'id'=s.availability_assignee_id AND a->>'city'=p_inputs->>'city' AND (a->>'active')::boolean) THEN
 RAISE EXCEPTION 'Partner access changed' USING ERRCODE='42501'; END IF;
 SELECT * INTO r FROM partner_information_requests WHERE id=p_request_id;
 IF FOUND THEN
 IF r.user_id<>u.id OR r.input_hash IS DISTINCT FROM p_input_hash THEN RAISE EXCEPTION 'Submission changed' USING ERRCODE='23514'; END IF;
 RETURN to_jsonb(r); END IF;
 IF p_inputs->'emailConsent' IS DISTINCT FROM 'true'::jsonb OR p_request_id IS NULL OR p_input_hash IS NULL
 OR p_input_hash !~ '^[a-f0-9]{64}$' OR coalesce(length(btrim(p_inputs->>'businessName')),0) NOT BETWEEN 1 AND 120
 OR coalesce(length(btrim(p_inputs->>'firstName')),0) NOT BETWEEN 1 AND 100
 OR coalesce(p_inputs->>'email','') !~ '^[^[:space:]@<>,;]+@[^[:space:]@<>,;]+\.[^[:space:]@<>,;]+$'
 OR coalesce(p_inputs->>'postcode','') !~ '^[0-9]{4}$' THEN
 RAISE EXCEPTION 'Invalid enquiry' USING ERRCODE='23514'; END IF;
 SELECT * INTO r FROM partner_information_requests WHERE user_id=u.id AND input_hash=p_input_hash AND created_at>now()-interval '10 minutes' ORDER BY created_at DESC LIMIT 1;
 IF FOUND THEN RETURN to_jsonb(r); END IF;
 IF (SELECT count(*) FROM partner_information_requests WHERE user_id=u.id AND created_at>now()-interval '1 hour')>=30 THEN
 RAISE EXCEPTION 'Hourly enquiry limit' USING ERRCODE='54000'; END IF;
 -- Serialize with the existing CRM creator; never resolve by fuzzy names or phone.
 PERFORM pg_advisory_xact_lock(hashtextextended('crm-contact-email:'||lower(btrim(p_inputs->>'email')),0));
 SELECT count(*) INTO matches FROM clients WHERE lower(btrim(email))=lower(btrim(p_inputs->>'email'));
 IF matches>1 THEN RAISE EXCEPTION 'Ambiguous existing contact' USING ERRCODE='23514'; END IF;
 IF matches=1 THEN
   SELECT * INTO matched_contact FROM clients WHERE lower(btrim(email))=lower(btrim(p_inputs->>'email')) FOR UPDATE;
   SELECT count(*) INTO matches FROM crm_opportunities WHERE primary_contact_id=matched_contact.id;
   IF matches<>1 THEN RAISE EXCEPTION 'Existing contact requires opportunity review' USING ERRCODE='23514'; END IF;
   SELECT * INTO matched_opportunity FROM crm_opportunities WHERE primary_contact_id=matched_contact.id FOR UPDATE;
   SELECT coalesce((SELECT city::text FROM sites WHERE id=matched_opportunity.site_id),
     (SELECT l.city::text FROM crm_opportunity_intakes i JOIN leads l ON l.id=i.lead_id
       WHERE i.opportunity_id=matched_opportunity.id ORDER BY i.linked_at,i.lead_id LIMIT 1), matched_contact.city::text) INTO record_city;
   IF record_city IS DISTINCT FROM p_inputs->>'city'
     OR matched_contact.city::text IS DISTINCT FROM p_inputs->>'city'
     OR matched_opportunity.organisation_id IS DISTINCT FROM matched_contact.organisation_id
     OR matched_opportunity.assigned_staff_id IS DISTINCT FROM s.id THEN
     RAISE EXCEPTION 'Existing contact access requires review' USING ERRCODE='42501';
   END IF;
   opportunity := matched_opportunity.id;
   existing := true;
 ELSE
 opportunity := create_client_crm_opportunity(p_inputs->>'businessName',p_inputs->>'firstName',p_inputs->>'email',p_inputs->>'phone',
 '',p_inputs->>'suburb',p_inputs->>'postcode',(p_inputs->>'city')::city_type,'telemarketing_partner',c.name,p_request_id::text,
 'you requested information during a call with '||c.name,'enquiry',s.id,'manual_override',
 concat('Brochure requested via ',c.name,' / ',u.display_name,'. ',p_inputs->>'notes'),s.id,s.role::text);
 UPDATE crm_opportunities SET stage='contacted', next_follow_up_at=CASE WHEN nullif(p_inputs->>'followUpDate','') IS NULL THEN NULL ELSE
 ((p_inputs->>'followUpDate')::date + time '09:00') AT TIME ZONE CASE p_inputs->>'city' WHEN 'brisbane' THEN 'Australia/Brisbane' WHEN 'sydney' THEN 'Australia/Sydney' ELSE 'Australia/Melbourne' END END WHERE id=opportunity;
 END IF;
 INSERT INTO partner_information_requests(id,user_id,company_id,input_hash,inputs,opportunity_id,sender_id,reused_existing)
 VALUES(p_request_id,u.id,c.id,p_input_hash,p_inputs,opportunity,s.id,existing) RETURNING * INTO r;
 INSERT INTO admin_audit_log(entity_type,entity_ref,action,details) VALUES('crm_opportunity',opportunity::text,'partner.information.requested',
 jsonb_build_object('partnerUserId',u.id,'partnerCompanyId',c.id,'requestId',r.id,'senderStaffId',s.id,'emailConsent',true,'reusedExisting',existing,'enquiry',p_inputs));
 IF existing THEN
   PERFORM add_client_crm_note(opportunity, concat_ws(E'\n',
     'Information / brochure requested via '||c.name||' / '||u.display_name||'.',
     'Submitted contact: '||(p_inputs->>'firstName')||' / '||(p_inputs->>'businessName')||' / '||(p_inputs->>'email'),
     'Phone: '||coalesce(nullif(p_inputs->>'phone',''),'not supplied'),
     'Location: '||(p_inputs->>'suburb')||' '||(p_inputs->>'postcode'),
     'Requested follow-up: '||coalesce(nullif(p_inputs->>'followUpDate',''),'none')||'. Existing reminder unchanged.',
     nullif(p_inputs->>'notes','')),p_request_id,s.id,s.role::text);
 END IF;
 RETURN to_jsonb(r);
END $$;
REVOKE ALL ON FUNCTION public.reserve_partner_information(uuid,uuid,uuid,text,jsonb,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_partner_information(uuid,uuid,uuid,text,jsonb,uuid) TO service_role;

CREATE OR REPLACE FUNCTION public.crm_lead_stage_event() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE link record; target text; quote_row record;
BEGIN
 IF TG_TABLE_NAME='crm_communications' THEN
   IF EXISTS(SELECT 1 FROM partner_information_requests r WHERE r.id=NEW.idempotency_key
     AND r.opportunity_id=NEW.opportunity_id AND r.reused_existing) THEN RETURN NEW; END IF;
   IF NEW.status='sent' AND NEW.sent_at IS NOT NULL THEN
     PERFORM advance_crm_lead_stage(NEW.opportunity_id,'contacted','outreach_sent');
   END IF;
 ELSIF TG_TABLE_NAME='bookings' THEN
   IF NEW.inspection_status='scheduled' AND NEW.inspection_scheduled_for IS NOT NULL
      AND NEW.status NOT IN ('cancelled') THEN
     PERFORM advance_crm_lead_stage(NEW.opportunity_id,'inspection','inspection_booked');
   END IF;
 ELSIF TG_TABLE_NAME='crm_opportunity_quotes' THEN
   SELECT * INTO quote_row FROM quotes WHERE id=NEW.quote_id;
   target := CASE WHEN quote_row.final_quote_sent_at IS NOT NULL THEN 'proposal_sent'
     WHEN NEW.link_source='crm_manual' OR coalesce(quote_row.firm_quote_workflow,'{}'::jsonb)<>'{}'::jsonb THEN 'quoting' ELSE NULL END;
   IF target IS NOT NULL THEN PERFORM advance_crm_lead_stage(NEW.opportunity_id,target,'quote_linked'); END IF;
 ELSIF TG_TABLE_NAME='quotes' THEN
   target := CASE WHEN NEW.final_quote_sent_at IS NOT NULL THEN 'proposal_sent'
     WHEN coalesce(NEW.firm_quote_workflow,'{}'::jsonb)<>'{}'::jsonb THEN 'quoting' ELSE NULL END;
   IF target IS NOT NULL THEN
     FOR link IN SELECT opportunity_id FROM crm_opportunity_quotes WHERE quote_id=NEW.id LOOP
       PERFORM advance_crm_lead_stage(link.opportunity_id,target,'quote_updated');
     END LOOP;
   END IF;
 END IF;
 RETURN NEW;
END $$;

-- Reused-client brochure sends cannot replace reminders, even on old app versions.
CREATE FUNCTION public.guard_partner_information_communication() RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE r partner_information_requests%ROWTYPE;
BEGIN
 SELECT * INTO r FROM partner_information_requests WHERE id=NEW.idempotency_key;
 IF r.id IS NOT NULL THEN
   IF NEW.opportunity_id IS DISTINCT FROM r.opportunity_id
     OR NEW.sender_staff_id IS DISTINCT FROM r.sender_id
     OR lower(btrim(NEW.to_email)) IS DISTINCT FROM lower(btrim(r.inputs->>'email')) THEN
     RAISE EXCEPTION 'Brochure communication identity changed' USING ERRCODE='23514';
   END IF;
   IF r.reused_existing THEN
     IF NOT EXISTS(SELECT 1 FROM crm_opportunities o JOIN clients c ON c.id=o.primary_contact_id
       LEFT JOIN sites st ON st.id=o.site_id WHERE o.id=r.opportunity_id
       AND o.organisation_id=c.organisation_id AND o.assigned_staff_id=r.sender_id
       AND lower(btrim(c.email))=lower(btrim(r.inputs->>'email'))
       AND c.city::text=r.inputs->>'city'
       AND coalesce(st.city::text,(SELECT l.city::text FROM crm_opportunity_intakes i JOIN leads l ON l.id=i.lead_id
         WHERE i.opportunity_id=o.id ORDER BY i.linked_at,i.lead_id LIMIT 1),c.city::text)=r.inputs->>'city') THEN
       RAISE EXCEPTION 'Brochure client access changed' USING ERRCODE='42501';
     END IF;
     NEW.follow_up_at:=NULL; NEW.follow_up_to_id:=NULL; NEW.follow_up_quote_send_id:=NULL;
     NEW.follow_up_note:=NULL;
   END IF;
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.guard_partner_information_communication() FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.guard_partner_information_communication() TO service_role;
CREATE TRIGGER partner_information_communication_guard BEFORE INSERT OR UPDATE ON public.crm_communications
 FOR EACH ROW EXECUTE FUNCTION public.guard_partner_information_communication();
COMMIT;
