'use client'

import { useEffect, useMemo, useState } from 'react'
import RichEmailEditor from '@/components/admin/RichEmailComposer'
import EmailPreviewModal from '@/components/admin/EmailPreviewModal'
import ContractSaleChecklistEmail from '@/components/admin/ContractSaleChecklistEmail'
import ActionToast, { type ActionToastTone } from '@/components/ActionToast'
import { createRichEmailContent } from '@/lib/richEmailContent'
import { INSPECTION_EMAIL_MERGE_FIELDS } from '@/lib/emailMergeFields'
import type { ContractProduct } from '@/lib/contractProducts'
import type { ContractSale, ContractSaleInspectionTemplate, InspectionRecipientMode, InspectionRequirements } from '@/lib/contractSales'
import type { ContractSaleChecklistData } from '@/lib/contractSaleChecklistPdf'

type EmailDraft = { subject: string; bodyText: string; bodyHtml: string; bodyDocument?: Record<string, unknown> | null }
type Preview = { to: string; from: string; subject: string; html: string; bodyText: string; bodyHtml: string; fingerprint: string }
type ConfirmationPreview = { recipientMode: InspectionRecipientMode; client: Preview | null; cleaner: Preview; fingerprint: string; override: InspectionRequirements | null }

function today() {
  const date = new Date()
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function appointmentParts(value: string, timeZone: string) {
  if (!value) return null
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(value))
  const item = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return { date: `${item.year}-${item.month}-${item.day}`, time: `${item.hour}:${item.minute}` }
}

function scopeSummary(product: ContractProduct | null) {
  if (!product) return ''
  return product.cleanerScopeSnapshot.rooms.map((room) => `${room.label} x ${room.quantity}: ${room.tasks.map((task) => typeof task === 'string' ? task : task.label).join(', ')}`).join('\n')
}

function defaultChecklist(sale: ContractSale, product: ContractProduct | null): ContractSaleChecklistData {
  const inspectionDate = sale.inspection ? appointmentParts(sale.inspection.startsAt, sale.inspection.timeZone)?.date ?? '' : ''
  return {
    inspectionDate, commencementDate: sale.commencementDate || product?.startDate || '',
    clientBusiness: sale.clientBusiness, clientContact: sale.clientName, clientPhone: sale.clientPhone, clientEmail: sale.clientEmail,
    cleanerBusiness: sale.cleanerBusiness, cleanerContact: sale.cleanerName, cleanerPhone: sale.cleanerPhone, cleanerEmail: sale.cleanerEmail,
    siteName: sale.siteName || sale.clientBusiness, siteAddress: sale.siteAddress, cleaningDays: '', cleaningTime: product?.timePreference ?? '',
    frequency: product?.frequency ?? '', scopeSummary: scopeSummary(product), initialClean: '', accessHours: '',
    accessInstructions: sale.siteAccessNotes, inductionRequirements: sale.siteInductionNotes, alarmSecurity: sale.siteAlarmNotes,
    keyholderDetails: [sale.siteKeyholderName, sale.siteKeyholderPhone].filter(Boolean).join(' - '), lightSwitches: '', cleanerStorage: '',
    consumables: '', waterAccess: '', rubbishDisposal: '', cleanerBook: '', hazards: '', equipment: '', keysItemsHandedOver: '', scopeReviewed: '', clientInstructions: '', notes: '',
  }
}

function templateDrafts(template: ContractSaleInspectionTemplate) {
  return {
    availability: { subject: template.availabilitySubject, bodyText: template.availabilityBodyText, bodyHtml: template.availabilityBodyHtml, bodyDocument: template.availabilityBodyDocument },
    client: { subject: template.clientSubject, bodyText: template.clientBodyText, bodyHtml: template.clientBodyHtml, bodyDocument: template.clientBodyDocument },
    cleaner: { subject: template.cleanerSubject, bodyText: template.cleanerBodyText, bodyHtml: template.cleanerBodyHtml, bodyDocument: template.cleanerBodyDocument },
  }
}

