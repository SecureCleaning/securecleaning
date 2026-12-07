-- Apply before the portal feature. Additive, no historical customer updates.
BEGIN;
CREATE TABLE public.partner_information_requests (
 id uuid PRIMARY KEY,
 user_id uuid NOT NULL REFERENCES public.partner_booking_users(id),
 company_id uuid NOT NULL REFERENCES public.partner_booking_companies(id),
 input_hash text NOT NULL CHECK(input_hash ~ '^[a-f0-9]{64}$'),
 inputs jsonb NOT NULL,
 opportunity_id uuid REFERENCES public.crm_opportunities(id) ON DELETE SET NULL,
 sender_id uuid NOT NULL REFERENCES public.admin_staff_accounts(id),
 email_status text NOT NULL DEFAULT 'queued' CHECK(email_status IN ('queued','sending','sent','review_required')),
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX partner_information_user_created ON public.partner_information_requests(user_id,created_at DESC);
CREATE INDEX partner_information_company ON public.partner_information_requests(company_id);
CREATE INDEX partner_information_opportunity ON public.partner_information_requests(opportunity_id);
CREATE INDEX partner_information_sender ON public.partner_information_requests(sender_id);
ALTER TABLE public.partner_information_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.partner_information_requests FROM PUBLIC,anon,authenticated;
GRANT SELECT,INSERT,UPDATE ON public.partner_information_requests TO service_role;
CREATE POLICY partner_information_service ON public.partner_information_requests FOR ALL TO service_role USING(true) WITH CHECK(true);

CREATE FUNCTION public.reserve_partner_information(p_user_id uuid,p_session_version uuid,p_request_id uuid,p_input_hash text,p_inputs jsonb,p_sender_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path=public,pg_temp AS $$
DECLARE u partner_booking_users%ROWTYPE; c partner_booking_companies%ROWTYPE; s admin_staff_accounts%ROWTYPE;
 r partner_information_requests%ROWTYPE; opportunity uuid;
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
 opportunity := create_client_crm_opportunity(p_inputs->>'businessName',p_inputs->>'firstName',p_inputs->>'email',p_inputs->>'phone',
 '',p_inputs->>'suburb',p_inputs->>'postcode',(p_inputs->>'city')::city_type,'telemarketing_partner',c.name,p_request_id::text,
 'you requested information during a call with '||c.name,'enquiry',s.id,'manual_override',
 concat('Brochure requested via ',c.name,' / ',u.display_name,'. ',p_inputs->>'notes'),s.id,s.role::text);
 UPDATE crm_opportunities SET stage='contacted', next_follow_up_at=CASE WHEN nullif(p_inputs->>'followUpDate','') IS NULL THEN NULL ELSE
 ((p_inputs->>'followUpDate')::date + time '09:00') AT TIME ZONE CASE p_inputs->>'city' WHEN 'brisbane' THEN 'Australia/Brisbane' WHEN 'sydney' THEN 'Australia/Sydney' ELSE 'Australia/Melbourne' END END WHERE id=opportunity;
 INSERT INTO partner_information_requests(id,user_id,company_id,input_hash,inputs,opportunity_id,sender_id)
 VALUES(p_request_id,u.id,c.id,p_input_hash,p_inputs,opportunity,s.id) RETURNING * INTO r;
 INSERT INTO admin_audit_log(entity_type,entity_ref,action,details) VALUES('crm_opportunity',opportunity::text,'partner.information.requested',
 jsonb_build_object('partnerUserId',u.id,'partnerCompanyId',c.id,'requestId',r.id,'senderStaffId',s.id,'emailConsent',true));
 RETURN to_jsonb(r);
END $$;
REVOKE ALL ON FUNCTION public.reserve_partner_information(uuid,uuid,uuid,text,jsonb,uuid) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.reserve_partner_information(uuid,uuid,uuid,text,jsonb,uuid) TO service_role;
COMMIT;
