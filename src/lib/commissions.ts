import 'server-only'
import { getCommissionSourceRules, saveCommissionSourceRule } from '@/lib/commissionSources'
import type { CommissionSourceSnapshot } from '@/lib/commissionSourcePolicy'
import { getCommissionReviewRows } from '@/lib/commissionReview'
import { validateCommissionRevision, type CommissionRevisionPreview } from '@/lib/commissionRevision'
import { getAdminSupabase } from '@/lib/supabase'
import { ContractProductError } from '@/lib/contractProducts'
import type { ClientCrmActor } from '@/lib/clientCrmAuth'

// The manual recipient exception follows Lyle's existing Team Access identity.
// No other owner, regional lookup or display-name match qualifies.
const LYLE_OWNER_ID = '5576f929-8464-49bf-8a41-1341a8b11cd6'

export async function getCommissionWorkspace(actor: ClientCrmActor) {
  if (!['owner', 'agent'].includes(actor.role)) throw new ContractProductError('Owner or agent access required.', 403)
  const db = getAdminSupabase()
  async function read(table: string, select: string, agentColumn?: string) {
    const rows: Record<string, unknown>[] = []
    for (let offset = 0; ; offset += 500) {
      let query = db.from(table).select(select)
      if (actor.role === 'agent' && agentColumn) query = query.eq(agentColumn, actor.id)
      const { data, error } = await query.order(table === 'contract_commission_balances' || table === 'contract_commission_assignments' ? 'sale_id' : 'id').range(offset, offset + 499)
      if (error) throw error
      rows.push(...(data ?? []) as unknown as Record<string, unknown>[])
      if (!data || data.length < 500) return rows
    }
  }
  const [receivedInvoices, balances, claims, payouts] = await Promise.all([
    read('contract_commission_received_invoices', 'id,agent_id,invoice_reference,invoice_date,amount_cents,storage_path,created_at', 'agent_id'),
    read('contract_commission_balances', '*', 'agent_id'), read('contract_commission_claims', '*', 'agent_id'), read('contract_commission_payouts', '*', 'agent_id'),
  ])
  // Beneficiaries may see the client business label for their sales, but no contact or site details.
  const ids = Array.from(new Set(balances.map(row => String(row.sale_id))))
  const planBySale = new Map<string, string>()
  // Read only plans for sales already authorized by the scoped commission balances.
  // Match commission eligibility: an active/completed plan with a signed agreement.
  for (let i = 0; i < ids.length; i += 100) {
    for (let offset = 0; ; offset += 500) {
      const result = await db.from('contract_sale_payment_plans')
        .select('id,sale_id,status,contract_sale_agreements!inner(status)')
        .in('sale_id', ids.slice(i, i + 100)).in('status', ['active', 'completed'])
        .eq('contract_sale_agreements.status', 'signed').order('id').range(offset, offset + 499)
      if (result.error) throw result.error
      for (const plan of result.data ?? []) {
        if (planBySale.get(plan.sale_id) !== 'active') planBySale.set(plan.sale_id, plan.status)
      }
      if (!result.data || result.data.length < 500) break
    }
  }
  for (const balance of balances) balance.payment_plan_status = planBySale.get(String(balance.sale_id)) || ''
  const assignments: Record<string, unknown>[] = []
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await db.from('contract_commission_assignments').select('*').in('sale_id', ids.slice(i, i + 100))
    if (error) throw error
    assignments.push(...(data ?? []))
  }
  const [settings, agents, sales] = actor.role === 'owner' ? await Promise.all([
    db.from('contract_commission_settings').select('win_bps,sale_bps').eq('id', true).single(),
    db.from('admin_staff_accounts').select('id,display_name,role').eq('active', true)
      .or(`role.eq.agent,and(role.eq.owner,id.eq.${LYLE_OWNER_ID})`).order('display_name'),
    getCommissionReviewRows().then(data => ({ data, error: null })),
  ]) : [{ data: null, error: null }, { data: [], error: null }, { data: [], error: null }]
  for (const result of [settings, agents, sales]) if (result.error) throw result.error
  // Enquiry-source rules stay restricted to agents.
  const activeAgents = (agents.data ?? []).filter(person => person.role === 'agent').map(({ id, display_name }) => ({ id, display_name }))
  const ownerAccount = agents.data?.find(person => person.role === 'owner' && person.id === LYLE_OWNER_ID)
  const ownerRecipient = ownerAccount ? { id: String(ownerAccount.id), display_name: String(ownerAccount.display_name) } : null
  // Unassigned sales have no balance row yet. Only the owner receives review labels.
  const reviewRows = sales.data ?? []
  const labelIds = Array.from(new Set([...ids, ...reviewRows.map(row => row.id)]))
  const labels = new Map<string, { clientName: string; suburb: string }>()
  const businessBySale = new Map<string, string>()
  const sourceBySale = new Map<string, CommissionSourceSnapshot>()
  const fields = 'id,opportunity_id,commission_source_snapshot,business_name:client_snapshot->>business_name'
  for (let i = 0; i < labelIds.length; i += 100) {
    const batch = labelIds.slice(i, i + 100)
    const saleResult = actor.role === 'owner'
      ? await db.from('contract_product_sales').select(`${fields},product_id,contact_name:client_snapshot->>contact_name,site_suburb:site_snapshot->>suburb,product_suburb:product_snapshot->>suburb`).in('id', batch)
      : await db.from('contract_product_sales').select(fields).in('id', batch)
    if (saleResult.error) throw saleResult.error
    const saleRows: Array<{
      id: string; opportunity_id: string; business_name: string | null; commission_source_snapshot: CommissionSourceSnapshot | null
      product_id?: string; contact_name?: string; site_suburb?: string; product_suburb?: string
    }> = saleResult.data ?? []
    for (const sale of saleRows) if (sale.commission_source_snapshot) sourceBySale.set(sale.id, sale.commission_source_snapshot as CommissionSourceSnapshot)
    const opportunityIds = Array.from(new Set(saleRows.filter(row => !row.business_name?.trim()).map(row => row.opportunity_id).filter(Boolean)))
    const opportunities = opportunityIds.length ? await db.from('crm_opportunities').select('id,primary_contact_id').in('id', opportunityIds) : { data: [], error: null }
    if (opportunities.error) throw opportunities.error
    const contactIds = Array.from(new Set((opportunities.data ?? []).map(row => row.primary_contact_id).filter(Boolean)))
    const contacts = contactIds.length ? await db.from('clients').select('id,business_name').in('id', contactIds) : { data: [], error: null }
    if (contacts.error) throw contacts.error
    const contactsById = new Map((contacts.data ?? []).map(row => [row.id, row.business_name]))
    const businessByOpportunity = new Map((opportunities.data ?? []).map(row => [row.id, contactsById.get(row.primary_contact_id)]))
    const productIds = saleRows.flatMap(row => row.product_id && !row.site_suburb?.trim() && !row.product_suburb?.trim() ? [row.product_id] : [])
    const products = productIds.length ? await db.from('contract_products').select('id,suburb').in('id', productIds) : { data: [], error: null }
    if (products.error) throw products.error
    const productSuburbs = new Map((products.data ?? []).map(row => [row.id, row.suburb]))
    for (const sale of saleRows) {
      const business = sale.business_name?.trim() || businessByOpportunity.get(sale.opportunity_id)?.trim() || ''
      businessBySale.set(sale.id, business)
      if (actor.role === 'owner') labels.set(sale.id, {
        clientName: business || sale.contact_name?.trim() || '',
        suburb: sale.site_suburb?.trim() || sale.product_suburb?.trim() || productSuburbs.get(sale.product_id)?.trim() || '',
      })
    }
  }
  for (const balance of balances) {
    balance.client_business = businessBySale.get(String(balance.sale_id)) || ''
    balance.commission_source_name = sourceBySale.get(String(balance.sale_id))?.name || ''
  }
  const components = assignments.flatMap(row => [
    { saleId: row.sale_id, agentId: row.win_agent_id, component: sourceBySale.has(String(row.sale_id)) ? 'Source referral' : 'Site won', rateBps: row.win_bps },
    { saleId: row.sale_id, agentId: row.sale_agent_id, component: 'Sale', rateBps: row.sale_bps },
  ]).filter(row => (actor.role === 'owner' || row.agentId === actor.id) && Number(row.rateBps) !== 0)
  const revisions = actor.role === 'owner' ? await read('contract_commission_revisions', 'id,sale_id,actor_id,reason,preview,created_at,actor:admin_staff_accounts(display_name)') : []
  const reviewSales = reviewRows.map(row => ({ ...row, ...labels.get(row.id) }))
  const assignedSales = actor.role === 'owner' ? assignments.map(row => ({
    ...labels.get(String(row.sale_id)),
    sourceName: sourceBySale.get(String(row.sale_id))?.name,
    sale_id: String(row.sale_id),
    win_agent_id: String(row.win_agent_id),
    sale_agent_id: String(row.sale_agent_id),
    win_bps: Number(row.win_bps),
    sale_bps: Number(row.sale_bps),
    sale_code: String(balances.find(balance => balance.sale_id === row.sale_id)?.sale_code ?? row.sale_id),
    can_correct: !claims.some(claim => claim.sale_id === row.sale_id) && !payouts.some(payout => payout.sale_id === row.sale_id),
  })) : []
  const sourceRules = actor.role === 'owner' ? await getCommissionSourceRules() : []
  return {
    sourceRules, receivedInvoices: receivedInvoices.map(row => ({ id: String(row.id), agent_id: String(row.agent_id), invoice_reference: String(row.invoice_reference), invoice_date: String(row.invoice_date), amount_cents: Number(row.amount_cents), created_at: String(row.created_at), hasAttachment: Boolean(row.storage_path) })),
    revisions, role: actor.role, balances, claims, payouts, components, assignments: assignedSales,
    settings: settings.data, agents: activeAgents, ownerRecipient, sales: reviewSales,
  }
}

