-- Read-only financial report plus a separate delivery ledger. No historical updates.
CREATE OR REPLACE FUNCTION public.cleaner_payment_plan_report(p_actor_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = public, pg_temp AS $$
DECLARE actor_role text; result jsonb;
BEGIN
  SELECT role::text INTO actor_role FROM public.admin_staff_accounts WHERE id=p_actor_id AND active;
  IF actor_role IS NULL OR actor_role NOT IN ('owner','manager','agent') THEN
    RAISE EXCEPTION 'Payment plan access required.' USING ERRCODE='42501';
  END IF;
  SELECT coalesce(jsonb_agg(row_data ORDER BY sale_code, version DESC), '[]'::jsonb) INTO result FROM (
    SELECT s.sale_code, p.version, jsonb_build_object(
      'id',p.id,'version',p.version,'status',p.status,'saleId',s.id,'saleCode',s.sale_code,'saleStatus',s.status,
      'cleanerId',c.id,'cleanerName',coalesce(c.business_name,''),'contactName',coalesce(c.contact_name,''),'email',coalesce(c.email,''),
      'productCode',product.product_code,'suburb',coalesce(product.suburb,''),'state',product.state,
      'siteName',coalesce(site.site_name,''),'invoiceId',i.id,'invoiceNumber',i.invoice_number,'invoiceStatus',i.status,
      'invoiceTotalCents',i.total_inc_gst_cents,'openingPaidCents',p.opening_paid_cents,
      'confirmedPaidCents',(SELECT coalesce(sum(a.amount_cents),0) FROM public.contract_sale_payment_allocations a
        JOIN public.contract_sale_payments pay ON pay.id=a.payment_id AND pay.sale_id=a.sale_id
        WHERE a.invoice_id=i.id AND a.sale_id=s.id AND pay.status='confirmed'),
      'pendingCents',(SELECT coalesce(sum(pay.amount_cents),0) FROM public.contract_sale_payments pay
        WHERE pay.sale_id=s.id AND pay.status='pending'),
      'instalments',(SELECT coalesce(jsonb_agg(jsonb_build_object('sequenceNumber',x.sequence_number,'dueOn',x.due_on,'amountCents',x.amount_cents) ORDER BY x.sequence_number),'[]'::jsonb)
        FROM public.contract_sale_payment_plan_instalments x WHERE x.payment_plan_id=p.id)
    ) row_data
    FROM public.contract_sale_payment_plans p
    JOIN public.contract_product_sales s ON s.id=p.sale_id
    JOIN public.contract_products product ON product.id=s.product_id
    JOIN public.cleaners c ON c.id=s.cleaner_id
    JOIN public.contract_sale_invoices i ON i.id=p.balance_invoice_id AND i.sale_id=s.id
    LEFT JOIN public.sites site ON site.id=s.site_id
    WHERE p.status<>'cancelled' AND s.status<>'cancelled'
      AND (actor_role IN ('owner','manager') OR public.agent_can_access_product_state(p_actor_id,product.state))
  ) rows;
  RETURN result;
END;
$$;
REVOKE ALL ON FUNCTION public.cleaner_payment_plan_report(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.cleaner_payment_plan_report(uuid) TO service_role;

CREATE TABLE public.cleaner_payment_plan_statements (
  id uuid PRIMARY KEY,
  cleaner_id uuid NOT NULL REFERENCES public.cleaners(id) ON DELETE RESTRICT,
  sent_by_staff_id uuid NOT NULL REFERENCES public.admin_staff_accounts(id) ON DELETE RESTRICT,
  scope_state text,
  as_of date NOT NULL,
  report_hash text NOT NULL CHECK (report_hash ~ '^[0-9a-f]{64}$'),
  recipient text NOT NULL,
  payload_snapshot jsonb NOT NULL,
  status text NOT NULL DEFAULT 'sending' CHECK (status IN ('sending','sent','failed','review_required')),
  provider_message_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  UNIQUE(cleaner_id,report_hash)
);
-- An uncertain attempt must be reviewed before another statement can be sent.
CREATE UNIQUE INDEX cleaner_payment_plan_statements_unresolved ON public.cleaner_payment_plan_statements(cleaner_id)
  WHERE status IN ('sending','review_required');
CREATE INDEX cleaner_payment_plan_statements_history ON public.cleaner_payment_plan_statements(cleaner_id,created_at DESC);
ALTER TABLE public.cleaner_payment_plan_statements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.cleaner_payment_plan_statements FROM PUBLIC,anon,authenticated,service_role;
GRANT SELECT,INSERT,UPDATE ON public.cleaner_payment_plan_statements TO service_role;