function calendarDeliveryLabel(status: string) {
  if (status === 'created') return 'Google calendar event created'
  if (status === 'updated') return 'Google calendar event updated'
  if (status === 'subscription_feed') return 'Published to agent private calendar feed'
  if (status === 'email_fallback') return 'Email invitation fallback only'
  return status.replaceAll('_', ' ')
}

export default function ContractSaleInspectionPanel({ sale, product, template, actorRole, onRefresh }: {
  sale: ContractSale
  product: ContractProduct | null
  template: ContractSaleInspectionTemplate
  actorRole: string
  onRefresh: () => Promise<void>
}) {
  const savedParts = sale.inspection ? appointmentParts(sale.inspection.startsAt, sale.inspection.timeZone) : null
  const [appointment, setAppointment] = useState({ date: savedParts?.date ?? '', time: savedParts?.time ?? '10:00', durationMinutes: String(sale.inspection?.durationMinutes ?? 60), location: sale.inspection?.location || sale.siteAddress, notes: sale.inspection?.notes ?? '' })
  const [drafts, setDrafts] = useState(() => templateDrafts(template))
  const [availabilityPreview, setAvailabilityPreview] = useState<Preview | null>(null)
  const [recipientMode, setRecipientMode] = useState<InspectionRecipientMode>(sale.inspection?.recipientMode ?? 'both')
  const [overrideChecked, setOverrideChecked] = useState(false)
  const [confirmationPreview, setConfirmationPreview] = useState<ConfirmationPreview | null>(null)
  const [availabilityRequestId, setAvailabilityRequestId] = useState(() => crypto.randomUUID())
  const [confirmationRequestIds, setConfirmationRequestIds] = useState(() => ({ client: crypto.randomUUID(), cleaner: crypto.randomUUID() }))
  const [checklist, setChecklist] = useState<ContractSaleChecklistData>(() => sale.checklist?.data ?? defaultChecklist(sale, product))
  const [includeScope, setIncludeScope] = useState(false)
  const [includeSecurity, setIncludeSecurity] = useState(false)
  const archived = sale.checklist?.status === 'uploaded'
  const saved = sale.checklist?.data
  const needsSave = !saved || (Object.keys(checklist) as Array<keyof ContractSaleChecklistData>).some(key => checklist[key] !== saved[key])
  const hasSecurity = Boolean(checklist.alarmSecurity || checklist.keyholderDetails)
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')
  const [messageTone, setMessageTone] = useState<ActionToastTone>('success')

  function showMessage(text: string, tone: ActionToastTone = 'success') {
    setMessageTone(tone)
    setMessage(text)
  }

  useEffect(() => {
    const parts = sale.inspection ? appointmentParts(sale.inspection.startsAt, sale.inspection.timeZone) : null
    setAppointment({ date: parts?.date ?? '', time: parts?.time ?? '10:00', durationMinutes: String(sale.inspection?.durationMinutes ?? 60), location: sale.inspection?.location || sale.siteAddress, notes: sale.inspection?.notes ?? '' })
    setDrafts(templateDrafts(template)); setAvailabilityPreview(null); setConfirmationPreview(null)
    setOverrideChecked(false)
    setChecklist(sale.checklist?.data ?? defaultChecklist(sale, product))
    setIncludeSecurity(false)
  }, [sale, product, template])

  useEffect(() => { setIncludeScope(false) }, [sale.id])

  useEffect(() => {
    setRecipientMode(sale.inspection?.recipientMode ?? 'both')
    setConfirmationRequestIds({ client: crypto.randomUUID(), cleaner: crypto.randomUUID() })
  }, [sale.id, sale.inspection?.recipientMode])

  const cleanerOnly = recipientMode === 'cleaner_only'
  const recipients: Array<'client' | 'cleaner'> = cleanerOnly ? ['cleaner'] : ['client', 'cleaner']
  const primaryInvoice = sale.invoices.find((invoice) => invoice.invoiceType === 'sale' && invoice.status !== 'void')
    ?? sale.invoices.find((invoice) => invoice.invoiceType === 'deposit' && invoice.status !== 'void')
  const depositConfirmed = Boolean(primaryInvoice && primaryInvoice.paidCents >= (primaryInvoice.invoiceType === 'sale'
    ? primaryInvoice.depositRequiredIncGstCents : primaryInvoice.totalIncGstCents))
  const agreementSigned = sale.agreement?.status === 'signed'
  const requirementsMet = depositConfirmed && agreementSigned
  const active = !sale.handoverAt && sale.status !== 'completed' && sale.status !== 'cancelled' && sale.inspection?.status !== 'completed'
  const canOverride = active && actorRole === 'owner' && cleanerOnly && !requirementsMet
  const adminOverride = canOverride && overrideChecked
  const canSchedule = active && (requirementsMet || adminOverride)
  const previewMatches = confirmationPreview?.recipientMode === recipientMode && Boolean(confirmationPreview.override) === adminOverride
  const outstanding = [!agreementSigned && 'signed cleaner agreement', !depositConfirmed && 'cleared deposit'].filter(Boolean).join(' and ')

  function appointmentChanged(next: typeof appointment) { setAppointment(next); setConfirmationPreview(null) }
  function draftChanged(kind: keyof typeof drafts, value: EmailDraft) {
    setDrafts((current) => ({ ...current, [kind]: value }))
    if (kind === 'availability') setAvailabilityPreview(null); else setConfirmationPreview(null)
  }

  async function post(action: string, payload: Record<string, unknown>) {
    setBusy(action); setMessage('')
    try {
      const response = await fetch('/api/admin/contract-sales', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, saleId: sale.id, ...payload }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Unable to complete this inspection action.')
      return result.result
    } finally { setBusy('') }
  }

  function emailPayload(kind: 'availability' | 'client' | 'cleaner') {
    return { ...appointment, [`${kind}Subject`]: drafts[kind].subject, [`${kind}BodyText`]: drafts[kind].bodyText, [`${kind}BodyHtml`]: drafts[kind].bodyHtml, [`${kind}BodyDocument`]: drafts[kind].bodyDocument }
  }

  async function previewAvailability() {
    try { setAvailabilityPreview(await post('inspection-email.preview', { kind: 'availability', ...emailPayload('availability') })) }
    catch (error) { showMessage(error instanceof Error ? error.message : 'Unable to preview the availability request.', 'error') }
  }

  async function sendAvailability() {
    if (!availabilityPreview) return
    try {
      await post('inspection-availability.send', { ...emailPayload('availability'), previewFingerprint: availabilityPreview.fingerprint, requestId: availabilityRequestId })
      showMessage('Client availability request sent.'); setAvailabilityPreview(null); setAvailabilityRequestId(crypto.randomUUID())
      window.dispatchEvent(new Event('secure-cleaning:sale-alerts-changed')); await onRefresh()
    } catch (error) { showMessage(error instanceof Error ? error.message : 'Unable to send the availability request.', 'error') }
  }

  function confirmationPayload() {
    return { recipientMode, ...(adminOverride ? { adminOverride: true } : {}), ...emailPayload('cleaner'), ...(cleanerOnly ? {} : emailPayload('client')) }
  }

  async function previewConfirmations() {
    setConfirmationPreview(null)
    try {
      const preview: ConfirmationPreview = await post('inspection-confirmations.preview', confirmationPayload())
      if (preview.recipientMode !== recipientMode || !preview.cleaner || !preview.fingerprint || (cleanerOnly ? preview.client !== null : !preview.client)) {
        throw new Error('The preview did not match your chosen recipients. Refresh and try again.')
      }
      if (Boolean(preview.override) !== adminOverride || (preview.override &&
        (preview.override.depositConfirmed !== depositConfirmed || preview.override.agreementSigned !== agreementSigned))) {
        throw new Error('The inspection requirements have changed. Refresh the sale and preview again.')
      }
      setConfirmationPreview(preview)
    } catch (error) { showMessage(error instanceof Error ? error.message : 'Unable to preview the confirmation emails.', 'error') }
  }

  async function schedule() {
    if (!confirmationPreview || !previewMatches || busy || !canSchedule) return
    try {
      const result = await post('inspection.schedule', {
        ...confirmationPayload(), previewFingerprint: confirmationPreview.fingerprint,
        ...(cleanerOnly ? {} : { clientRequestId: confirmationRequestIds.client }),
        cleanerRequestId: confirmationRequestIds.cleaner,
      })
      const delivery = recipients.map((kind) => {
        const name = kind === 'client' ? 'Client' : 'Cleaner'
        return result.alreadySent?.includes(kind) ? `${name} already invited for this time.` : `${name} invitation sent.`
      })
      if (cleanerOnly) delivery.push('No client email or SMS was sent.')
      if (adminOverride) delivery.push('Admin override recorded for this appointment.')
      showMessage(`Inspection scheduled. ${delivery.join(' ')}`)
      setOverrideChecked(false)
      setConfirmationPreview(null); setConfirmationRequestIds({ client: crypto.randomUUID(), cleaner: crypto.randomUUID() })
      window.dispatchEvent(new Event('secure-cleaning:sale-alerts-changed')); await onRefresh()
    } catch (error) { showMessage(error instanceof Error ? error.message : 'Unable to schedule the inspection.', 'error') }
  }

  async function saveDefaults() {
    try {
      await post('inspection-template.update', {
        availabilitySubject: drafts.availability.subject, availabilityBodyText: drafts.availability.bodyText, availabilityBodyHtml: drafts.availability.bodyHtml, availabilityBodyDocument: drafts.availability.bodyDocument,
        clientSubject: drafts.client.subject, clientBodyText: drafts.client.bodyText, clientBodyHtml: drafts.client.bodyHtml, clientBodyDocument: drafts.client.bodyDocument,
        cleanerSubject: drafts.cleaner.subject, cleanerBodyText: drafts.cleaner.bodyText, cleanerBodyHtml: drafts.cleaner.bodyHtml, cleanerBodyDocument: drafts.cleaner.bodyDocument,
      })
      showMessage('Inspection email defaults saved.'); await onRefresh()
    } catch (error) { showMessage(error instanceof Error ? error.message : 'Unable to save inspection email defaults.', 'error') }
  }

  async function saveChecklist() {
    try { await post('inspection-checklist.save', { checklist }); showMessage('Site checklist saved.'); await onRefresh() }
    catch (error) { showMessage(error instanceof Error ? error.message : 'Unable to save the site checklist.', 'error') }
  }

  async function uploadChecklist(file: File | null) {
    if (!file) return
    setBusy('checklist.upload'); setMessage('')
    try {
      const form = new FormData(); form.set('saleId', sale.id); form.set('file', file)
      const response = await fetch('/api/admin/contract-sales/checklists', { method: 'POST', body: form })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Unable to upload the completed checklist.')
      showMessage('Completed checklist copy uploaded.'); await onRefresh()
    } catch (error) { showMessage(error instanceof Error ? error.message : 'Unable to upload the completed checklist.', 'error') }
    finally { setBusy('') }
  }

  const checklistFields = useMemo(() => [
    ['inspectionDate','Inspection date','date'], ['commencementDate','Commencement date','date'], ['clientBusiness','Client business'], ['clientContact','Client contact'],
    ['clientPhone','Client phone'], ['clientEmail','Client email'], ['cleanerBusiness','Cleaner business'], ['cleanerContact','Cleaner contact'], ['cleanerPhone','Cleaner phone'],
    ['cleanerEmail','Cleaner email'], ['siteName','Site name'], ['siteAddress','Site address'], ['cleaningDays','Cleaning days'], ['cleaningTime','Cleaning time'], ['frequency','Frequency'],
    ['initialClean','Initial / spring clean','textarea'], ['accessHours','Access hours','textarea'], ['accessInstructions','Access instructions','textarea'],
    ['inductionRequirements','Induction requirements','textarea'], ['alarmSecurity','Alarm / security','textarea'], ['keyholderDetails','Keyholder details','textarea'],
    ['lightSwitches','Light switches / shutdown','textarea'], ['cleanerStorage','Cleaner storage','textarea'], ['consumables','Consumables','textarea'], ['waterAccess','Water access','textarea'],
    ['rubbishDisposal','Rubbish / recycling','textarea'], ['cleanerBook','Cleaner communication book','textarea'], ['hazards','Hazards','textarea'], ['equipment','Equipment','textarea'],
    ['keysItemsHandedOver','Keys / items handed over','textarea'], ['scopeReviewed','Scope reviewed with cleaner','textarea'],
    ['clientInstructions','Client special instructions','textarea'], ['notes','Additional notes','textarea'],
  ] as const, [])

  return <div className="space-y-5 [&_.node-container]:!max-w-full [&_.ProseMirror]:[overflow-wrap:anywhere]">
    <ActionToast message={message} tone={messageTone} onDismiss={() => setMessage('')} />
    <section className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
      <h3 className="text-lg font-bold">1. Ask the client for availability</h3>
      <p className="mt-1 text-sm text-gray-600">Optional. Use this after a phone call or whenever a written request is useful. It does not book an appointment.</p>
      <label className="mt-4 block text-sm font-medium">Client subject<input value={drafts.availability.subject} onChange={(event) => draftChanged('availability', { ...drafts.availability, subject: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label>
      <div className="mt-4"><RichEmailEditor label="Client availability request" value={createRichEmailContent({ text: drafts.availability.bodyText, html: drafts.availability.bodyHtml, document: drafts.availability.bodyDocument })} resetKey={`inspection-availability-${sale.id}-${template.updatedAt}`} mergeFields={INSPECTION_EMAIL_MERGE_FIELDS} disabled={Boolean(busy)} onChange={(value) => draftChanged('availability', { ...drafts.availability, bodyText: value.text, bodyHtml: value.html, bodyDocument: value.document })} /></div>
      <div className="mt-4 flex flex-wrap gap-3"><button type="button" onClick={() => void previewAvailability()} disabled={Boolean(busy)} className="rounded-lg bg-gray-900 px-4 py-2 font-semibold text-white disabled:opacity-50">Preview availability request</button>{['owner','manager'].includes(actorRole) ? <button type="button" onClick={() => void saveDefaults()} disabled={Boolean(busy)} className="rounded-lg border border-teal-600 px-4 py-2 font-semibold text-teal-800 disabled:opacity-50">Save all three as defaults</button> : null}</div>
    </section>

    <section className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
      <h3 className="text-lg font-bold">2. Confirm the appointment</h3>
      <p className="mt-1 text-sm text-gray-600">You can book outside normal availability. Check your calendar first. A partner booking, deep clean or travel time may still block the time you choose.</p>
      <fieldset disabled={Boolean(busy)} className="mt-4 grid min-w-0 gap-4 md:grid-cols-2">
        <label className="text-sm font-medium">Date<input type="date" value={appointment.date} onChange={(event) => appointmentChanged({ ...appointment, date: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label>
        <label className="text-sm font-medium">Time<input type="time" value={appointment.time} onChange={(event) => appointmentChanged({ ...appointment, time: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label>
        <label className="text-sm font-medium">Duration minutes<input type="number" min="15" max="480" value={appointment.durationMinutes} onChange={(event) => appointmentChanged({ ...appointment, durationMinutes: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label>
        <label className="text-sm font-medium">Location<input value={appointment.location} onChange={(event) => appointmentChanged({ ...appointment, location: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label>
        <label className="text-sm font-medium md:col-span-2">Internal inspection notes<textarea rows={3} value={appointment.notes} onChange={(event) => appointmentChanged({ ...appointment, notes: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label>
      </fieldset>
      <fieldset disabled={Boolean(busy)} className="mt-5 min-w-0 rounded-xl border border-teal-200 bg-teal-50 p-4">
        <legend className="px-1 text-sm font-bold">Send induction invitation to</legend>
        <div className="flex flex-wrap gap-x-6 gap-y-2">
          {(['both', 'cleaner_only'] as const).map((mode) => (
            <label key={mode} className="flex cursor-pointer items-center gap-2 py-1 text-sm font-semibold">
              <input type="radio" name="induction-recipients" className="h-4 w-4 accent-teal-700" checked={recipientMode === mode}
                onChange={() => { setRecipientMode(mode); setOverrideChecked(false); setConfirmationPreview(null) }} />
              {mode === 'both' ? 'Client and cleaner' : 'Cleaner only'}
            </label>
          ))}
        </div>
        <p className="mt-2 text-sm text-teal-900" aria-live="polite">
          {cleanerOnly ? 'The client will receive no email, calendar invitation or SMS.' : 'The client and cleaner each receive a separate email and calendar invitation.'}
          {' '}You still receive a staff copy for your calendar.
        </p>
      </fieldset>
      {active && !requirementsMet ? <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-950">
        <p>Still waiting for the {outstanding}.</p>
        {canOverride ? <>
          <label className="mt-3 flex cursor-pointer items-start gap-2 font-semibold">
            <input type="checkbox" checked={overrideChecked} disabled={Boolean(busy)} className="mt-0.5 h-4 w-4 shrink-0 accent-teal-700"
              onChange={(event) => { setOverrideChecked(event.target.checked); setConfirmationPreview(null) }} />
            Admin override — schedule this induction and invite the cleaner only
          </label>
          <p className="mt-1 pl-6">This one-off approval is logged. The agreement and payment records stay unchanged.</p>
        </> : <p className="mt-1">{actorRole === 'owner'
          ? 'Select Cleaner only to book early with an admin override.'
          : 'Only the owner can book early, and only for a cleaner-only invitation.'}</p>}
      </div> : null}
      <fieldset disabled={Boolean(busy)} className={`mt-5 grid min-w-0 gap-5 ${cleanerOnly ? '' : 'xl:grid-cols-2'}`}>
        {recipients.map((kind) => (
          <div key={kind} className="min-w-0 rounded-xl border border-gray-200 p-4">
            <h4 className="font-bold capitalize">{kind} confirmation</h4>
            <label className="mt-3 block text-sm font-medium">Subject
              <input value={drafts[kind].subject} onChange={(event) => draftChanged(kind, { ...drafts[kind], subject: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2" />
            </label>
            <div className="mt-3">
              <RichEmailEditor label={`${kind === 'client' ? 'Client' : 'Cleaner'} message`}
                value={createRichEmailContent({ text: drafts[kind].bodyText, html: drafts[kind].bodyHtml, document: drafts[kind].bodyDocument })}
                resetKey={`inspection-${kind}-${sale.id}-${template.updatedAt}`}
                mergeFields={INSPECTION_EMAIL_MERGE_FIELDS} disabled={Boolean(busy)} minHeight={220}
                onChange={(value) => draftChanged(kind, { ...drafts[kind], bodyText: value.text, bodyHtml: value.html, bodyDocument: value.document })} />
            </div>
          </div>
        ))}
      </fieldset>
      <div className="mt-4 flex flex-wrap gap-3">
        <button type="button" onClick={() => void previewConfirmations()} disabled={Boolean(busy) || !appointment.date || !appointment.time || !appointment.location} className="rounded-lg bg-gray-900 px-4 py-2 font-semibold text-white disabled:opacity-50">
          {cleanerOnly ? 'Preview cleaner confirmation' : 'Preview both confirmations'}
        </button>
        <button type="button" onClick={() => void schedule()} disabled={Boolean(busy) || !canSchedule || !previewMatches} className="rounded-lg bg-teal-700 px-4 py-2 font-semibold text-white disabled:opacity-50">
          {busy === 'inspection.schedule' ? 'Scheduling...' : cleanerOnly ? 'Schedule & send to cleaner only' : <>Schedule &amp; send separate invites</>}
        </button>
      </div>
      {adminOverride ? <p className="mt-2 text-sm font-medium text-amber-900" role="status">
        {previewMatches ? `Admin override active. Still waiting for the ${outstanding}.` : 'Preview the cleaner confirmation with the admin override before sending.'}
      </p> : canOverride ? <p className="mt-2 text-sm text-amber-900">To book early, tick Admin override above and preview again.</p> : null}
      {confirmationPreview ? <div className={`mt-5 grid gap-5 ${cleanerOnly ? '' : 'xl:grid-cols-2'}`}>
        {recipients.map((kind) => {
          const preview = confirmationPreview[kind]
          return preview ? <div key={kind} className="min-w-0 overflow-hidden rounded-xl border border-teal-200">
            <div className="break-words bg-teal-50 p-3 text-sm">
              <strong className="capitalize">{kind}</strong><br />To: {preview.to}<br />Subject: {preview.subject}
            </div>
            <iframe title={`${kind} inspection email preview`} sandbox="" srcDoc={preview.html} className="h-96 w-full bg-white" />
          </div> : null
        })}
      </div> : null}
      {sale.inspection ? <div className="mt-5 rounded-xl bg-gray-50 p-4 text-sm">
        <strong>Scheduled:</strong> {new Intl.DateTimeFormat('en-AU', { dateStyle: 'medium', timeStyle: 'short', timeZone: sale.inspection.timeZone }).format(new Date(sale.inspection.startsAt))}
        <br /><strong>Latest invitation request:</strong> {sale.inspection.recipientMode === 'cleaner_only' ? 'Cleaner only' : 'Client and cleaner'} · {sale.inspection.inviteStatus}
        <br /><strong>Sender calendar:</strong> {calendarDeliveryLabel(sale.inspection.calendarStatus)}{sale.inspection.calendarError ? ` - ${sale.inspection.calendarError}` : ''}
      </div> : null}
    </section>

    <section className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
      <h3 className="text-lg font-bold">3. New site checklist</h3>
      <p className="mt-1 text-sm text-gray-600">Save and print the one-page worksheet for your visit. Afterwards, type your handwritten answers here, save again and preview the completed PDF for the cleaner.</p>
      <fieldset disabled={Boolean(busy) || archived || sale.status === 'cancelled'} className="mt-4 grid min-w-0 gap-4 md:grid-cols-2">
        {checklistFields.map(([key,label,kind]) => {
          const control = {
            value: checklist[key] ?? '',
            onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
              setChecklist({ ...checklist, [key]: event.target.value })
              setIncludeSecurity(false)
            },
            className: 'mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5',
          }
          return <label key={key} className={`min-w-0 text-sm font-medium ${kind === 'textarea' ? 'md:col-span-2' : ''}`}>
            {label}
            {kind === 'textarea' ? <textarea rows={key === 'notes' ? 5 : 3} {...control} /> : <input type={kind === 'date' ? 'date' : 'text'} {...control} />}
          </label>
        })}
      </fieldset>
      <p className="mt-2 text-sm text-gray-600">The cleaner PDF includes the client contacts, access instructions and additional notes. Keep private staff notes in Activity.</p>
      <div className="mt-4 space-y-3 rounded-xl border border-teal-200 bg-teal-50 p-4 text-sm text-teal-950">
        <label className="flex items-start gap-3">
          <input type="checkbox" disabled={Boolean(busy)} checked={includeScope} onChange={(event) => setIncludeScope(event.target.checked)} className="mt-0.5 h-4 w-4 shrink-0" />
          <span><strong>Attach the full scope of works</strong><br />Adds the room-by-room scope to the printed worksheet and the cleaner PDF.</span>
        </label>
        {hasSecurity ? <label className="flex items-start gap-3">
          <input type="checkbox" disabled={Boolean(busy) || needsSave} checked={includeSecurity} onChange={event => setIncludeSecurity(event.target.checked)} className="mt-0.5 h-4 w-4 shrink-0" />
          <span><strong>Include alarm and keyholder details in the cleaner PDF</strong><br />These two fields stay off the emailed copy unless selected. Check other fields for sensitive details before sending.</span>
        </label> : null}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        {!archived && sale.status !== 'cancelled' ? <button type="button" onClick={() => void saveChecklist()} disabled={Boolean(busy)} className="rounded-lg bg-teal-700 px-4 py-2 font-semibold text-white disabled:opacity-50">Save checklist</button> : null}
        {sale.checklist && !needsSave ? <a href={`/api/admin/contract-sales/checklists?saleId=${sale.id}&preview=1${includeScope ? '&includeScope=1' : ''}`} target="_blank" rel="noopener noreferrer" className="rounded-lg border border-gray-300 px-4 py-2 font-semibold">Print checklist PDF</a> : null}
        {sale.status !== 'cancelled' ? <ContractSaleChecklistEmail
          key={JSON.stringify([sale.id, sale.checklist?.updatedAt, needsSave, includeScope, includeSecurity])}
          updatedAt={needsSave ? undefined : sale.checklist?.updatedAt}
          includeScope={includeScope} includeSecurity={hasSecurity && includeSecurity}
          busy={Boolean(busy)} post={post}
        /> : null}
      </div>
      {needsSave && sale.status !== 'cancelled' ? <p className="mt-2 text-sm text-amber-900">Save your checklist before printing or emailing it.</p> : null}
      {archived ? <p className="mt-2 text-sm text-gray-600">The archived checklist is read-only. The email uses the saved typed answers and excludes uploaded files.</p> : null}
      {sale.handoverAt ? <div className="mt-5 rounded-xl border border-green-200 bg-green-50 p-4"><h4 className="font-bold text-green-900">Completed checklist copy</h4><p className="mt-1 text-sm text-green-800">Save all typed answers before uploading. Uploading a photo or PDF locks the typed checklist. Uploads remain private.</p><label className="mt-3 inline-flex cursor-pointer rounded-lg bg-green-700 px-4 py-2 font-semibold text-white">Upload completed checklist<input type="file" disabled={Boolean(busy) || needsSave} accept="application/pdf,image/jpeg,image/png" className="sr-only" onChange={(event) => void uploadChecklist(event.target.files?.[0] ?? null)} /></label>{sale.checklist?.uploads.map((upload) => <a key={upload.id} href={`/api/admin/contract-sales/checklists?saleId=${sale.id}&uploadId=${upload.id}&preview=1`} target="_blank" rel="noopener noreferrer" className="ml-3 inline-flex rounded-lg border border-green-300 bg-white px-3 py-2 text-sm font-semibold text-green-800">View {upload.fileName}</a>)}</div> : <p className="mt-4 rounded-lg border border-gray-200 bg-gray-50 p-3 text-sm text-gray-600">You can email the typed checklist before handover. You can archive the handwritten copy after handover.</p>}
    </section>

    {sale.inspection?.status === 'scheduled' ? <button type="button" onClick={async () => { try { await post('inspection.complete', { notes: appointment.notes }); showMessage('Inspection marked complete.'); await onRefresh() } catch (error) { showMessage(error instanceof Error ? error.message : 'Unable to complete the inspection.', 'error') } }} disabled={Boolean(busy)} className="rounded-lg border border-green-600 px-4 py-2 font-semibold text-green-700 disabled:opacity-50">Mark inspection completed</button> : null}

    <EmailPreviewModal open={Boolean(availabilityPreview)} title="Client availability request preview" subject={availabilityPreview?.subject ?? ''} from={availabilityPreview?.from} to={availabilityPreview?.to} html={availabilityPreview?.html ?? ''} sending={busy === 'inspection-availability.send'} onClose={() => setAvailabilityPreview(null)} onSend={() => void sendAvailability()} sendLabel="Send availability request" />
  </div>
}
