'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { invoiceWorkspaceHref, type InvoiceDirectoryRow } from '@/lib/invoiceDirectoryPolicy'
import { planDate, planMoney as money } from '@/lib/paymentPlanPolicy'

const button = 'inline-flex min-h-10 items-center justify-center rounded-full border border-gray-300 bg-white px-4 py-2 text-sm font-semibold text-gray-700 hover:border-green-700 disabled:opacity-40'
const columns = 'grid-cols-2 gap-x-4 gap-y-3 px-4 sm:grid-cols-4 sm:px-5 lg:grid-cols-[minmax(0,1.4fr)_minmax(0,1.2fr)_minmax(0,0.75fr)_minmax(0,1.4fr)_10.5rem] lg:items-center'

function InvoiceRow({ invoice, assigneeId }: { invoice: InvoiceDirectoryRow; assigneeId: string }) {
  const awaitingConfirmation = invoice.pendingCents > 0
  return <li className={`grid ${columns} py-4 [overflow-wrap:anywhere] ${awaitingConfirmation ? 'bg-orange-50 shadow-[inset_4px_0_0_#fb923c]' : ''}`}>
    <div className="col-span-2 lg:col-span-1">
      <h2 className="font-semibold text-gray-900">{invoice.invoiceNumber}</h2>
      <p className="text-sm text-gray-700">{invoice.purchaser}</p>
      <p className="flex flex-wrap gap-x-2 text-xs text-gray-600">
        <span>{invoice.saleCode} | {invoice.status.replaceAll('_', ' ')}</span>
        {invoice.dueOn && <time dateTime={invoice.dueOn}>Due {planDate(invoice.dueOn)}</time>}
      </p>
    </div>
    <p className="text-sm font-medium text-gray-900"><span className="block text-xs font-semibold text-gray-600 lg:sr-only">Client </span>{invoice.clientName || 'Not recorded'}</p>
    <p className="text-sm text-gray-700"><span className="block text-xs font-semibold text-gray-600 lg:sr-only">Site suburb </span>{invoice.suburb || 'Not recorded'}</p>
    <div className="col-span-2 text-sm tabular-nums lg:col-span-1">
      <p className="font-semibold text-gray-900">{invoice.status === 'void' ? 'Void invoice' : `${money(Math.max(0, invoice.totalCents - invoice.paidCents))} outstanding`}</p>
      <p className="flex flex-wrap gap-x-3 text-gray-600"><span>Total {money(invoice.totalCents)}</span><span>Paid {money(invoice.paidCents)}</span></p>
      {awaitingConfirmation && <p className="mt-1.5 w-fit rounded-md bg-orange-100 px-2 py-1 text-xs font-semibold text-orange-950">
        {money(invoice.pendingCents)} awaiting confirmation
      </p>}
    </div>
    <Link className={`${button} col-span-2 sm:self-center sm:justify-self-end lg:col-span-1`} href={invoiceWorkspaceHref(invoice.saleId, invoice.id, assigneeId)} aria-label={`Open invoice and payments for ${invoice.invoiceNumber}`}>Invoice &amp; payments</Link>
  </li>
}

export default function InvoiceDirectory({ assigneeId = '' }: { assigneeId?: string }) {
  const [query, setQuery] = useState('')
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('all')
  const [page, setPage] = useState(0)
  const [refresh, setRefresh] = useState(0)
  const [data, setData] = useState<{ invoices: InvoiceDirectoryRow[]; hasMore: boolean } | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true); setError(''); setData(null)
    const params = new URLSearchParams({ q: search, status, page: String(page) })
    void fetch(`/api/admin/invoices?${params}`, { cache: 'no-store', signal: controller.signal }).then(async response => {
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Unable to load invoices.')
      if (assigneeId && result.assigneeId !== assigneeId) throw new Error('Sign in to your own agent account to view invoices.')
      if (!controller.signal.aborted) setData(result)
    }).catch(error => { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : 'Unable to load invoices.') })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [assigneeId, search, status, page, refresh])
  return <div className="space-y-5">
    <div className="flex flex-wrap items-start justify-between gap-3"><div><h1 className="text-2xl font-bold text-gray-900">Invoices</h1><p className="mt-1 text-sm text-gray-600">Find contract sale invoices and open their payment records.{assigneeId ? ' Only sales in your region are shown.' : ''}</p></div><Link className={button} href={assigneeId ? `/availability/invoices/${encodeURIComponent(assigneeId)}/payment-plans` : '/admin/invoices/payment-plans'}>Payment plans</Link></div>
    <form className="flex flex-wrap items-end gap-3 rounded-xl border border-gray-200 bg-white p-4" onSubmit={event => { event.preventDefault(); setSearch(query.trim()); setPage(0) }}>
      <label className="w-full text-sm font-semibold text-gray-700 md:flex-1">Invoice number or purchaser<input className="mt-1 block min-h-10 w-full rounded-lg border border-gray-300 px-3 py-2 font-normal" value={query} maxLength={100} onChange={event => setQuery(event.target.value)} placeholder="Search invoices" /></label>
      <label className="w-full text-sm font-semibold text-gray-700 sm:w-auto">Status<select className="mt-1 block min-h-10 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 font-normal" value={status} onChange={event => { setStatus(event.target.value); setPage(0) }}><option value="all">All invoices</option><option value="pending">Awaiting confirmation</option><option value="outstanding">Outstanding</option><option value="issued">Unpaid</option><option value="part_paid">Part paid</option><option value="paid">Paid</option><option value="overdue">Overdue</option><option value="void">Void</option></select></label>
      <button className={button}>Search</button><button type="button" className={button} onClick={() => setRefresh(value => value + 1)}>Refresh</button>
    </form>
    {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-4 text-red-800">{error} <button className={button} onClick={() => setRefresh(value => value + 1)}>Retry</button></div>}
    <div aria-busy={loading} className="overflow-hidden rounded-xl border border-gray-200 bg-white">
      {loading ? <p role="status" className="p-5">Loading invoices...</p> : data?.invoices.length === 0 ? <p role="status" className="p-8 text-center text-gray-600">{status === 'pending' && !search ? 'No payments are awaiting confirmation.' : 'No invoices match this search.'}</p> : data ? <>
        <div aria-hidden="true" className={`${columns} hidden border-b border-gray-200 bg-gray-50 py-3 text-xs font-semibold text-gray-600 lg:grid`}>
          <span>Invoice / purchaser</span><span>Client</span><span>Site suburb</span><span>Balance</span>
        </div>
        <ul className="divide-y divide-gray-200">{data.invoices.map(invoice => <InvoiceRow key={invoice.id} invoice={invoice} assigneeId={assigneeId} />)}</ul>
        {data.invoices.some(invoice => invoice.pendingCents > 0) && <p className="border-t border-gray-200 px-5 py-3 text-sm text-gray-600">
          Payments awaiting confirmation are highlighted in orange. Only cleared payments reduce the outstanding balance.
        </p>}
      </> : null}
    </div>
    <div className="flex flex-wrap items-center justify-between gap-3"><span aria-live="polite" className="text-sm text-gray-600">Page {page + 1}{data ? ` - ${data.invoices.length} invoices` : ''}</span><div className="flex gap-2"><button type="button" className={button} disabled={loading || page === 0} onClick={() => setPage(value => value - 1)}>Previous</button><button type="button" className={button} disabled={loading || !data?.hasMore} onClick={() => setPage(value => value + 1)}>Next</button></div></div>
  </div>
}