export async function manageCommission(actor: ClientCrmActor, input: Record<string, unknown>) {
  const action = input.action
  if (action === 'source_rule.save') return saveCommissionSourceRule(actor, input)
  if (action === 'source_rule.retry') {
    if (actor.role !== 'owner') throw new ContractProductError('Only the owner can retry source commissions.', 403)
    const { error } = await getAdminSupabase().rpc('retry_source_commission', { p_actor_id: actor.id, p_sale_id: input.saleId })
    if (error) throw new ContractProductError('The saved source recipient is unavailable. Review Team Access before retrying.', 409)
    return
  }
  if (action === 'preview_revision' || action === 'revise') {
    if (actor.role !== 'owner') throw new ContractProductError('Only the owner can revise commissions.', 403)
    let validated
    try { validated = validateCommissionRevision(input) }
    catch (error) { throw new ContractProductError(error instanceof Error ? error.message : 'Invalid revision.') }
    const args = { p_actor_id: actor.id, p_sale_id: validated.saleId, p_win_bps: validated.winBps, p_sale_bps: validated.saleBps }
    const result = action === 'preview_revision'
      ? await getAdminSupabase().rpc('preview_contract_commission_revision', args)
      : await getAdminSupabase().rpc('revise_contract_commission', { ...args, p_reason: validated.reason, p_request_id: input.requestId, p_expected: input.expected })
    if (result.error) {
      if (result.error.code === '42501') throw new ContractProductError('Only the owner can revise commissions.', 403)
      if (result.error.code === '40001') throw new ContractProductError('Commission changed since preview. Preview again before confirming.', 409)
      throw new ContractProductError('Unable to revise commission. Check the sale and rates, then preview again.', 409)
    }
    return action === 'preview_revision' ? { preview: result.data as CommissionRevisionPreview } : undefined
  }
  if (!['settings', 'assign', 'correct', 'claim', 'payout'].includes(String(action))) throw new ContractProductError('Invalid commission action.')
  if (action === 'claim' ? actor.role !== 'agent' : actor.role !== 'owner') throw new ContractProductError('You cannot perform this commission action.', 403)
  const { error } = await getAdminSupabase().rpc('manage_contract_commission', { p_actor_id: actor.id, p_action: action, p_input: input })
  if (error) {
    const correctionBlocked = String(error.message ?? '').includes('cannot be corrected after an agent invoice or payout exists')
    throw new ContractProductError(error.code === '42501' ? 'Commission access denied.' : correctionBlocked ? 'This assignment cannot be corrected because an agent invoice or payout already exists.' : 'Unable to save. Check the agents, amounts, references and available commission; refresh before retrying.', error.code === '42501' ? 403 : 409)
  }
}
