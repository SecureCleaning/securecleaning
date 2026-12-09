'use client'
import { useRef, useState } from 'react'
import LocalityAutocomplete from '@/components/shared/LocalityAutocomplete'
import type { City } from '@/lib/types'
import { defaultPartnerCity } from '@/lib/partnerPortalDefaults'

const field = 'mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-gray-900'
const button = 'rounded-lg bg-teal-700 px-4 py-2 font-semibold text-white disabled:opacity-50'
const regions = { melbourne: 'Victoria', sydney: 'New South Wales', brisbane: 'Queensland' }
const blank = { businessName: '', firstName: '', email: '', phone: '', suburb: '', postcode: '', followUpDate: '', notes: '' }
type Preview = { subject: string; to: string; from: string; replyTo: string; cc: string; html: string; attachments: { fileName: string; sizeBytes: number }[] }
export default function PartnerInformationForm({ cities, onBusyChange }: { cities: City[]; onBusyChange: (busy: boolean) => void }) {
  const [details, setDetails] = useState({ ...blank, city: defaultPartnerCity(cities) })
  const [consent, setConsent] = useState(false), [busy, setBusy] = useState(false), [message, setMessage] = useState('')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [receipt, setReceipt] = useState<{ reference: string; emailStatus: string } | null>(null)
  const key = useRef(''), submitting = useRef(false), form = useRef<HTMLFormElement>(null)
  const [locked, setLocked] = useState(false)
  function change(update: Partial<typeof details>) { setDetails(d => ({ ...d, ...update })); setPreview(null) }
  async function submit(action: 'preview' | 'send') {
    if (submitting.current || !form.current?.reportValidity()) return
    if (action === 'send' && !consent) { setMessage('Confirm that the client requested this information by email.'); return }
    submitting.current = true; setBusy(true); onBusyChange(true); setMessage('')
    if (action === 'send') { if (!key.current) key.current = crypto.randomUUID(); setLocked(true) }
    try {
      const response = await fetch('/api/partner-booking/information', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...details, action, emailConsent: consent, idempotencyKey: key.current }) })
      const data = await response.json()
      if (!response.ok) { if (response.status < 500) { setLocked(false); key.current = '' } throw new Error(data.error || 'Unable to complete this request.') }
      if (action === 'preview') setPreview(data); else { setReceipt(data); setPreview(null) }
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Unable to complete this request. Retry with the same details or contact Secure Cleaning.') }
    finally { submitting.current = false; setBusy(false); onBusyChange(false) }
  }
  if (receipt) return <section className="space-y-3 rounded-xl border border-teal-200 bg-teal-50 p-6" role="status">
    <h2 className="text-xl font-bold">Enquiry saved</h2>
    <p>{receipt.emailStatus === 'sent' ? 'The information email and brochure have been sent. The enquiry and email history are saved in CRM.' : 'Email delivery needs a Secure Cleaning team check. Do not submit this enquiry again.'}</p>
    <p className="break-all text-sm">Reference: {receipt.reference}</p>
    <button type="button" className={button} onClick={() => { setReceipt(null); setDetails({ ...blank, city: defaultPartnerCity(cities) }); setConsent(false); setLocked(false); key.current = '' }}>Add another enquiry</button>
  </section>
  return <form ref={form} onSubmit={e => { e.preventDefault(); void submit('send') }} className="space-y-5 rounded-xl border bg-white p-6">
    <div><div className="flex flex-wrap items-center gap-3"><h2 className="text-xl font-bold">Send information / brochure</h2><span className="rounded-full bg-teal-50 px-3 py-1 text-sm font-semibold text-teal-800">No appointment needed</span></div><p className="mt-2 text-gray-600">For clients who have asked for information to keep for later.</p></div>
    <div className="grid gap-5 lg:grid-cols-3"><fieldset disabled={busy || locked} className="space-y-4 lg:col-span-2">
      <div className="grid gap-4 sm:grid-cols-2">{(['businessName', 'firstName', 'email', 'phone'] as const).map(name => <label key={name} className="block text-sm font-medium">{{ businessName: 'Business name *', firstName: 'Contact first name *', email: 'Email address *', phone: 'Phone (optional)' }[name]}<input className={field} required={name !== 'phone'} type={name === 'email' ? 'email' : name === 'phone' ? 'tel' : 'text'} maxLength={name === 'email' ? 254 : name === 'phone' ? 40 : name === 'firstName' ? 100 : 120} value={details[name]} onChange={e => change({ [name]: e.target.value })} /></label>)}</div>
      <label className="block text-sm font-medium">State<select required className={field} value={details.city} onChange={e => change({ city: e.target.value as City, suburb: '', postcode: '' })}><option value="">Select state</option>{cities.map(city => <option key={city} value={city}>{regions[city]}</option>)}</select></label>
      <LocalityAutocomplete idPrefix="partner-information" city={details.city || undefined} suburb={details.suburb} postcode={details.postcode} required onChange={change} />
      <label className="block max-w-xs text-sm font-medium">Follow-up date (optional)<input type="date" className={field} value={details.followUpDate} onChange={e => change({ followUpDate: e.target.value })} /><span className="mt-1 block text-xs text-gray-500">Leave blank if no follow-up was agreed. For an existing client, the requested date is logged for the team; their current reminder is kept.</span></label>
      <label className="block text-sm font-medium">Call notes (optional)<textarea className={field} rows={3} maxLength={1500} value={details.notes} onChange={e => change({ notes: e.target.value })} /><span className="text-xs text-gray-500">Internal notes for the Secure Cleaning team.</span></label>
    </fieldset><aside className="space-y-4 rounded-xl bg-teal-50 p-5"><h3 className="font-semibold text-teal-800">Email sent automatically</h3><p className="font-bold">Telemarketing - Email Information</p><p className="text-sm">1 PDF attachment</p><p className="break-words rounded-lg border bg-white p-3 text-sm">Secure Cleaning Corporate Capability Statement.pdf</p><p className="text-sm text-gray-600">Sent from Lyle Sinclair, with replies going to Lyle. Uses the saved CRM template and its current attachment.</p><button type="button" disabled={busy || locked} className="w-full rounded-lg border border-teal-700 px-3 py-2 font-semibold text-teal-800 disabled:opacity-50" onClick={() => void submit('preview')}>Preview email</button></aside></div>
    <label className="flex items-start gap-2"><input type="checkbox" checked={consent} disabled={busy || locked} onChange={e => setConsent(e.target.checked)} />The client requested this information by email.</label>
    {message && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-red-800">{message}{locked && ' Keep these details unchanged and retry to check the same submission.'}</p>}
    {preview && <section aria-label="Information email preview" className="space-y-3 rounded-xl border p-4"><div className="flex items-center justify-between"><h3 className="font-bold">Email preview</h3><button type="button" onClick={() => setPreview(null)}>Close preview</button></div><p className="text-sm">To: {preview.to}<br />From: {preview.from}<br />Reply-to: {preview.replyTo}<br />CC: {preview.cc}<br />Subject: {preview.subject}</p><iframe title="Brochure email message" sandbox="" srcDoc={preview.html} className="h-96 w-full rounded-lg border bg-white" /><p className="text-sm">{preview.attachments.map(a => a.fileName).join(', ')}</p><p className="text-xs text-gray-500">The standard email preferences footer is included when sent.</p></section>}
    <div className="flex flex-wrap items-center gap-3"><button className={button} disabled={busy || !consent || !cities.length}>{busy ? 'Please wait...' : locked ? 'Retry same enquiry' : 'Save enquiry & send email'}</button><p className="text-sm text-gray-600">Existing clients are reused where safely matched. Their saved details stay unchanged. The enquiry, email and PDF are logged in CRM. No appointment is created.</p></div>
  </form>
}
