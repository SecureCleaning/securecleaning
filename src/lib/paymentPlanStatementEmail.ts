import { escapeHtml } from '@/lib/htmlEscape'
import { planDate, planDueLabel, planMoney, type CleanerPlanSummary } from '@/lib/paymentPlanPolicy'
import { defaultStatementWording, type StatementWording } from '@/lib/paymentPlanStatementPolicy'

export function paymentPlanStatementEmail(group: CleanerPlanSummary, asOf: string, signature: string, wording: StatementWording = defaultStatementWording(asOf)) {
  const plans = group.plans.filter(plan => plan.collectible && plan.outstandingCents > 0)
  const firstName = group.contactName.trim().split(/\s+/)[0] || 'there'
  const subject = wording.subject
  const messageHtml = escapeHtml(wording.message).replace(/\n/g, '<br>')
  const lines = [
    `Hi ${firstName},`, '', wording.message, '', `Payment plan statement as at ${planDate(asOf)} (Melbourne time).`,
    `Outstanding: ${planMoney(group.outstandingCents)}. Overdue: ${planMoney(group.overdueCents)}. Due today: ${planMoney(group.dueTodayCents)}. Due in the next 7 days: ${planMoney(group.dueSoonCents)}.`,
    'All amounts are in AUD including GST. Only cleared, confirmed payments are included. Payments are applied to the earliest instalments first.',
  ]
  const sections = plans.map(plan => {
    // Use the contract's public reference/locality, never restricted client names or street addresses.
    const site = `${plan.productCode} - ${plan.suburb}, ${plan.state}`
    lines.push('', site, `Sale ${plan.saleCode} | Invoice ${plan.invoiceNumber} | Outstanding ${planMoney(plan.outstandingCents)}`)
    const rows = plan.instalments.map(row => {
      lines.push(`${planDate(row.dueOn)} | Scheduled ${planMoney(row.amountCents)} | Paid ${planMoney(row.paidCents)} | Remaining ${planMoney(row.remainingCents)} | ${planDueLabel(row.status)}`)
      return `<tr><td style="padding:9px 6px;border-bottom:1px solid #e2e8f0">${escapeHtml(planDate(row.dueOn))}</td><td style="padding:9px 6px;border-bottom:1px solid #e2e8f0;text-align:right">${planMoney(row.amountCents)}</td><td style="padding:9px 6px;border-bottom:1px solid #e2e8f0;text-align:right">${planMoney(row.paidCents)}</td><td style="padding:9px 6px;border-bottom:1px solid #e2e8f0;text-align:right;font-weight:bold">${planMoney(row.remainingCents)}</td><td style="padding:9px 6px;border-bottom:1px solid #e2e8f0;color:${row.status === 'overdue' ? '#991b1b' : '#334155'}">${planDueLabel(row.status)}</td></tr>`
    }).join('')
    return `<h2 style="font-size:18px;margin:28px 0 8px">${escapeHtml(site)}</h2><p style="margin:0 0 12px;font-size:14px">Sale ${escapeHtml(plan.saleCode)}<br>Invoice: <strong>${escapeHtml(plan.invoiceNumber)}</strong><br>Remaining on this plan: <strong>${planMoney(plan.outstandingCents)}</strong></p><table style="width:100%;border-collapse:collapse;font-size:13px"><thead><tr style="background:#f1f5f9"><th scope="col" style="padding:9px 6px;text-align:left">Due date</th><th scope="col">Amount</th><th scope="col">Paid</th><th scope="col">Remaining</th><th scope="col">Status</th></tr></thead><tbody>${rows}</tbody></table>`
  }).join('')
  const closing = 'Please use the bank details and payment reference shown on the tax invoice for the relevant site. This summary is not a new invoice and does not change your agreed payment dates. If you have recently paid or have a question about this statement, please reply to this email.'
  lines.push('', closing, '', signature)
  const html = `<div style="font-family:Arial,sans-serif;max-width:700px;margin:0 auto;color:#1f2937;line-height:1.5"><div style="background:#0f766e;color:white;padding:24px;border-radius:12px 12px 0 0"><h1 style="margin:0;font-size:25px">Secure Cleaning</h1><p style="margin:6px 0 0">Payment plan statement</p></div><div style="padding:24px;border:1px solid #e2e8f0"><p>Hi ${escapeHtml(firstName)},</p><p style="overflow-wrap:anywhere">${messageHtml}</p><p>Payment plan statement as at <strong>${planDate(asOf)}</strong> (Melbourne time).</p><div style="background:#f0fdfa;border:1px solid #99f6e4;border-radius:8px;padding:16px"><strong>Total outstanding: ${planMoney(group.outstandingCents)}</strong><br>Overdue: ${planMoney(group.overdueCents)}<br>Due today: ${planMoney(group.dueTodayCents)}<br>Due in the next 7 days: ${planMoney(group.dueSoonCents)}</div><p style="font-size:13px">All amounts are in AUD including GST. Only cleared, confirmed payments are included. Payments are applied to the earliest instalments first. Proposed and cancelled schedules are excluded.</p>${sections}<p>${closing}</p><p>${escapeHtml(signature).replace(/\r?\n/g, '<br>')}</p></div><div style="background:#f1f5f9;padding:16px;text-align:center;font-size:12px;color:#64748b">Secure Cleaning | securecleaning.com.au</div></div>`
  return { subject, html, text: lines.join('\n') }
}
