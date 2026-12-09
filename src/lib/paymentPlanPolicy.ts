export type PlanRecord = {
  id: string; version: number; status: string; saleId: string; saleCode: string; saleStatus: string
  cleanerId: string; cleanerName: string; contactName: string; email: string
  productCode: string; suburb: string; state: string; siteName: string
  invoiceId: string; invoiceNumber: string; invoiceStatus: string; invoiceTotalCents: number
  openingPaidCents: number; confirmedPaidCents: number; pendingCents: number
  instalments: Array<{ sequenceNumber: number; dueOn: string; amountCents: number }>
}
export type PlanInstalment = PlanRecord['instalments'][number] & {
  paidCents: number; remainingCents: number; status: 'paid' | 'overdue' | 'due_today' | 'upcoming' | 'proposed' | 'review'
}
export type PlanSummary = Omit<PlanRecord, 'instalments'> & {
  instalments: PlanInstalment[]; outstandingCents: number; overdueCents: number; dueTodayCents: number; dueSoonCents: number
  issue: string | null; collectible: boolean
}
export type CleanerPlanSummary = {
  id: string; name: string; contactName: string; email: string; plans: PlanSummary[]
  outstandingCents: number; overdueCents: number; dueTodayCents: number; dueSoonCents: number
}
export function planMoney(cents: number) {
  return new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(cents / 100)
}
export function planDate(date: string) {
  return new Intl.DateTimeFormat('en-AU', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(`${date}T00:00:00Z`))
}
export function paymentPlanToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Australia/Melbourne', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now)
}
export function planDueLabel(status: PlanInstalment['status']) {
  return { paid: 'Paid', overdue: 'Overdue', due_today: 'Due today', upcoming: 'Upcoming', proposed: 'Proposed', review: 'Needs review' }[status]
}
function isDate(value: string) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value
}
export function summarisePaymentPlan(plan: PlanRecord, today: string): PlanSummary {
  if (!isDate(today)) throw new Error('Invalid statement date.')
  const rows = [...plan.instalments].sort((a, b) => a.sequenceNumber - b.sequenceNumber)
  const accepted = ['active', 'defaulted', 'completed'].includes(plan.status)
  const numbers = [plan.invoiceTotalCents, plan.openingPaidCents, plan.confirmedPaidCents, plan.pendingCents, ...rows.map(row => row.amountCents)]
  const scheduled = rows.reduce((sum, row) => sum + row.amountCents, 0)
  let issue: string | null = null
  if (!numbers.every(value => Number.isSafeInteger(value) && value >= 0) || !Number.isSafeInteger(scheduled)) issue = 'The recorded amounts need review.'
  else if (!rows.length || rows.some((row, index) => row.sequenceNumber !== index + 1 || row.amountCents <= 0 || !isDate(row.dueOn) || (index > 0 && row.dueOn < rows[index - 1].dueOn))) issue = 'The payment schedule needs review.'
  else if (accepted && (scheduled + plan.openingPaidCents !== plan.invoiceTotalCents || plan.confirmedPaidCents < plan.openingPaidCents || plan.confirmedPaidCents > plan.invoiceTotalCents)) issue = 'The schedule does not reconcile with the invoice and cleared payments.'
  else if (accepted && (plan.invoiceStatus === 'void' || plan.saleStatus === 'cancelled')) issue = 'This plan belongs to a void invoice or cancelled sale.'
  else if (accepted && (plan.status === 'completed' || plan.invoiceStatus === 'paid') && plan.confirmedPaidCents < plan.invoiceTotalCents) issue = 'This plan is marked settled but still has an unpaid balance.'
  const collectible = accepted && !issue
  let available = collectible ? Math.max(0, plan.confirmedPaidCents - plan.openingPaidCents) : 0
  const soon = new Date(`${today}T00:00:00Z`); soon.setUTCDate(soon.getUTCDate() + 7)
  const soonDate = soon.toISOString().slice(0, 10)
  const instalments: PlanInstalment[] = rows.map(row => {
    const paidCents = Math.min(available, row.amountCents); available -= paidCents
    const remainingCents = row.amountCents - paidCents
    const status = issue ? 'review' : !accepted ? 'proposed' : !remainingCents ? 'paid' : row.dueOn < today ? 'overdue' : row.dueOn === today ? 'due_today' : 'upcoming'
    return { ...row, paidCents, remainingCents, status }
  })
  const total = (predicate: (row: PlanInstalment) => boolean) => collectible ? instalments.filter(predicate).reduce((sum, row) => sum + row.remainingCents, 0) : 0
  return { ...plan, instalments, issue, collectible, outstandingCents: total(() => true), overdueCents: total(row => row.status === 'overdue'),
    dueTodayCents: total(row => row.status === 'due_today'), dueSoonCents: total(row => row.dueOn > today && row.dueOn <= soonDate) }
}
export function groupPaymentPlans(records: PlanRecord[], today: string): CleanerPlanSummary[] {
  const relevant = records.filter(row => row.status !== 'cancelled' && row.saleStatus !== 'cancelled')
  const acceptedCounts = new Map<string, number>()
  for (const row of relevant.filter(row => ['active', 'defaulted', 'completed'].includes(row.status))) acceptedCounts.set(row.saleId, (acceptedCounts.get(row.saleId) ?? 0) + 1)
  const groups = new Map<string, CleanerPlanSummary>()
  for (const row of relevant) {
    let plan = summarisePaymentPlan(row, today)
    if (['active', 'defaulted', 'completed'].includes(row.status) && (acceptedCounts.get(row.saleId) ?? 0) > 1) {
      plan = { ...plan, collectible: false, issue: 'Multiple current plans exist for this sale. Review them before sending.', outstandingCents: 0, overdueCents: 0, dueTodayCents: 0, dueSoonCents: 0,
        instalments: plan.instalments.map(item => ({ ...item, status: 'review' })) }
    }
    const group = groups.get(row.cleanerId) ?? { id: row.cleanerId, name: row.cleanerName || row.contactName || 'Cleaner', contactName: row.contactName, email: row.email,
      plans: [], outstandingCents: 0, overdueCents: 0, dueTodayCents: 0, dueSoonCents: 0 }
    group.plans.push(plan)
    for (const key of ['outstandingCents', 'overdueCents', 'dueTodayCents', 'dueSoonCents'] as const) group[key] += plan[key]
    groups.set(group.id, group)
  }
  return [...groups.values()].sort((a, b) => b.overdueCents - a.overdueCents || a.name.localeCompare(b.name))
}
