'use client'
import { csvCell } from '@/lib/csvCell'
import { useCallback, useEffect, useState } from 'react'
import type { getCommissionWorkspace } from '@/lib/commissions'
import { commissionCents, hasCommissionStatementActivity, matchesCommissionStatementFilter } from '@/lib/commissionPolicy'
import CommissionSourceRules from './CommissionSourceRules'
import CommissionInvoiceReceived from './CommissionInvoiceReceived'
import CommissionRevisionEditor from './CommissionRevisionEditor'
import type { CommissionRevisionPreview } from '@/lib/commissionRevision'
import ActionToast from '@/components/ActionToast'

type Data = Awaited<ReturnType<typeof getCommissionWorkspace>>
const money = (value: unknown) => new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD' }).format(Number(value || 0) / 100)
const field = 'mt-1 w-full rounded-lg border border-gray-300 px-3 py-2'
const button = 'rounded-lg border border-teal-700 px-4 py-2 font-semibold text-teal-800 disabled:opacity-50'
type ReviewSale = { clientName?: string; suburb?: string; sale_code: string }

function reviewLabel(sale: ReviewSale) {
  return [sale.clientName, sale.suburb].filter(Boolean).join(' · ')
}

function saleOption(sale: ReviewSale) {
  return [reviewLabel(sale), sale.sale_code].filter(Boolean).join(' · ')
}

function ReviewHeading({ sale, status }: { sale: ReviewSale; status?: string }) {
  const label = reviewLabel(sale)
  return <div className="min-w-0 [overflow-wrap:anywhere]">
    <strong>{label || sale.sale_code}</strong>
    <p className="text-sm text-gray-600">{[label && sale.sale_code, status].filter(Boolean).join(' · ')}</p>
  </div>
}

