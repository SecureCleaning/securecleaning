import 'server-only'
import { createHash } from 'node:crypto'
import { getAdminSupabase } from '@/lib/supabase'
import type { ContractProductActor } from '@/lib/contractProductAuth'
import { ContractProductError } from '@/lib/contractProducts'
import { canManageContractSale, normalizeInvoiceEmail } from '@/lib/contractSalePolicy'
import { groupPaymentPlans, paymentPlanToday, type PlanRecord } from '@/lib/paymentPlanPolicy'
import { paymentPlanStatementEmail } from '@/lib/paymentPlanStatementEmail'
import { resolveCleanerEmailSender } from '@/lib/cleanerEmailSenders'
import { EmailProviderRejectedError, sendEmailOrThrow } from '@/lib/email'
import { statementDraft, statementCcAgents } from '@/lib/paymentPlanStatementPolicy'
import { listStaffAccounts } from '@/lib/staffAccounts'
import { getAvailabilityConfig } from '@/lib/availability'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export async function getPaymentPlans(actor: ContractProductActor) {
  if (!['owner', 'manager', 'agent'].includes(actor.role) || (actor.role === 'agent' && !actor.productState)) throw new ContractProductError('Payment plan access required.', 403)
  const { data, error } = await getAdminSupabase().rpc('cleaner_payment_plan_report', { p_actor_id: actor.id })
  if (error) throw error
  const records = (data ?? []) as PlanRecord[]
  if (!Array.isArray(records) || records.some(row => !canManageContractSale(actor.role, actor.id, actor.productState, row.state))) throw new ContractProductError('Payment plan access required.', 403)
  const asOf = paymentPlanToday()
  return { asOf, cleaners: groupPaymentPlans(records, asOf), assigneeId: actor.role === 'agent' ? actor.availabilityAssigneeId : null }
}
export async function paymentPlanStatement(actor: ContractProductActor, input: Record<string, unknown>) {
  if (typeof input.cleanerId !== 'string' || !uuid.test(input.cleanerId)) throw new ContractProductError('Select a cleaner.')
  const report = await getPaymentPlans(actor)
  const group = report.cleaners.find(row => row.id === input.cleanerId)
  if (!group) throw new ContractProductError('Payment plans not found.', 404)
  const db = getAdminSupabase()
  async function ccOptions() {
    if (!['owner', 'manager'].includes(actor.role)) return []
    const [accounts, config] = await Promise.all([listStaffAccounts(), getAvailabilityConfig()])
    return statementCcAgents(actor, group!, accounts, config.assignees)
  }
  if (input.action === 'email-options') return { ccAgents: await ccOptions() }
  if (input.action === 'history') {
    let query = db.from('cleaner_payment_plan_statements').select('id, recipient, status, created_at, sent_at, as_of').eq('cleaner_id', group.id)
    if (actor.role === 'agent') query = query.eq('scope_state', actor.productState)
    const { data, error } = await query.order('created_at', { ascending: false }).limit(20)
    if (error) throw error
    return { history: data ?? [] }
  }
  if (!['preview', 'send'].includes(String(input.action))) throw new ContractProductError('Select a valid statement action.')
  if (group.plans.some(plan => plan.issue)) throw new ContractProductError('Review the flagged payment plans before emailing this cleaner.', 409)
  if (!group.outstandingCents) throw new ContractProductError('This cleaner has no outstanding agreed payment plans.', 409)
  const to = normalizeInvoiceEmail(group.email)
  if (!to) throw new ContractProductError('Add a valid email address to the cleaner record before sending.', 409)
  let sender
  try { sender = await resolveCleanerEmailSender(actor, actor.id, actor.productState ?? undefined) }
  catch (error) { throw new ContractProductError(error instanceof Error ? error.message : 'Check your Team Access email signature.', 409) }
  let draft
  try { draft = statementDraft(input, report.asOf) }
  catch (error) { throw new ContractProductError(error instanceof Error ? error.message : 'Check the email wording and CC selection.') }
  const options = draft.ccAgentIds.length ? await ccOptions() : []
  const selected = draft.ccAgentIds.map(id => options.find(option => option.id === id))
  if (selected.some(agent => !agent)) throw new ContractProductError('A selected agent is unavailable or cannot access every site in this statement. Review the CC selection and preview again.', 409)
  const cc = [...new Set([sender.cc, ...selected.map(agent => agent!.email)].map(email => email.trim().toLowerCase()))].filter(email => email !== to).sort()
  const payload = { from: sender.from, to, replyTo: sender.replyTo, ...(cc.length ? { cc } : {}), ...paymentPlanStatementEmail(group, report.asOf, sender.signature, draft) }
  // Rebuild on send: wording, CC, recipient, balances, schedule, day or sender changes require another preview.
  const fingerprint = hash(payload)
  // Wording and CC edits must not bypass the existing same-statement duplicate guard.
  const reportHash = hash({ asOf: report.asOf, to, cleanerId: group.id,
    plans: group.plans.filter(plan => plan.collectible && plan.outstandingCents > 0).map(plan => ({ id: plan.id, version: plan.version, invoice: plan.invoiceNumber, total: plan.invoiceTotalCents, paid: plan.confirmedPaidCents, opening: plan.openingPaidCents, rows: plan.instalments })) })
  if (input.action === 'preview') return { ...payload, fingerprint, asOf: report.asOf }
  if (input.reviewed !== true || input.fingerprint !== fingerprint) throw new ContractProductError('The statement or recipient changed. Preview it again before sending.', 409)
  if (typeof input.requestId !== 'string' || !uuid.test(input.requestId)) throw new ContractProductError('Preview the statement again before sending.')
  const { data: previous, error: previousError } = await db.from('cleaner_payment_plan_statements').select('status').eq('cleaner_id', group.id).eq('report_hash', reportHash).maybeSingle()
  if (previousError) throw previousError
  if (previous) {
    if (previous.status === 'sent') return { sent: true, alreadySent: true }
    throw new ContractProductError('This statement was already attempted. Check statement history and email delivery before trying again.', 409)
  }
  const { error: claimError } = await db.from('cleaner_payment_plan_statements').insert({ id: input.requestId, cleaner_id: group.id, sent_by_staff_id: actor.id,
    scope_state: actor.productState, as_of: report.asOf, report_hash: reportHash, recipient: to, payload_snapshot: payload, status: 'sending' })
  if (claimError?.code === '23505') throw new ContractProductError('A statement has already been submitted or needs a delivery check. Refresh statement history before sending again.', 409)
  if (claimError) throw claimError
  let status = 'review_required', providerId: string | null = null
  try {
    const result = await sendEmailOrThrow(payload, { idempotencyKey: `payment-plan-statement/${input.requestId}` }) as { id?: string } | null
    providerId = result?.id ?? null
    if (providerId) status = 'sent'
  } catch (error) { if (error instanceof EmailProviderRejectedError) status = 'failed' }
  const { error: saveError } = await db.from('cleaner_payment_plan_statements').update({ status, provider_message_id: providerId, sent_at: status === 'sent' ? new Date().toISOString() : null }).eq('id', input.requestId)
  if (saveError || status === 'review_required') throw new ContractProductError('Delivery needs review. Check statement history and the email provider before sending again.', 502)
  if (status === 'failed') throw new ContractProductError('The email provider rejected the statement. Check the cleaner email address and delivery history.', 502)
  return { sent: true, alreadySent: false }
}
