'use client'

import Link from 'next/link'
import { useEffect, useRef, useState } from 'react'
import { planDate, planDueLabel, planMoney, type CleanerPlanSummary } from '@/lib/paymentPlanPolicy'
import { invoiceWorkspaceHref } from '@/lib/invoiceDirectoryPolicy'
import { defaultStatementWording, STATEMENT_MESSAGE_LIMIT, STATEMENT_SUBJECT_LIMIT, type StatementDraft, type StatementCcAgent } from '@/lib/paymentPlanStatementPolicy'

type Report = { asOf: string; cleaners: CleanerPlanSummary[]; assigneeId: string | null }
type Preview = { to: string; from: string; replyTo: string; cc?: string[]; subject: string; html: string; fingerprint: string; asOf: string; cleanerId: string; requestId: string; draft: StatementDraft }
type Delivery = { id: string; recipient: string; status: string; created_at: string; sent_at: string | null; as_of: string }
const button = 'inline-flex min-h-10 items-center justify-center rounded-lg border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-700 hover:border-teal-700 disabled:opacity-40'
const primary = `${button} !border-teal-700 !bg-teal-700 !text-white`
const labels = { outstandingCents: 'Total outstanding', overdueCents: 'Overdue', dueTodayCents: 'Due today', dueSoonCents: 'Due in next 7 days' }
async function statementAction(body: Record<string, unknown>, signal?: AbortSignal) {
  const response = await fetch('/api/admin/payment-plans', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error || 'Unable to complete the statement action.')
  return result
}
export default function PaymentPlanDirectory({ assigneeId = '' }: { assigneeId?: string }) {
  const [report, setReport] = useState<Report | null>(null)
  const [refresh, setRefresh] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [deliveryError, setDeliveryError] = useState('')
  const [notice, setNotice] = useState('')
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('outstanding')
  const [selected, setSelected] = useState('')
  const [busy, setBusy] = useState(false)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [reviewed, setReviewed] = useState(false)
  const [history, setHistory] = useState<Delivery[]>([])
  const [historyError, setHistoryError] = useState('')
  const [historyLoading, setHistoryLoading] = useState(false)
  const [drafts, setDrafts] = useState<Record<string, StatementDraft>>({})
  const [emailOptions, setEmailOptions] = useState<{ cleanerId: string; agents: StatementCcAgent[] } | null>(null)
  const [optionsError, setOptionsError] = useState('')
  const dialogRef = useRef<HTMLDialogElement>(null)
  const previewButtonRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    const dialog = dialogRef.current
    const trigger = previewButtonRef.current
    if (!preview || !dialog) return
    if (!dialog.open) dialog.showModal()
    return () => { dialog.close(); trigger?.focus() }
  }, [preview])
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true); setError(''); setPreview(null)
    void fetch('/api/admin/payment-plans', { cache: 'no-store', signal: controller.signal }).then(async response => {
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Unable to load payment plans.')
      if (assigneeId && data.assigneeId !== assigneeId) throw new Error('Sign in to your own agent account to view payment plans.')
      if (!controller.signal.aborted) setReport(data)
    }).catch(error => { if (!controller.signal.aborted) { setError(error.message); setReport(null) } })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [assigneeId, refresh])
  const cleaners = report?.cleaners ?? []
  const filtered = cleaners.filter(cleaner => {
    const matchesSearch = [cleaner.name, cleaner.contactName, cleaner.email, ...cleaner.plans.flatMap(plan => [plan.saleCode, plan.productCode, plan.siteName, plan.suburb])].join(' ').toLowerCase().includes(search.trim().toLowerCase())
    const matchesFilter = filter === 'all' || filter === 'review' && cleaner.plans.some(plan => plan.issue) || filter === 'proposed' && cleaner.plans.some(plan => plan.status === 'awaiting_acceptance')
      || filter === 'outstanding' && cleaner.outstandingCents > 0 || filter === 'overdue' && cleaner.overdueCents > 0 || filter === 'today' && cleaner.dueTodayCents > 0 || filter === 'soon' && cleaner.dueSoonCents > 0
    return matchesSearch && matchesFilter
  })
  const cleaner = filtered.find(row => row.id === selected) ?? filtered[0]
  const cleanerId = cleaner?.id
  const draft = cleanerId && drafts[cleanerId] || { ...defaultStatementWording(report?.asOf ?? '2000-01-01'), ccAgentIds: [] }
  const ccAgents = emailOptions && emailOptions.cleanerId === cleanerId ? emailOptions.agents : []
  function editDraft(update: Partial<StatementDraft>) {
    if (!cleanerId || busy) return
    setDrafts(current => ({ ...current, [cleanerId]: { ...draft, ...update } }))
    setPreview(null); setReviewed(false); setNotice('')
  }
  useEffect(() => {
    const controller = new AbortController()
    setEmailOptions(null); setOptionsError('')
    if (cleanerId) void statementAction({ action: 'email-options', cleanerId }, controller.signal).then(data => {
      if (!controller.signal.aborted) setEmailOptions({ cleanerId, agents: data.ccAgents })
    }).catch(() => { if (!controller.signal.aborted) setOptionsError('Unable to load regional agent copies. Refresh to try again, or preview without an additional agent copy.') })
    return () => controller.abort()
  }, [cleanerId, refresh])
  useEffect(() => {
    const controller = new AbortController()
    setHistory([]); setHistoryError(''); setPreview(null); setHistoryLoading(Boolean(cleanerId))
    if (cleanerId) void statementAction({ action: 'history', cleanerId }, controller.signal).then(data => {
      if (!controller.signal.aborted) setHistory(data.history)
    }).catch(error => { if (!controller.signal.aborted) setHistoryError(error.message) }).finally(() => { if (!controller.signal.aborted) setHistoryLoading(false) })
    return () => controller.abort()
  }, [cleanerId, refresh])
  const reviewCount = cleaners.reduce((sum, row) => sum + row.plans.filter(plan => plan.issue).length, 0)
  async function showPreview() {
    if (!cleaner) return
    setBusy(true); setError(''); setDeliveryError(''); setNotice(''); setReviewed(false)
    try { setPreview({ ...await statementAction({ action: 'preview', cleanerId: cleaner.id, ...draft }), cleanerId: cleaner.id, requestId: crypto.randomUUID(), draft }) }
    catch (error) { setError(error instanceof Error ? error.message : 'Unable to preview statement.') }
    finally { setBusy(false) }
  }
  async function send() {
    if (!preview || !reviewed) return
    setBusy(true); setError(''); setDeliveryError('')
    try {
      const result = await statementAction({ action: 'send', cleanerId: preview.cleanerId, requestId: preview.requestId, fingerprint: preview.fingerprint, reviewed: true, ...preview.draft })
      setNotice(result.alreadySent ? 'This statement was already sent. No duplicate email was sent.' : `Payment plan statement sent to ${preview.to}.`)
      setPreview(null); setRefresh(value => value + 1)
    } catch (error) { setDeliveryError(error instanceof Error ? error.message : 'Check delivery history before sending again.'); setPreview(null); setRefresh(value => value + 1) }
    finally { setBusy(false) }
  }
  return <div className="space-y-5">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><h1 className="text-2xl font-bold text-gray-900">Payment plans</h1><p className="mt-1 text-sm text-gray-600">Cleaner balances and instalments across their sites. Amounts include GST.{assigneeId ? ' Your region only.' : ''}</p><p className="mt-1 text-xs text-gray-500">As at {report ? planDate(report.asOf) : 'today'} · Melbourne time · Cleared payments only</p></div><div className="flex gap-2"><Link className={button} href={assigneeId ? `/availability/invoices/${encodeURIComponent(assigneeId)}` : '/admin/invoices'}>All invoices</Link><button className={button} disabled={loading || busy} onClick={() => setRefresh(value => value + 1)}>Refresh</button></div></div>
    {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-red-800">{error}</p>}
    {deliveryError && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-red-800">{deliveryError}</p>}
    {notice && <p role="status" className="rounded-xl border border-green-200 bg-green-50 p-4 text-green-900">{notice}</p>}
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">{Object.entries(labels).map(([key, label]) => <div key={key} className={`rounded-xl border bg-white p-4 ${key === 'overdueCents' ? 'border-red-200' : 'border-gray-200'}`}><p className="text-sm text-gray-600">{label}</p><p className={`mt-1 text-2xl font-bold tabular-nums ${key === 'overdueCents' ? 'text-red-800' : 'text-gray-900'}`}>{loading ? '...' : planMoney(cleaners.reduce((sum, row) => sum + row[key as keyof typeof labels], 0))}</p></div>)}</div>
    <p className="text-xs text-gray-500">Totals cover all agreed plans you can access. Overdue, due today and due in the next 7 days are portions of the total outstanding, not extra charges. Cancelled sales and replaced plans are excluded.</p>
    {reviewCount > 0 && <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-amber-950">{reviewCount} plan(s) need review and are excluded from totals and sending. <button className="font-semibold underline" disabled={busy} onClick={() => setFilter('review')}>View flagged plans</button></p>}
    <div className="flex flex-wrap gap-3 rounded-xl border border-gray-200 bg-white p-4"><label className="w-full min-w-0 text-sm font-semibold sm:flex-1">Find cleaner or site<input className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 font-normal" placeholder="Cleaner, company, site or sale reference" value={search} disabled={busy} maxLength={150} onChange={event => setSearch(event.target.value)} /></label><label className="w-full text-sm font-semibold sm:w-auto">Show<select aria-label="Show payment plans" className="mt-1 block w-full rounded-lg border border-gray-300 bg-white px-3 py-2 font-normal" value={filter} disabled={busy} onChange={event => setFilter(event.target.value)}><option value="outstanding">Outstanding</option><option value="overdue">Overdue</option><option value="today">Due today</option><option value="soon">Due in next 7 days</option><option value="proposed">Awaiting acceptance</option><option value="review">Needs review</option><option value="all">All current and settled plans</option></select></label></div>
    {loading ? <p role="status">Loading payment plans...</p> : !cleaner ? <p className="rounded-xl border bg-white p-8 text-center text-gray-600">No payment plans match this filter.</p> : <div className="grid gap-5 lg:grid-cols-[280px_minmax(0,1fr)]">
      <aside className="space-y-2" aria-label="Cleaners with payment plans">{filtered.map(row => <button key={row.id} disabled={busy} aria-pressed={row.id === cleaner.id} onClick={() => { setSelected(row.id); setPreview(null); setNotice('') }} className={`w-full rounded-xl border p-4 text-left ${row.id === cleaner.id ? 'border-teal-600 bg-teal-50' : 'border-gray-200 bg-white'}`}><span className="block break-words font-bold">{row.name}</span><span className="mt-1 block text-sm">{row.plans.length} plan(s) · {planMoney(row.outstandingCents)} outstanding</span>{row.overdueCents > 0 && <span className="mt-2 inline-block rounded-full bg-red-100 px-2 py-1 text-xs font-semibold text-red-800">{planMoney(row.overdueCents)} overdue</span>}</button>)}</aside>
      <section className="min-w-0 space-y-4">
        <div className="rounded-xl border border-gray-200 bg-white p-5"><div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-xl font-bold">{cleaner.name}</h2><p className="break-words text-sm text-gray-600">{cleaner.contactName} · {cleaner.email || 'No email saved'}</p><p className="mt-2 font-semibold">{planMoney(cleaner.outstandingCents)} outstanding across agreed plans</p></div></div><p className="mt-3 text-xs text-gray-500">The statement includes all outstanding agreed plans for this cleaner in your accessible region(s), regardless of the list filter. Review the recipient and full statement before sending.</p>
          <fieldset disabled={busy} className="mt-5 min-w-0 space-y-4 border-t border-gray-100 pt-4">
            <legend className="pt-4 font-semibold">Email wording</legend>
            <p className="text-sm text-gray-600">Edit this email before previewing. The greeting, payment schedule and your Team Access signature are added automatically.</p>
            <label className="block text-sm font-semibold">Email subject<input className="mt-1 block w-full rounded-lg border border-gray-300 px-3 py-2 font-normal" value={draft.subject} maxLength={STATEMENT_SUBJECT_LIMIT} onChange={event => editDraft({ subject: event.target.value })} /></label>
            <div><label htmlFor="statement-message" className="block text-sm font-semibold">Message to cleaner</label><textarea id="statement-message" className="mt-1 block min-h-36 w-full rounded-lg border border-gray-300 px-3 py-2 font-normal" rows={5} value={draft.message} maxLength={STATEMENT_MESSAGE_LIMIT} onChange={event => editDraft({ message: event.target.value })} /></div>
            <p className="text-xs text-gray-500">Your message appears above the statement. Amounts and due dates come from the payment records. Edits apply to this email only.</p>
            <button type="button" className="text-sm font-semibold text-teal-700 underline" onClick={() => editDraft(defaultStatementWording(report!.asOf))}>Reset wording</button>
            <div className="space-y-2 text-sm">
              <p className="font-semibold">CC regional agent (optional)</p>
              <p className="text-gray-600">You already receive a sender copy. Tick an agent below to include them as well. Replies still come to you.</p>
              {optionsError ? <p role="alert" className="text-amber-800">{optionsError}</p> : emailOptions?.cleanerId !== cleanerId ? <p>Loading regional agents...</p> : ccAgents.length ? ccAgents.map(agent => <label key={agent.id} className="flex items-start gap-2 rounded-lg border border-gray-200 p-3"><input type="checkbox" className="mt-1" checked={draft.ccAgentIds.includes(agent.id)} onChange={event => editDraft({ ccAgentIds: event.target.checked ? [...draft.ccAgentIds, agent.id] : draft.ccAgentIds.filter(id => id !== agent.id) })} /><span className="min-w-0 break-words">CC {agent.name} ({agent.state})<span className="block text-xs text-gray-500">{agent.email}</span></span></label>) : <p className="text-gray-500">No additional regional agent is available for all sites in this statement.</p>}
              {draft.ccAgentIds.some(id => !ccAgents.some(agent => agent.id === id)) && <p className="text-amber-800">Review the selected agent copies before sending. <button type="button" className="underline" onClick={() => editDraft({ ccAgentIds: [] })}>Clear agent selection</button></p>}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-xs text-gray-500">Preview is required after any wording or CC change.</p>
              <button ref={previewButtonRef} className={primary} disabled={busy || !draft.subject.trim() || !draft.message.trim() || !cleaner.outstandingCents || cleaner.plans.some(plan => plan.issue)} onClick={() => void showPreview()}>{busy ? 'Preparing...' : 'Preview email statement'}</button>
            </div>
          </fieldset>
        </div>
        {cleaner.plans.map(plan => <article key={plan.id} className="overflow-hidden rounded-xl border border-gray-200 bg-white"><div className="flex flex-wrap justify-between gap-3 border-b border-gray-100 p-4"><div><h3 className="font-bold">{plan.siteName || plan.suburb} · {plan.productCode}</h3><p className="text-sm text-gray-600">{plan.suburb}, {plan.state} · {plan.saleCode} · {plan.invoiceNumber}</p><p className="mt-1 text-sm">Plan {plan.version} · {plan.status.replaceAll('_', ' ')}{plan.collectible && <> · <strong>{planMoney(plan.outstandingCents)} outstanding</strong></>}</p></div><Link className={button} href={invoiceWorkspaceHref(plan.saleId, plan.invoiceId, assigneeId)}>Invoice &amp; payments</Link></div>
          {plan.issue ? <p className="bg-amber-50 p-4 text-sm text-amber-950">{plan.issue} Open the invoice and payment records to review.</p> : <><div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="bg-gray-50 text-gray-600"><tr><th className="px-4 py-3">Due date</th><th className="px-4 py-3 text-right">Amount</th><th className="px-4 py-3 text-right">Paid</th><th className="px-4 py-3 text-right">Remaining</th><th className="px-4 py-3">Status</th></tr></thead><tbody>{plan.instalments.map(row => <tr key={row.sequenceNumber} className="border-t border-gray-100"><td className="whitespace-nowrap px-4 py-3">{planDate(row.dueOn)}</td><td className="px-4 py-3 text-right tabular-nums">{planMoney(row.amountCents)}</td><td className="px-4 py-3 text-right tabular-nums">{planMoney(row.paidCents)}</td><td className="px-4 py-3 text-right font-semibold tabular-nums">{planMoney(row.remainingCents)}</td><td className="px-4 py-3"><span className={`whitespace-nowrap rounded-full px-2 py-1 text-xs font-semibold ${row.status === 'overdue' ? 'bg-red-100 text-red-800' : row.status === 'paid' ? 'bg-green-100 text-green-800' : 'bg-blue-50 text-blue-800'}`}>{planDueLabel(row.status)}</span></td></tr>)}</tbody></table></div>{plan.status === 'awaiting_acceptance' && <p className="bg-amber-50 p-3 text-sm">Proposed schedule awaiting acceptance. Excluded from amounts due and email statements.</p>}</>}
          {plan.pendingCents > 0 && <p className="border-t bg-amber-50 p-3 text-sm">{planMoney(plan.pendingCents)} recorded on this sale is awaiting payment confirmation and has not reduced the balance.</p>}
        </article>)}
        <details className="rounded-xl border border-gray-200 bg-white p-4"><summary className="cursor-pointer font-semibold">Statement email history</summary>{historyError ? <p className="mt-3 text-red-800">{historyError}</p> : historyLoading ? <p className="mt-3 text-sm">Loading history...</p> : !history.length ? <p className="mt-3 text-sm text-gray-600">No statements sent from this page yet.</p> : <ul className="mt-3 divide-y">{history.map(row => <li key={row.id} className="py-3 text-sm"><strong>{row.status === 'sent' ? 'Sent' : row.status === 'failed' ? 'Failed' : 'Delivery check required'}</strong> · {new Date(row.created_at).toLocaleString('en-AU')}<br />{row.recipient} · Statement as at {planDate(row.as_of)}</li>)}</ul>}</details>
      </section>
    </div>}
    {preview && <dialog ref={dialogRef} className="fixed inset-0 m-auto w-[calc(100%-1.5rem)] max-w-4xl border-0 bg-transparent p-0 backdrop:bg-black/50" aria-labelledby="statement-title" onCancel={event => { if (busy) event.preventDefault(); else setPreview(null) }}><div className="flex max-h-[94vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl bg-white shadow-xl"><div className="flex items-start justify-between gap-3 border-b p-4"><div><h2 id="statement-title" className="text-xl font-bold">Payment plan statement preview</h2><p className="mt-1 break-words text-sm">To: {preview.to}<br />From: {preview.from}<br />Reply to: {preview.replyTo}{preview.cc?.length ? <><br />CC: {preview.cc.join(', ')}</> : null}<br />Subject: {preview.subject}</p></div><button className={button} disabled={busy} onClick={() => setPreview(null)}>Close</button></div><iframe title="Complete cleaner payment plan email" srcDoc={preview.html} sandbox="" className="min-h-[40vh] flex-1 border-0 bg-gray-50" /><div className="border-t p-4"><label className="mb-3 flex items-start gap-2 text-sm"><input type="checkbox" checked={reviewed} disabled={busy} onChange={event => setReviewed(event.target.checked)} />I have reviewed the cleaner, payment schedule and recipient.</label><div className="flex flex-wrap justify-end gap-3"><button className={button} disabled={busy} onClick={() => setPreview(null)}>Back to editing</button><button className={primary} disabled={busy || !reviewed} onClick={() => void send()}>{busy ? 'Sending...' : 'Confirm & send statement'}</button></div></div></div></dialog>}
  </div>
}