export default function CommissionsWorkspace() {
  const [data, setData] = useState<Data | null>(null)
  const [message, setMessage] = useState('')
  const [messageTone, setMessageTone] = useState<'success' | 'error'>('success')
  const [busy, setBusy] = useState(false)
  const [rates, setRates] = useState({ win: '25', sale: '25' })
  const [receivingInvoice, setReceivingInvoice] = useState(false)
  const [agentFilter, setAgentFilter] = useState('')
  const [paymentFilter, setPaymentFilter] = useState('all')
  const [assignmentOpen, setAssignmentOpen] = useState(false)
  const [revisionSaleId, setRevisionSaleId] = useState('')
  const [price, setPrice] = useState('5500')
  const [assignment, setAssignment] = useState({ saleId: '', winAgentId: '', saleAgentId: '' })
  const [corrections, setCorrections] = useState<Record<string, { winAgentId: string; saleAgentId: string }>>({})
  const [entry, setEntry] = useState({ saleId: '', agentId: '', amount: '', reference: '', paidOn: new Date().toISOString().slice(0, 10), requestId: '' })
  const load = useCallback(async () => {
    const response = await fetch('/api/admin/commissions', { cache: 'no-store' })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error || 'Unable to load commissions.')
    setData(result)
    const requestedSaleId = new URLSearchParams(window.location.search).get('sale')
    const requested = (result.sales as Data['sales']).find(row => row.id === requestedSaleId)
    if (requested && !requested.sourceName) setAssignmentOpen(true)
    if (requested && !requested.sourceName) setAssignment(current => current.saleId ? current : { saleId: requested.id, winAgentId: requested.suggestedWinAgentId || '', saleAgentId: requested.suggestedSaleAgentId || '' })
    if (result.settings) setRates({ win: String(result.settings.win_bps / 100), sale: String(result.settings.sale_bps / 100) })
  }, [])
  useEffect(() => { void load().catch(error => { setMessageTone('error'); setMessage(error.message) }) }, [load])
  async function save(payload: Record<string, unknown>) {
    setBusy(true); setMessage('')
    try {
      const response = await fetch('/api/admin/commissions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Unable to save.')
      setEntry(current => ({ ...current, saleId: '', requestId: '' })); await load(); setMessageTone('success'); setMessage('Saved. Commission balances updated.')
    } catch (error) { setMessageTone('error'); setMessage(error instanceof Error ? error.message : 'Unable to save.') }
    finally { setBusy(false) }
  }
  if (!data) return <p role="status">{message || 'Loading commissions...'}</p>
  const owner = data.role === 'owner'
  const recipients = data.ownerRecipient ? [...data.agents, { ...data.ownerRecipient, display_name: `${data.ownerRecipient.display_name} (Owner)` }] : data.agents
  const selected = data.sales.find(row => row.id === assignment.saleId && !row.sourceName)
  const ownerShare = data.ownerRecipient && data.settings && selected
    ? ((assignment.winAgentId === data.ownerRecipient.id ? data.settings.win_bps : 0)
      + (assignment.saleAgentId === data.ownerRecipient.id ? data.settings.sale_bps : 0)) / 100
    : 0
  const due = data.balances.reduce((sum, row) => sum + Math.max(0, Number(row.earned_cents) - Number(row.claimed_cents)), 0)
  const awaiting = data.balances.reduce((sum, row) => sum + Math.max(0, Math.min(Number(row.earned_cents), Number(row.claimed_cents)) - Number(row.paid_cents)), 0)
  const pending = data.balances.reduce((sum, row) => sum + Math.max(0, Number(row.potential_cents) - Number(row.earned_cents)), 0)
  const paid = data.balances.reduce((sum, row) => sum + Number(row.paid_cents), 0)
  const gross = Math.round(Number(price) * 100)
  const rate = Math.round(Number(rates.win) * 100) + Math.round(Number(rates.sale) * 100)
  const estimate = gross > 0 && Number.isSafeInteger(gross) && rate >= 0 && rate <= 10000 ? commissionCents(gross, Math.round(gross / 11), gross, rate, false) : null
  const statementBalances = data.balances.filter(hasCommissionStatementActivity).filter(row => matchesCommissionStatementFilter(row, agentFilter, paymentFilter))
  const statementAgents = Array.from(new Set([...recipients.map(agent => agent.id), ...data.balances.map(row => String(row.agent_id))])).map(id => ({ id, name: recipients.find(agent => agent.id === id)?.display_name || `Former agent (${id.slice(0, 8)})` }))
  function statement() {
    const lines = [['Sale', 'Agent ID', 'Client business', 'Payment plan', 'Commission earned excl GST', 'Commission paid excl GST', 'Unpaid excl GST'], ...statementBalances.map(row => [row.sale_code, row.agent_id, row.client_business, row.payment_plan_status || 'No', money(row.earned_cents), money(row.paid_cents), money(Number(row.earned_cents) - Number(row.paid_cents))])]
    const csv = lines.map(row => row.map(csvCell).join(',')).join('\r\n')
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); const a = document.createElement('a'); a.href = url; a.download = 'commission-statement.csv'; a.click(); URL.revokeObjectURL(url)
  }
  return <div className="space-y-5">
    <div><h1 className="text-2xl font-bold">{owner ? 'Agent commissions' : 'My commissions'}</h1><p className="text-sm text-gray-600">Commission excludes GST. Each confirmed payment on an active, signed payment plan releases proportional commission at the locked rates. Pending payments do not count. Without an active agreed plan, the invoice must be paid in full.</p></div>
    <button className={button} disabled={busy} onClick={() => void load().catch(error => { setMessageTone('error'); setMessage(error instanceof Error ? error.message : 'Unable to refresh commissions.') })}>Refresh commissions</button>
    <ActionToast message={message} tone={messageTone} onDismiss={() => setMessage('')} />
    {owner && data.sales.length > 0 ? <section id="commission-review" role="status" className="rounded-xl border border-amber-300 bg-amber-50 p-5">
      <h2 className="font-bold">Commission assignments needing review ({data.sales.length})</h2>
      <p className="text-sm">These sales are excluded from commission totals until both agents are confirmed. This warning clears when the assignment is saved.</p>
      <ul className="mt-3 space-y-3">
        {data.sales.map(row => <li key={row.id} className="rounded-lg border border-amber-200 bg-white p-3">
          <ReviewHeading sale={row} status={row.status.replaceAll('_', ' ')} />
          <p className="mt-1 text-sm">{row.reason}</p>
          {row.sourceName ? <button className={button} disabled={busy} onClick={() => void save({ action: 'source_rule.retry', saleId: row.id })}>Retry saved {row.sourceName} rule</button> : null}
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
            <a className="font-semibold text-teal-800 underline" href={`/admin/sales?sale=${encodeURIComponent(row.id)}`}>Open sale</a>
            <a hidden={Boolean(row.sourceName)} className="font-semibold text-teal-800 underline" href="#assign-commission" onClick={() => {
              setAssignmentOpen(true)
              setAssignment({ saleId: row.id, winAgentId: row.suggestedWinAgentId || '', saleAgentId: row.suggestedSaleAgentId || '' })
            }}>Review agents</a>
          </div>
        </li>)}
      </ul>
    </section> : null}
    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">{[['Available to invoice', due], ['Invoiced / awaiting payment', awaiting], ['Not yet available', pending], ['Commission paid', paid]].map(([label, amount]) => <div key={String(label)} className="rounded-xl border bg-white p-4"><span className="text-sm text-gray-600">{label}</span><strong className="block text-2xl">{money(amount)}</strong></div>)}</div>
    <section className="rounded-xl border bg-white p-5"><div className="flex flex-wrap justify-between gap-3"><h2 className="font-bold">Commission statement</h2><div className="flex flex-wrap gap-3">{owner ? <button className={button} disabled={busy || receivingInvoice} onClick={() => setReceivingInvoice(true)}>Record invoice received</button> : null}<button className={button} onClick={statement}>Download statement CSV</button></div></div><div className="my-3 flex flex-wrap gap-4">{owner ? <label>User<select className={field} value={agentFilter} onChange={event => setAgentFilter(event.target.value)}><option value="">All users</option>{statementAgents.map(agent => <option key={agent.id} value={agent.id}>{agent.name}</option>)}</select></label> : null}<label>Payment status<select className={field} value={paymentFilter} onChange={event => setPaymentFilter(event.target.value)}><option value="all">All statuses</option><option value="unpaid">Unpaid (including partly paid)</option><option value="paid">Paid in full</option><option value="adjustment">Overpaid / adjustment</option></select></label></div><p className="text-sm text-gray-600">Filters apply to this statement and CSV. Summary totals above include all commissions.</p><div className="mt-3 overflow-x-auto"><table className="w-full text-left text-sm"><thead><tr>{['Sale / agent', 'Client business', 'Payment plan', 'Allocations', 'Earned', 'Invoiced', 'Paid', 'Unpaid', 'Action'].map(x => <th key={x} className="p-2">{x}</th>)}</tr></thead><tbody>{statementBalances.map(row => {
      const outstanding = Number(row.earned_cents) - Number(row.paid_cents)
      const available = owner ? Math.min(Number(row.earned_cents), Number(row.claimed_cents)) - Number(row.paid_cents) : Number(row.earned_cents) - Number(row.claimed_cents)
      return <tr key={`${row.sale_id}-${row.agent_id}`} className="border-t"><td className="p-2">{String(row.sale_code)}{owner ? <span className="block">{recipients.find(a => a.id === row.agent_id)?.display_name || String(row.agent_id)}</span> : null}</td><td className="p-2">{String(row.client_business || 'Not recorded')}{row.commission_source_name ? <span className="block text-xs text-teal-800">Source: {String(row.commission_source_name)}</span> : null}</td><td className="p-2 text-center"><span title={row.payment_plan_status ? `${String(row.payment_plan_status) === 'active' ? 'Active' : 'Completed'} signed payment plan` : 'No active or completed signed payment plan'} aria-label={row.payment_plan_status ? `${String(row.payment_plan_status)} signed payment plan` : 'No active or completed signed payment plan'} className={row.payment_plan_status ? 'font-bold text-teal-700' : 'text-gray-400'}>{row.payment_plan_status ? '\u2713' : '\u2014'}</span></td><td className="p-2">{data.components.filter(c => c.saleId === row.sale_id && c.agentId === row.agent_id).map(c => <span key={String(c.component)} className="block whitespace-nowrap">{String(c.component)} {Number(c.rateBps) / 100}%</span>)}</td><td className="p-2">{money(row.earned_cents)}</td><td className="p-2">{money(row.claimed_cents)}{Number(row.claimed_cents) > Number(row.earned_cents) ? <span className="block text-xs text-amber-800">{money(Number(row.claimed_cents) - Number(row.earned_cents))} invoiced excess - reconcile separately</span> : null}</td><td className="p-2">{money(row.paid_cents)}</td><td className="p-2">{money(outstanding)}{outstanding < 0 ? ' adjustment / recovery required' : ''}</td><td className="p-2"><button disabled={busy || available <= 0} className={button} onClick={() => setEntry({ ...entry, saleId: String(row.sale_id), agentId: String(row.agent_id), amount: (available / 100).toFixed(2), reference: '', requestId: crypto.randomUUID() })}>{owner ? 'Record payment' : 'Submit invoice'}</button>{available <= 0 ? <span className="mt-1 block text-xs text-gray-600">{owner ? Number(row.earned_cents) <= Number(row.paid_cents) ? 'No earned commission awaiting payment.' : 'Awaiting agent invoice submission.' : 'No further commission available to invoice.'}</span> : null}</td></tr>
    })}</tbody></table></div>{!statementBalances.length ? <p className="mt-3">No commissions match these filters.</p> : null}</section>
    {owner && receivingInvoice ? <CommissionInvoiceReceived agents={statementAgents} balances={data.balances} onCancel={() => setReceivingInvoice(false)} onSaved={async () => { await load(); setReceivingInvoice(false); setMessageTone('success'); setMessage('Invoice received. You can now record payment against its allocated commissions.') }} /> : null}
    {entry.saleId ? <section className="rounded-xl border border-teal-300 bg-white p-5"><h2 className="font-bold">{owner ? 'Record commission paid' : 'Submit invoice reference'}</h2><p className="text-sm text-gray-600">Enter the commission amount excluding any GST on the agent invoice. Payments can only be recorded against commission invoiced by the agent.</p><div className="my-3 grid gap-4 sm:grid-cols-3"><label>Commission amount<input className={field} type="number" min="0.01" step="0.01" value={entry.amount} onChange={e => setEntry({ ...entry, amount: e.target.value })} /></label><label>{owner ? 'Bank reference' : 'Agent invoice reference'}<input className={field} maxLength={160} value={entry.reference} onChange={e => setEntry({ ...entry, reference: e.target.value })} /></label>{owner ? <label>Paid on<input className={field} type="date" value={entry.paidOn} onChange={e => setEntry({ ...entry, paidOn: e.target.value })} /></label> : null}</div><button disabled={busy || !entry.reference.trim()} className={button} onClick={() => void save({ ...entry, action: owner ? 'payout' : 'claim', amountCents: Math.round(Number(entry.amount) * 100) })}>{owner ? 'Confirm payment recorded' : 'Submit for payment'}</button></section> : null}
    {owner && revisionSaleId ? data.assignments.filter(row => row.sale_id === revisionSaleId).map(row => <CommissionRevisionEditor key={row.sale_id} saleId={row.sale_id} saleCode={saleOption(row)} winBps={row.win_bps} saleBps={row.sale_bps} agentName={id => recipients.find(agent => agent.id === id)?.display_name || id} onCancel={() => setRevisionSaleId('')} onSaved={async () => { await load(); setRevisionSaleId(''); setMessageTone('success'); setMessage('Commission revised and locked. Statement updated.') }} />) : null}
    {owner ? <section className="rounded-xl border bg-white p-5"><h2 className="font-bold">Commission revision history</h2>{[...data.revisions].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at))).map(row => { const preview = row.preview as CommissionRevisionPreview; const sale = data.assignments.find(item => item.sale_id === row.sale_id); return <div key={String(row.id)} className="border-b py-3 text-sm [overflow-wrap:anywhere]"><strong>{sale ? saleOption(sale) : String(row.sale_id)}</strong> · {new Date(String(row.created_at)).toLocaleString('en-AU')}<p>Site won {preview.previousWinBps / 100}% to {preview.winBps / 100}% · Sale {preview.previousSaleBps / 100}% to {preview.saleBps / 100}%</p>{preview.after.map(balance => <p key={balance.agent_id}>{recipients.find(agent => agent.id === balance.agent_id)?.display_name || balance.agent_id}: earned {money(preview.before.find(item => item.agent_id === balance.agent_id)?.earned_cents)} to {money(balance.earned_cents)}</p>)}<p>Reason: {String(row.reason)}</p><p className="text-xs text-gray-500">Recorded by {String((row.actor as { display_name?: string } | null)?.display_name || 'Owner')}</p></div> })}{!data.revisions.length ? <p className="mt-2 text-sm text-gray-500">No commission rate revisions.</p> : null}</section> : null}
    <section className="rounded-xl border bg-white p-5"><h2 className="font-bold">Invoices received</h2>{data.receivedInvoices.map(row => <div key={String(row.id)} className="border-b py-3 text-sm"><strong>{String(row.invoice_reference)}</strong> · {String(row.invoice_date)} · {money(row.amount_cents)}{owner ? ` / ${statementAgents.find(agent => agent.id === row.agent_id)?.name || row.agent_id}` : ''}{row.hasAttachment ? <a className="ml-3 font-semibold text-teal-800 underline" href={`/api/admin/commissions/invoices?id=${encodeURIComponent(String(row.id))}`}>Download invoice</a> : <span className="ml-3 text-gray-500">Reference recorded; no attachment</span>}</div>)}{!data.receivedInvoices.length ? <p className="mt-2 text-sm text-gray-500">No invoices received through this form yet. Earlier agent submissions appear in the history below.</p> : null}</section>
    <section className="rounded-xl border bg-white p-5"><h2 className="font-bold">Invoice and payment history</h2>{[...data.claims.map(row => ({ ...row, kind: 'Invoice submitted', reference: row.invoice_reference })), ...data.payouts.map(row => ({ ...row, kind: 'Commission paid' }))].map((row: Record<string, unknown>) => <p key={String(row.id)} className="border-b py-2 text-sm">{String(row.kind)} · {String(data.balances.find(b => b.sale_id === row.sale_id)?.sale_code ?? '')}{owner ? ` / ${recipients.find(a => a.id === row.agent_id)?.display_name ?? String(row.agent_id)}` : ''} · {String(row.reference)} · {money(row.amount_cents)} · {String(row.paid_on || row.created_at).slice(0, 10)}</p>)}</section>
    {owner ? <>
      <details className="rounded-xl border bg-white p-5"><summary className="cursor-pointer font-bold">Owner settings and calculator</summary><div className="mt-3 grid gap-4 sm:grid-cols-3"><label>Site won %<input className={field} type="number" min="0" max="100" step="0.01" value={rates.win} onChange={e => setRates({ ...rates, win: e.target.value })} /></label><label>Sale %<input className={field} type="number" min="0" max="100" step="0.01" value={rates.sale} onChange={e => setRates({ ...rates, sale: e.target.value })} /></label><label>Sale price including GST<input className={field} type="number" min="0.01" step="0.01" value={price} onChange={e => setPrice(e.target.value)} /></label></div><p className="my-3">Combined {rate / 100}% · Estimated commission {estimate === null ? 'Enter valid amounts' : money(estimate)}</p><button disabled={busy || estimate === null} className={button} onClick={() => void save({ action: 'settings', winBps: Math.round(Number(rates.win) * 100), saleBps: Math.round(Number(rates.sale) * 100) })}>Save defaults for future assignments</button><p className="mt-2 text-sm text-gray-600">Existing assignments retain their locked rates.</p></details>
      <details open={assignmentOpen} onToggle={event => setAssignmentOpen(event.currentTarget.open)} id="assign-commission" className="scroll-mt-28 rounded-xl border bg-white p-5">
        <summary className="cursor-pointer font-bold">Assign historical or unmatched sales</summary>
        <p className="text-sm text-gray-600">Enquiry-source sales use their saved source rule. Other new sales are assigned automatically when the original quote sender and sale creator are active agents. Later revisions or resends do not change the original sender. Only unassigned sales appear here. Already assigned sales appear in Review assigned commissions below.</p>
        <div className="my-3 grid gap-4 sm:grid-cols-2">
          <label className="min-w-0 sm:col-span-2">Sale
            <select className={field} value={selected?.id ?? ''} onChange={e => {
              const row = data.sales.find(item => item.id === e.target.value)
              setAssignment({ saleId: e.target.value, winAgentId: row?.suggestedWinAgentId || '', saleAgentId: row?.suggestedSaleAgentId || '' })
            }}>
              <option value="">Select sale</option>
              {data.sales.filter(row => !row.sourceName).map(row => <option key={row.id} value={row.id}>{saleOption(row)}</option>)}
            </select>
          </label>
          {(['winAgentId', 'saleAgentId'] as const).map((key, i) => <label className="min-w-0" key={key}>{i ? 'Selling agent' : 'Site-winning agent'}
            <select className={field} value={assignment[key]} onChange={e => setAssignment({ ...assignment, [key]: e.target.value })}>
              <option value="">Select agent</option>
              {recipients.map(row => <option key={row.id} value={row.id}>{row.display_name}</option>)}
            </select>
          </label>)}
        </div>
        {selected && data.settings ? <div className="mb-3 rounded-lg bg-gray-50 p-3 text-sm [overflow-wrap:anywhere]">
          <strong>{saleOption(selected)}</strong>
          <p>Site won {data.settings.win_bps / 100}% · Sale {data.settings.sale_bps / 100}%</p>
          {ownerShare > 0 ? <p className="font-semibold text-teal-800">{data.ownerRecipient?.display_name} will earn {ownerShare}% in commission as payments qualify.</p> : null}
        </div> : null}
        <button disabled={busy || !selected || !assignment.winAgentId || !assignment.saleAgentId} className={button} onClick={() => void save({ action: 'assign', ...assignment, expectedWinBps: data.settings?.win_bps, expectedSaleBps: data.settings?.sale_bps })}>Assign agents and lock current rates</button>
      </details>
      <details className="rounded-xl border bg-white p-5"><summary className="cursor-pointer font-bold">Review assigned commissions</summary><p className="text-sm text-gray-600">Correct the agents if the automatic or manual attribution is wrong. Use Revise commission to preview and lock different percentages for a sale. Agent attribution corrections close after an invoice or payout is recorded.</p><div className="mt-4 space-y-3">{data.assignments.map(row => {
        const options = row.sourceName ? data.agents : recipients
        const current = corrections[String(row.sale_id)] ?? { winAgentId: String(row.win_agent_id), saleAgentId: String(row.sale_agent_id) }
        const update = (key: 'winAgentId' | 'saleAgentId', value: string) => setCorrections(existing => ({ ...existing, [String(row.sale_id)]: { ...current, [key]: value } }))
        return <div key={String(row.sale_id)} className="grid gap-3 rounded-xl border border-gray-200 p-4 md:grid-cols-[minmax(8rem,0.7fr)_minmax(11rem,1fr)_minmax(11rem,1fr)_auto] md:items-end"><div className="min-w-0"><ReviewHeading sale={row} /><span className="block text-xs text-gray-500">Site won {Number(row.win_bps) / 100}% · Sale {Number(row.sale_bps) / 100}%</span><button className="mt-2 text-sm font-semibold text-teal-800 underline" disabled={busy} onClick={() => setRevisionSaleId(String(row.sale_id))}>Revise commission</button></div><label className="text-sm font-medium">Site-winning agent<select className={field} disabled={!row.can_correct || busy} value={current.winAgentId} onChange={event => update('winAgentId', event.target.value)}>{options.map(agent => <option key={agent.id} value={agent.id}>{agent.display_name}</option>)}</select></label><label className="text-sm font-medium">Selling agent<select className={field} disabled={!row.can_correct || busy} value={current.saleAgentId} onChange={event => update('saleAgentId', event.target.value)}>{options.map(agent => <option key={agent.id} value={agent.id}>{agent.display_name}</option>)}</select></label><div><button className={button} disabled={busy || !row.can_correct || (current.winAgentId === row.win_agent_id && current.saleAgentId === row.sale_agent_id)} onClick={() => void save({ action: 'correct', saleId: row.sale_id, ...current })}>Save correction</button>{!row.can_correct ? <span className="mt-1 block max-w-48 text-xs text-gray-500">Locked because an invoice or payout exists.</span> : null}</div></div>
      })}{!data.assignments.length ? <p className="text-sm text-gray-500">No assigned commissions yet.</p> : null}</div></details>
      <CommissionSourceRules rules={data.sourceRules ?? []} agents={data.agents ?? []} onSaved={load} />
    </> : null}
  </div>
}
