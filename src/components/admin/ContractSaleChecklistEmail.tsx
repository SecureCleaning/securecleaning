'use client'

import { useEffect, useRef, useState } from 'react'

type Preview = {
  to: string
  from: string
  replyTo: string
  subject: string
  html: string
  attachment: { filename: string; content: string }
  fingerprint: string
  lastSentAt: string | null
}

type Props = {
  updatedAt?: string
  includeScope: boolean
  includeSecurity: boolean
  busy: boolean
  post: (action: string, payload: Record<string, unknown>) => Promise<unknown>
}

export default function ContractSaleChecklistEmail({ updatedAt, includeScope, includeSecurity, busy, post }: Props) {
  const [preview, setPreview] = useState<Preview | null>(null)
  const [feedback, setFeedback] = useState<{ text: string; error: boolean } | null>(null)
  const [pdfUrl, setPdfUrl] = useState('')
  const [showEmail, setShowEmail] = useState(false)
  const [resend, setResend] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const pending = useRef(false)
  const requestId = useRef('')
  const options = { updatedAt, includeScope, includeSecurity }

  useEffect(() => {
    if (!preview) return
    const bytes = Uint8Array.from(atob(preview.attachment.content), ch => ch.charCodeAt(0))
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }))
    setPdfUrl(url)
    const modal = dialog.current
    modal?.showModal()
    return () => { modal?.close(); URL.revokeObjectURL(url) }
  }, [preview])

  async function prepare() {
    if (!updatedAt || pending.current || busy) return
    pending.current = true
    setFeedback(null)
    try {
      const result = await post('checklist-email.preview', options) as Preview
      requestId.current = crypto.randomUUID()
      setShowEmail(false)
      setResend(false)
      setPreview(result)
    } catch (error) {
      setFeedback({ text: error instanceof Error ? error.message : 'Unable to preview the checklist.', error: true })
    } finally { pending.current = false }
  }

  async function send() {
    if (busy || pending.current || !preview || !pdfUrl || (preview.lastSentAt && !resend)) return
    pending.current = true
    try {
      await post('checklist-email.send', { ...options, fingerprint: preview.fingerprint, requestId: requestId.current, resend })
      setFeedback({ text: `Checklist emailed to ${preview.to}. View the email in Follow Up history.`, error: false })
    } catch (error) {
      const message = error instanceof Error && !(error instanceof TypeError) && !(error instanceof SyntaxError)
        ? error.message : 'Check Follow Up history before retrying. Delivery could not be confirmed.'
      setFeedback({ text: message, error: true })
    } finally {
      pending.current = false
      setPdfUrl('')
      setPreview(null)
    }
  }

  return <>
    <button type="button" disabled={busy || !updatedAt} onClick={() => void prepare()}
      className="rounded-lg border border-teal-700 px-4 py-2 font-semibold text-teal-800 hover:bg-teal-50 disabled:opacity-50">
      {busy && pending.current && !preview ? 'Preparing PDF...' : 'Email checklist to cleaner'}
    </button>
    {feedback ? <p role="status" className={`w-full break-words rounded-lg p-3 text-sm ${feedback.error ? 'bg-red-50 text-red-800' : 'bg-teal-50 text-teal-900'}`}>{feedback.text}</p> : null}
    {preview ? <dialog ref={dialog} aria-labelledby="checklist-email-title" onCancel={event => {
      event.preventDefault()
      if (!busy) { setPdfUrl(''); setPreview(null) }
    }} className="m-auto w-[94vw] max-w-4xl overflow-hidden rounded-2xl bg-white p-0 text-gray-900 shadow-xl backdrop:bg-slate-950/60">
      <div className="flex max-h-[92dvh] flex-col">
        <div className="min-h-0 overflow-y-auto p-4 sm:p-6">
          <h3 id="checklist-email-title" className="text-lg font-bold">Review completed checklist</h3>
          <p className="mt-1 text-sm text-gray-600">Only the linked cleaner receives this email. Check the client contacts, site access details and notes in the PDF.</p>
          <div className="mt-4 space-y-1 rounded-xl bg-teal-50 p-3 text-sm [overflow-wrap:anywhere]">
            <p><strong>To</strong> {preview.to}</p>
            <p><strong>From</strong> {preview.from} · <strong>Reply to</strong> {preview.replyTo}</p>
            <p><strong>Subject</strong> {preview.subject}</p>
            <p>{includeScope ? 'Full scope attached' : 'Checklist only'} · {includeSecurity ? 'Alarm and keyholder details included' : 'Alarm and keyholder fields excluded'}</p>
          </div>
          {preview.lastSentAt ? <label className="mt-3 flex items-start gap-3 rounded-lg bg-amber-50 p-3 text-sm text-amber-950">
            <input type="checkbox" disabled={busy} className="mt-0.5 h-4 w-4 shrink-0" checked={resend} onChange={e => setResend(e.target.checked)} />
            <span>This PDF was already emailed to this cleaner on {new Date(preview.lastSentAt).toLocaleString('en-AU')}. Send another copy.</span>
          </label> : null}
          <div className="my-3 flex flex-wrap items-center gap-3 text-sm font-semibold">
            <button type="button" aria-pressed={!showEmail} onClick={() => setShowEmail(false)} className="rounded-lg border px-3 py-2 aria-pressed:bg-slate-900 aria-pressed:text-white">PDF attachment</button>
            <button type="button" aria-pressed={showEmail} onClick={() => setShowEmail(true)} className="rounded-lg border px-3 py-2 aria-pressed:bg-slate-900 aria-pressed:text-white">Email message</button>
            {pdfUrl ? <a href={pdfUrl} target="_blank" rel="noopener noreferrer" className="text-teal-700 underline">Open PDF in new tab</a> : null}
          </div>
          {showEmail ? <iframe title="Checklist email message" sandbox="" srcDoc={preview.html} className="h-[45vh] w-full rounded-lg border" />
            : pdfUrl ? <iframe title="Completed checklist PDF" src={pdfUrl} className="h-[45vh] w-full rounded-lg border" /> : null}
        </div>
        <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t p-4 text-sm font-semibold">
          <button type="button" disabled={busy} className="rounded-lg border px-3 py-2" onClick={() => { setPdfUrl(''); setPreview(null) }}>Back to edit</button>
          <button type="button" disabled={busy || !pdfUrl || Boolean(preview.lastSentAt && !resend)} onClick={() => void send()}
            className="rounded-lg bg-teal-700 px-3 py-2 text-white disabled:opacity-50">{busy ? 'Sending...' : 'Send PDF to cleaner'}</button>
        </footer>
      </div>
    </dialog> : null}
  </>
}
