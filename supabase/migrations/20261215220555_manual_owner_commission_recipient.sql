BEGIN;

-- Only the owner who runs the Melbourne calendar can be manually nominated
-- alongside active agents. Keep original-sender attribution and referral rules
-- separate. No assignment, rate, payment or staff data is rewritten here.
--
-- Both RPCs also implement financial locks, retries and auditing. Require the
-- reviewed 20261030011732 bodies and change only the recipient predicates.
DO $migration$
DECLARE
  manage_id regprocedure := 'public.manage_contract_commission(uuid,text,jsonb)'::regprocedure;
  invoice_id regprocedure := 'public.record_received_commission_invoice(uuid,jsonb)'::regprocedure;
  manage_sql text := pg_get_functiondef(manage_id);
  invoice_sql text := pg_get_functiondef(invoice_id);
  old_check constant text := $old$IF NOT EXISTS(SELECT 1 FROM admin_staff_accounts WHERE id=w AND active AND role::text='agent') OR NOT EXISTS(SELECT 1 FROM admin_staff_accounts WHERE id=a AND active AND role::text='agent') THEN RAISE EXCEPTION 'Select active agents.'; END IF;$old$;
  new_check constant text := $new$IF EXISTS (
    SELECT 1 FROM (VALUES (w), (a)) AS recipient(staff_id)
    WHERE NOT EXISTS (
      SELECT 1 FROM admin_staff_accounts staff
      WHERE staff.id = recipient.staff_id AND staff.active AND (
        staff.role::text = 'agent' OR (
          staff.id = '5576f929-8464-49bf-8a41-1341a8b11cd6' AND staff.role::text = 'owner'
          AND EXISTS (SELECT 1 FROM contract_product_sales s WHERE s.id = sid AND s.commission_source_snapshot IS NULL)
        )
      )
    )
  ) THEN RAISE EXCEPTION 'Select eligible commission recipients.'; END IF;$new$;
  old_invoice constant text := $old$WHERE id=aid AND role::text='agent' FOR UPDATE;$old$;
  new_invoice constant text := $new$WHERE id=aid AND (
   role::text='agent' OR (active AND role::text='owner' AND id='5576f929-8464-49bf-8a41-1341a8b11cd6')
 ) FOR UPDATE;$new$;
BEGIN
  IF (SELECT md5(prosrc) FROM pg_proc WHERE oid=manage_id) IS DISTINCT FROM 'ac1961cc26191d04fe9b8a4c520a59ef'
    OR (SELECT md5(prosrc) FROM pg_proc WHERE oid=invoice_id) IS DISTINCT FROM '63441b201444b97c699d7b868128d7ac'
    OR cardinality(string_to_array(manage_sql, old_check)) <> 3
    OR cardinality(string_to_array(invoice_sql, old_invoice)) <> 2 THEN
    RAISE EXCEPTION 'Commission functions have changed. Review assignment and invoice checks before migrating.';
  END IF;
  EXECUTE replace(manage_sql, old_check, new_check);
  EXECUTE replace(invoice_sql, old_invoice, new_invoice);
END
$migration$;

REVOKE ALL ON FUNCTION public.manage_contract_commission(uuid,text,jsonb),
  public.record_received_commission_invoice(uuid,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.manage_contract_commission(uuid,text,jsonb),
  public.record_received_commission_invoice(uuid,jsonb) TO service_role;

COMMIT;
