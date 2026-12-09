import { planDate, type CleanerPlanSummary } from '@/lib/paymentPlanPolicy'
import { getStateForAvailabilityCity } from '@/lib/cleanerAgentPolicy'
import type { StaffAccount } from '@/lib/staffAccounts'
import type { AvailabilityAssignee } from '@/lib/availability'

export type StatementWording = { subject: string; message: string }
export type StatementDraft = StatementWording & { ccAgentIds: string[] }
export type StatementCcAgent = { id: string; name: string; email: string; state: string }
export const STATEMENT_SUBJECT_LIMIT = 200
export const STATEMENT_MESSAGE_LIMIT = 4000
export function defaultStatementWording(asOf: string): StatementWording {
  return {
    subject: `Secure Cleaning payment plan statement - ${planDate(asOf)}`,
    message: 'Please find your payment plan statement below, including the amounts outstanding and payment dates for your contract purchases.\n\nIf you have recently paid or have any questions, please reply to this email.',
  }
}
export function statementDraft(input: Record<string, unknown>, asOf: string): StatementDraft {
  const defaults = defaultStatementWording(asOf)
  const subject = input.subject === undefined ? defaults.subject : input.subject
  const message = input.message === undefined ? defaults.message : input.message
  if (typeof subject !== 'string' || !subject.trim() || subject.length > STATEMENT_SUBJECT_LIMIT || /[\x00-\x1f\x7f]/.test(subject)) throw new Error(`Enter an email subject of up to ${STATEMENT_SUBJECT_LIMIT} characters on one line.`)
  if (typeof message !== 'string' || !message.trim() || message.length > STATEMENT_MESSAGE_LIMIT || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(message)) throw new Error(`Enter an email message of up to ${STATEMENT_MESSAGE_LIMIT} characters.`)
  const ids = input.ccAgentIds === undefined ? [] : input.ccAgentIds
  if (!Array.isArray(ids) || ids.length > 20 || ids.some(id => typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id))) throw new Error('Select valid regional agents to copy.')
  return { subject: subject.trim(), message: message.replace(/\r\n?/g, '\n').trim(), ccAgentIds: [...new Set(ids as string[])].sort() }
}

// A CC receives the complete statement. Every included site must be within their region.
export function statementCcAgents(actor: { id: string; role: string }, group: CleanerPlanSummary, accounts: StaffAccount[], profiles: AvailabilityAssignee[]): StatementCcAgent[] {
  if (!['owner', 'manager'].includes(actor.role)) return []
  const states = [...new Set(group.plans.filter(plan => plan.collectible && plan.outstandingCents > 0).map(plan => plan.state))]
  if (states.length !== 1) return []
  const active = accounts.filter(account => account.active && ['owner', 'manager', 'agent'].includes(account.role))
  return active.flatMap(account => {
    if (account.id === actor.id || !account.availabilityAssigneeId) return []
    const linked = active.filter(row => row.availabilityAssigneeId === account.availabilityAssigneeId)
    const profile = profiles.find(row => row.id === account.availabilityAssigneeId && row.active)
    const state = profile && getStateForAvailabilityCity(profile.city)
    const email = account.email.trim().toLowerCase()
    if (linked.length !== 1 || state !== states[0] || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) return []
    return [{ id: account.id, name: account.displayName, email, state }]
  }).sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
}
