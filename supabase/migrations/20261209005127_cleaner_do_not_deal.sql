BEGIN;

CREATE TABLE IF NOT EXISTS public.cleaner_do_not_deal (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  cleaner_id uuid UNIQUE REFERENCES public.cleaners(id) ON DELETE SET NULL,
  cleaner_display_name text NOT NULL,
  email_normalized text,
  phones_normalized text[] NOT NULL DEFAULT '{}',
  reason text NOT NULL CHECK (char_length(btrim(reason)) BETWEEN 1 AND 500),
  created_by_staff_id uuid REFERENCES public.admin_staff_accounts(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_cleaner_do_not_deal_email
  ON public.cleaner_do_not_deal (email_normalized);
CREATE INDEX IF NOT EXISTS idx_cleaner_do_not_deal_phones
  ON public.cleaner_do_not_deal USING gin (phones_normalized);

ALTER TABLE public.cleaner_do_not_deal ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cleaner_do_not_deal FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON public.cleaner_do_not_deal TO service_role;

CREATE OR REPLACE FUNCTION public.cleaner_do_not_deal_phone_keys(p_phone text, p_alternate_phone text)
RETURNS text[]
LANGUAGE sql IMMUTABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT ARRAY(
    SELECT DISTINCT CASE
      WHEN digits ~ '^(0011|00)?610?[23478][0-9]{8}$' THEN '0' || right(digits, 9)
      ELSE digits
    END
    FROM (
      SELECT regexp_replace(phone, '[^0-9]', '', 'g') AS digits
      FROM unnest(ARRAY[p_phone, p_alternate_phone]) AS input(phone)
    ) AS normalized
    WHERE digits ~ '^[0-9]{6,15}$'
    ORDER BY 1
  );
$$;

CREATE OR REPLACE FUNCTION public.is_cleaner_do_not_deal(
  p_cleaner_id uuid, p_email text, p_phone text, p_alternate_phone text
) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.cleaner_do_not_deal AS entry
    WHERE entry.cleaner_id = p_cleaner_id
       OR entry.email_normalized = nullif(lower(btrim(p_email)), '')
       OR entry.phones_normalized && public.cleaner_do_not_deal_phone_keys(p_phone, p_alternate_phone)
  );
$$;

CREATE OR REPLACE FUNCTION public.get_cleaner_do_not_deal_import_conflicts(p_candidates jsonb)
RETURNS integer[]
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT ARRAY(
    SELECT DISTINCT candidate.row_number
    FROM jsonb_to_recordset(p_candidates) AS candidate(
      row_number integer, cleaner_id uuid, email text, phone text, alternate_phone text
    )
    WHERE candidate.row_number > 0 AND public.is_cleaner_do_not_deal(
      candidate.cleaner_id, candidate.email, candidate.phone, candidate.alternate_phone
    )
    ORDER BY candidate.row_number
  );
$$;

-- Serialize enrollment and writes involving the same contact details so that
-- an intake that waits for the enrollment sees the committed block.
CREATE OR REPLACE FUNCTION public.lock_cleaner_do_not_deal_identities(p_emails text[], p_phones text[])
RETURNS void
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  lock_key bigint;
BEGIN
  FOR lock_key IN
    SELECT DISTINCT hashtextextended('cleaner-do-not-deal:' || identity, 0)
    FROM (
      SELECT 'email:' || value AS identity FROM unnest(p_emails) AS email(value)
      UNION ALL
      SELECT 'phone:' || value FROM unnest(p_phones) AS phone(value)
    ) AS identities
    WHERE identity IS NOT NULL
    ORDER BY 1
  LOOP
    PERFORM pg_advisory_xact_lock(lock_key);
  END LOOP;
END;
$$;

CREATE OR REPLACE FUNCTION public.add_cleaner_do_not_deal(
  p_cleaner_id uuid, p_actor_id uuid, p_reason text
) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  cleaner public.cleaners%ROWTYPE;
  entry_id uuid;
  email_key text;
  phone_keys text[];
  reason_text text := nullif(btrim(p_reason), '');
BEGIN
  PERFORM 1 FROM public.admin_staff_accounts
  WHERE id = p_actor_id AND active AND role::text = 'owner'
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Only an active owner can add a cleaner to Do Not Deal.' USING ERRCODE = '42501';
  END IF;
  IF reason_text IS NULL OR char_length(reason_text) > 500 THEN
    RAISE EXCEPTION 'Enter a Do Not Deal reason up to 500 characters.' USING ERRCODE = '23514';
  END IF;

  SELECT * INTO cleaner FROM public.cleaners WHERE id = p_cleaner_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Cleaner not found.' USING ERRCODE = 'P0002';
  END IF;

  email_key := nullif(lower(btrim(cleaner.email)), '');
  phone_keys := public.cleaner_do_not_deal_phone_keys(cleaner.phone, cleaner.alternate_phone);
  PERFORM public.lock_cleaner_do_not_deal_identities(ARRAY[email_key], phone_keys);

  INSERT INTO public.cleaner_do_not_deal (
    cleaner_id, cleaner_display_name, email_normalized, phones_normalized, reason, created_by_staff_id
  ) VALUES (
    cleaner.id,
    coalesce(nullif(btrim(cleaner.contact_name), ''), nullif(btrim(cleaner.business_name), ''), 'Cleaner'),
    email_key, phone_keys, reason_text, p_actor_id
  ) ON CONFLICT (cleaner_id) DO NOTHING RETURNING id INTO entry_id;
  IF entry_id IS NULL THEN
    RETURN false;
  END IF;

  -- Keep existing unsubscribe, complaint or bounce provenance while making
  -- this address ineligible in the existing outreach workers.
  IF email_key IS NOT NULL THEN
    INSERT INTO public.crm_email_suppressions AS suppression (
      email_normalized, reason, blocks_all, source, created_by_staff_id
    ) VALUES (email_key, 'manual', true, 'cleaner_do_not_deal', p_actor_id)
    ON CONFLICT (email_normalized) DO UPDATE SET blocks_all = true
    WHERE NOT suppression.blocks_all;
  END IF;

  INSERT INTO public.admin_audit_log (entity_type, entity_ref, action, details)
  VALUES ('cleaner', cleaner.id::text, 'cleaner.do_not_deal.added',
    jsonb_build_object('actorId', p_actor_id, 'entryId', entry_id));
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.guard_cleaner_do_not_deal_identity()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  previous_email text;
  previous_phones text[] := '{}';
  next_email text := nullif(lower(btrim(NEW.email)), '');
  next_phones text[] := public.cleaner_do_not_deal_phone_keys(NEW.phone, NEW.alternate_phone);
  blocked boolean;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    previous_email := nullif(lower(btrim(OLD.email)), '');
    previous_phones := public.cleaner_do_not_deal_phone_keys(OLD.phone, OLD.alternate_phone);
    IF NEW.id = OLD.id AND next_email IS NOT DISTINCT FROM previous_email AND next_phones = previous_phones THEN
      RETURN NEW;
    END IF;
  END IF;

  PERFORM public.lock_cleaner_do_not_deal_identities(
    ARRAY[previous_email, next_email], previous_phones || next_phones
  );

  blocked := public.is_cleaner_do_not_deal(NEW.id, NEW.email, NEW.phone, NEW.alternate_phone);
  IF NOT blocked AND TG_OP = 'UPDATE' THEN
    blocked := public.is_cleaner_do_not_deal(OLD.id, OLD.email, OLD.phone, OLD.alternate_phone);
  END IF;
  IF blocked THEN
    RAISE EXCEPTION 'Cleaner is on the Do Not Deal list.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE TRIGGER guard_cleaner_do_not_deal_identity
BEFORE INSERT OR UPDATE OF id, email, phone, alternate_phone ON public.cleaners
FOR EACH ROW EXECUTE FUNCTION public.guard_cleaner_do_not_deal_identity();

REVOKE ALL ON FUNCTION public.cleaner_do_not_deal_phone_keys(text, text),
  public.is_cleaner_do_not_deal(uuid, text, text, text),
  public.get_cleaner_do_not_deal_import_conflicts(jsonb),
  public.lock_cleaner_do_not_deal_identities(text[], text[]),
  public.add_cleaner_do_not_deal(uuid, uuid, text),
  public.guard_cleaner_do_not_deal_identity()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleaner_do_not_deal_phone_keys(text, text),
  public.is_cleaner_do_not_deal(uuid, text, text, text),
  public.get_cleaner_do_not_deal_import_conflicts(jsonb),
  public.lock_cleaner_do_not_deal_identities(text[], text[]),
  public.add_cleaner_do_not_deal(uuid, uuid, text),
  public.guard_cleaner_do_not_deal_identity()
  TO service_role;

COMMIT;
