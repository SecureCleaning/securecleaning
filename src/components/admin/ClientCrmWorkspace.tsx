'use client'

import { CRM_FOLLOW_UP_TEMPLATE_ID, crmFollowUpSubject } from '@/lib/crmEmailFollowUp'
import { crmActivity, type CrmActivityTab } from '@/lib/crmActivity'
import { resolveCrmCleaningPreferences } from '@/lib/crmCleaningPreferences'
import { crmLeadStageFilterKey, parseCrmLeadStageFilter, CRM_LEAD_STAGE_FILTERS, type CrmLeadStageFilter, CRM_LEAD_SORTS, crmLeadSortKey, filterSortCrmLeads, parseCrmLeadSort, type CrmLeadSort } from '@/lib/crmLeadList'
import { crmLeadStage, isCrmLeadOverdue } from '@/lib/crmLeadStages'
import PremisesTypeField from './PremisesTypeField'
import CrmPremisesSettings from './CrmPremisesSettings'
import ClientLeadCsvPanel from './ClientLeadCsvPanel'
import type { PremisesOption } from '@/lib/premisesCatalog'
import RichEmailEditor from '@/components/admin/RichEmailComposer'

import { useEffect, useMemo, useRef, useState } from 'react'
import Link from 'next/link'
import ClientEmailStatus from '@/components/admin/ClientEmailStatus'
import ClientFollowUps from './ClientFollowUps'
import { followUpInput, followUpIso, businessDayFollowUp } from '@/lib/crmFollowUpTime'
import LocalityAutocomplete from '@/components/shared/LocalityAutocomplete'
import type { CrmServiceRegion } from '@/lib/clientCrmAssignment'
import AdminPageHeader from '@/components/admin/AdminPageHeader'
import ActionToast from '@/components/ActionToast'
import DeleteClientCrmButton from '@/components/admin/DeleteClientCrmButton'
import EmailMergeFieldPicker from '@/components/admin/EmailMergeFieldPicker'
import EmailPreviewModal from '@/components/admin/EmailPreviewModal'
import { getMissingCrmSignatureFields, resolveDefaultCrmSenderId, resolveDefaultInspectionStaffId } from '@/lib/clientCrmPolicy'
import type { CrmAgentOption, CrmEmailTemplate, CrmOpportunity, CrmSenderOption } from '@/lib/clientCrmData'
import type { CrmTemplateDocument } from '@/lib/clientCrmTemplateDocuments'
import { appendEmailMergeField, CLIENT_EMAIL_MERGE_FIELDS } from '@/lib/emailMergeFields'
import { createRichEmailContent, hasRichEmailContent, plainTextToEmailHtml, type RichEmailContent } from '@/lib/richEmailContent'
import { supabase } from '@/lib/supabase'
import type { StaffAccount } from '@/lib/staffAccounts'
import type { CleaningFrequency, PremisesType, TimePreference } from '@/lib/types'


type WorkspaceData = {
  commissionSources: { id: string; name: string; agentId: string; active: boolean }[]
  premisesOptions: PremisesOption[]
  opportunities: CrmOpportunity[]
  templates: CrmEmailTemplate[]
  templateDocuments: CrmTemplateDocument[]
  agents: CrmAgentOption[]
  senders: CrmSenderOption[]
  defaultCity: CrmServiceRegion | null
  actor: StaffAccount
}

type Status = { type: 'success' | 'error'; message: string } | null

const sourceOptions = [
  ['manual', 'Manual entry'],
  ['telemarketing_partner', 'Telemarketing partner'],
  ['purchased_lead', 'Purchased lead'],
  ['cold_outreach', 'Cold outreach'],
] as const

const basisOptions = [
  ['enquiry', 'Client enquiry'],
  ['purchased_lead', 'Purchased lead provider'],
  ['existing_relationship', 'Existing business relationship'],
  ['inferred_business_interest', 'Relevant published business contact'],
] as const

const stageOptions = ['new', 'contacted', 'inspection', 'quoting', 'proposal_sent', 'won', 'lost', 'cancelled']

const premisesOptions: Array<[PremisesType, string]> = [
  ['office', 'Office / workplace'],
  ['medical', 'Medical / healthcare'],
  ['industrial', 'Industrial'],
  ['childcare', 'Childcare'],
  ['retail', 'Retail'],
  ['gym', 'Gym / fitness'],
  ['warehouse', 'Warehouse'],
  ['function_centre', 'Function centre'],
  ['sports_facility', 'Sports facility'],
  ['other', 'Other'],
]

const frequencyOptions: Array<[CleaningFrequency, string]> = [
  ['daily', '5 days per week'],
  ['7x_week', '7 days per week'],
  ['3x_week', '3× weekly'],
  ['2x_week', '2× weekly'],
  ['weekly', 'Weekly'],
  ['fortnightly', 'Fortnightly'],
  ['monthly', 'Monthly'],
]

const timeOptions: Array<[TimePreference, string]> = [
  ['business_hours', 'Business hours'],
  ['after_hours', 'After hours'],
  ['weekend', 'Weekend'],
]

function emptyLeadDraft(city: CrmServiceRegion | '' = '') {
  return {
    premisesType: '', premisesTypeOther: '', businessName: '', firstName: '', lastName: '', email: '', phone: '', address: '', suburb: '', postcode: '',
    cleaningFrequency: '', cleaningTimePreference: 'after_hours',
    city, sourceType: 'manual', sourceProvider: '', sourceReference: '',
    contactBasis: 'enquiry', sourceExplanation: '', assignedStaffId: '', notes: '',
  }
}

function emptyTemplateDraft(actorRole: string) {
  return {
    id: '', name: '', description: '', category: 'outreach', purpose: 'marketing', followUpDays: null as number | null, followUpNote: '',
    visibility: actorRole === 'agent' ? 'personal' : 'shared',
    status: actorRole === 'agent' ? 'draft' : 'published', subject: '', body: '', bodyHtml: '', bodyDocument: null as Record<string, unknown> | null,
    attachmentIds: [] as string[],
  }
}

type ClientEmailPreview = {
  subject: string
  from?: string
  to?: string
  cc?: string
  html: string
  previewFingerprint?: string
  attachments?: { filename: string; url: string }[]
  warnings?: string[]
  history?: boolean
}

function dateLabel(value: string | null | undefined) {
  if (!value) return 'Not set'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString('en-AU', { dateStyle: 'medium', timeStyle: 'short' })
}

function inspectionDateLabel(scheduledFor: string, endsAt: string, city: CrmOpportunity['city']) {
  const start = new Date(scheduledFor)
  const end = new Date(endsAt)
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return scheduledFor
  const timeZone = city === 'brisbane' ? 'Australia/Brisbane' : city === 'sydney' ? 'Australia/Sydney' : 'Australia/Melbourne'
  const date = start.toLocaleDateString('en-AU', {
    timeZone,
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  })
  const timeOptions: Intl.DateTimeFormatOptions = { timeZone, hour: 'numeric', minute: '2-digit' }
  return `${date}, ${start.toLocaleTimeString('en-AU', timeOptions)}-${end.toLocaleTimeString('en-AU', timeOptions)}`
}

function melbourneToday() {
  const parts = new Intl.DateTimeFormat('en-AU', {
    timeZone: 'Australia/Melbourne', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date())
  const value = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${value.year}-${value.month}-${value.day}`
}

function addDays(dateString: string, days: number) {
  const [year, month, day] = dateString.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day + days))
  return date.toISOString().slice(0, 10)
}

function emptyAppointmentDraft(assignedStaffId = '', preferences: { frequency?: unknown; timePreference?: unknown } = {}) {
  return {
    preferredDate: addDays(melbourneToday(), 1),
    startTime: '09:00',
    durationMinutes: '60',
    assignedStaffId,
    premisesType: 'office' as PremisesType,
    ...resolveCrmCleaningPreferences(preferences),
  }
}

export default function ClientCrmWorkspace({
  portal = 'admin',
  initialOpportunityId = '',
  showSitesLink = false,
}: {
  portal?: 'admin' | 'agent'
  initialOpportunityId?: string
  showSitesLink?: boolean
}) {
  const [data, setData] = useState<WorkspaceData | null>(null)
  const [selectedLeadId, setSelectedLeadId] = useState('')
  const [view, setView] = useState<'pipeline' | 'new' | 'templates'>('pipeline')
  const [leadDraft, setLeadDraft] = useState(() => emptyLeadDraft())
  const [templateDraft, setTemplateDraft] = useState(() => emptyTemplateDraft('owner'))
  const [followUpQuoteSendId, setFollowUpQuoteSendId] = useState('')
  const [quoteAttachmentSendId, setQuoteAttachmentSendId] = useState('')
  const [quoteArchive, setQuoteArchive] = useState<{subject:string;html:string;from?:string;to?:string;cc?:string;document:boolean} | null>(null)
  const [followUpToId, setFollowUpToId] = useState('')
  const [compose, setCompose] = useState({ senderStaffId: '', templateId: '', subject: '', body: '', bodyHtml: '', bodyDocument: null as Record<string, unknown> | null })
  const [emailFollowUp, setEmailFollowUp] = useState({ enabled: false, at: '', note: '' })
  const [composeEditorKey, setComposeEditorKey] = useState(0)
  const [templateEditorKey, setTemplateEditorKey] = useState(0)
  const [smsPermissionConfirmed, setSmsPermissionConfirmed] = useState(false)
  const [emailPreview, setEmailPreview] = useState<ClientEmailPreview | null>(null)
  const [leadEdit, setLeadEdit] = useState({ stage: 'new', notes: '', nextFollowUpAt: '', assignedStaffId: '', contactBasis: '', sourceProvider: '', sourceExplanation: '' })
  const [profileEdit, setProfileEdit] = useState({ premisesType: '', premisesTypeOther: '', businessName: '', firstName: '', lastName: '', positionTitle: '', email: '', phone: '', siteName: '', address: '', suburb: '', postcode: '' })
  const [profileEditing, setProfileEditing] = useState(false)
  const [appointmentOpen, setAppointmentOpen] = useState(false)
  const [appointmentDraft, setAppointmentDraft] = useState(emptyAppointmentDraft)
  const [noteDraft, setNoteDraft] = useState('')
  const [noteHistory, setNoteHistory] = useState<CrmOpportunity['internalNotes']>([])
  const [activityTab, setActivityTab] = useState<CrmActivityTab>('all')
  const [activityLimit, setActivityLimit] = useState(10)
  const [olderActivityLoading, setOlderActivityLoading] = useState(false)
  const [notesCursor, setNotesCursor] = useState<string | null>(null)
  const activeNotesOpportunityId = useRef('')
  const [wonOpen, setWonOpen] = useState(false)
  const [wonDraft, setWonDraft] = useState({ quoteId: '', acceptanceDate: melbourneToday(), acceptanceMethod: 'email', acceptanceNote: '' })
  const [status, setStatus] = useState<Status>(null)
  const [busy, setBusy] = useState('')
  const [search, setSearch] = useState('')
  const [leadSourceFilter, setLeadSourceFilter] = useState('all')
  const [leadStageFilter, setLeadStageFilter] = useState<CrmLeadStageFilter>('all')
  const [leadSort, setLeadSort] = useState<CrmLeadSort>('updated')
  useEffect(() => {
    if (!data?.actor.id) return
    try { setLeadSort(parseCrmLeadSort(localStorage.getItem(crmLeadSortKey(data.actor.id)))) }
    catch { setLeadSort('updated') }
    try { setLeadStageFilter(parseCrmLeadStageFilter(localStorage.getItem(crmLeadStageFilterKey(data.actor.id)))) }
    catch { setLeadStageFilter('all') }
  }, [data?.actor.id])
  function changeLeadStageFilter(value: string) {
    const stage = parseCrmLeadStageFilter(value)
    setLeadStageFilter(stage)
    if (data?.actor.id) {
      try { localStorage.setItem(crmLeadStageFilterKey(data.actor.id), stage) } catch { /* Filtering still works when storage is unavailable. */ }
    }
  }
  function changeLeadSort(value: string) {
    const sort = parseCrmLeadSort(value)
    setLeadSort(sort)
    if (data?.actor.id) {
      try { localStorage.setItem(crmLeadSortKey(data.actor.id), sort) } catch { /* Sorting still works when storage is unavailable. */ }
    }
  }

  const workspaceRead = useRef<Promise<void> | null>(null)
  const historyRequest = useRef<AbortController | null>(null)
  const templateDocumentInput = useRef<HTMLInputElement | null>(null)
  useEffect(() => () => { historyRequest.current?.abort() }, [selectedLeadId])
  async function viewSentEmail(opportunityId: string, emailId: string) {
    if (historyRequest.current && !historyRequest.current.signal.aborted) return
    const controller = new AbortController()
    historyRequest.current = controller
    setBusy(`history:${emailId}`)
    try {
      const response = await fetch(`/api/admin/client-crm?opportunity=${encodeURIComponent(opportunityId)}&emailId=${encodeURIComponent(emailId)}`, { cache: 'no-store', signal: controller.signal })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Unable to load saved email.')
      if (!controller.signal.aborted) setEmailPreview(result.email)
    } catch (error) { if (!controller.signal.aborted) setStatus({ type: 'error', message: error instanceof Error ? error.message : 'Unable to load saved email.' }) }
    finally { if (historyRequest.current === controller) { historyRequest.current = null; setBusy('') } }
  }

  async function loadWorkspace(preferredLeadId?: string) {
    // Serialise event/mutation reloads so an older read cannot win after a save.
    while (workspaceRead.current) await workspaceRead.current.catch(() => undefined)
    const pending = readWorkspace(preferredLeadId)
    workspaceRead.current = pending
    try { await pending } finally { if (workspaceRead.current === pending) workspaceRead.current = null }
  }

  async function readWorkspace(preferredLeadId?: string) {
    const response = await fetch(`/api/admin/client-crm?opportunity=${encodeURIComponent(preferredLeadId || selectedLeadId || initialOpportunityId)}`, { cache: 'no-store' })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error || 'Unable to load the Client CRM.')
    const next = result as WorkspaceData
    setData(next)
    setLeadDraft((current) => current.city ? current : { ...current, city: next.defaultCity ?? '' })
    setTemplateDraft((current) => current.id || current.name ? current : emptyTemplateDraft(next.actor.role))
    const requestedLeadId = preferredLeadId || selectedLeadId || initialOpportunityId
    const nextLeadId = next.opportunities.some((opportunity) => opportunity.id === requestedLeadId)
      ? requestedLeadId
      : next.opportunities[0]?.id || ''
    setSelectedLeadId(current => current && current !== selectedLeadId && !preferredLeadId ? current : nextLeadId)
  }

  useEffect(() => {
    loadWorkspace().catch((error) => setStatus({ type: 'error', message: error instanceof Error ? error.message : 'Unable to load the Client CRM.' }))
    // The first load is intentionally isolated from selection changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    activeNotesOpportunityId.current = selectedLeadId
    setNoteHistory([])
    setNotesCursor(null)
    setActivityTab('all')
    setActivityLimit(10)
    if (!selectedLeadId) {
      setNoteHistory([])
      setNotesCursor(null)
      return
    }
    loadNotes(selectedLeadId).catch((error) => setStatus({ type: 'error', message: error instanceof Error ? error.message : 'Unable to load internal notes.' }))
    // Notes are loaded independently so long histories do not crowd other clients out of the workspace response.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLeadId])

  const selectedLead = data?.opportunities.find((lead) => lead.id === selectedLeadId) ?? null
  const attachableQuotes = (selectedLead?.quoteSends ?? []).filter(send => send.hasDocument && send.recipient.trim().toLowerCase() === selectedLead?.email.trim().toLowerCase() && (!followUpQuoteSendId || send.id === followUpQuoteSendId))
  const activityEntries = crmActivity(noteHistory, selectedLead?.communications ?? [], activityTab, notesCursor, selectedLead?.quotes ?? [], selectedLead?.quoteSends ?? [])
  const filteredLeads = useMemo(() => filterSortCrmLeads(data?.opportunities ?? [], search, leadSort, leadStageFilter, leadSourceFilter), [data?.opportunities, search, leadSort, leadStageFilter, leadSourceFilter])

  useEffect(() => {
    if (!selectedLead) return
    setLeadEdit({
      stage: selectedLead.stage || 'new',
      notes: selectedLead.notes || '',
      nextFollowUpAt: followUpInput(selectedLead.nextFollowUpAt),
      assignedStaffId: selectedLead.assignedStaffId || '',
      contactBasis: selectedLead.contactBasis || '',
      sourceProvider: selectedLead.sourceProvider || '',
      sourceExplanation: selectedLead.sourceExplanation || '',
    })
    setProfileEdit({
      premisesType: selectedLead.premisesType || '', premisesTypeOther: selectedLead.premisesTypeOther || '',
      businessName: selectedLead.businessName,
      firstName: selectedLead.firstName,
      lastName: selectedLead.lastName,
      positionTitle: selectedLead.positionTitle,
      email: selectedLead.email,
      phone: selectedLead.phone,
      siteName: selectedLead.siteName,
      address: selectedLead.address,
      suburb: selectedLead.suburb,
      postcode: selectedLead.postcode,
    })
    setProfileEditing(false)
    setNoteDraft('')
    setAppointmentOpen(false)
    setAppointmentDraft(emptyAppointmentDraft(
      resolveDefaultInspectionStaffId(
        data?.actor.id ?? '',
        selectedLead.assignedStaffId,
        data?.agents.map((agent) => agent.id) ?? [],
      ),
      { frequency: selectedLead.cleaningFrequency, timePreference: selectedLead.cleaningTimePreference },
    ))
    const defaultSenderId = resolveDefaultCrmSenderId(
      data?.actor.id ?? '',
      selectedLead.assignedStaffId,
      data?.senders.map((sender) => sender.id) ?? [],
    )
    setEmailFollowUp({ enabled: false, at: '', note: '' })
    setFollowUpToId('')
    setQuoteAttachmentSendId('')
    setFollowUpQuoteSendId('')
    setQuoteArchive(null)
    setSmsPermissionConfirmed(false)
    setCompose({ senderStaffId: defaultSenderId, templateId: '', subject: '', body: '', bodyHtml: '', bodyDocument: null })
    setComposeEditorKey((current) => current + 1)
    setEmailPreview(null)
    setWonOpen(false)
    setWonDraft({
      quoteId: selectedLead.quotes.find((quote) => quote.hasFinalDocument)?.id ?? selectedLead.quotes[0]?.id ?? '',
      acceptanceDate: melbourneToday(),
      acceptanceMethod: 'email',
      acceptanceNote: '',
    })
    // Preserve unsaved fields when reminder metadata refreshes the same selection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLeadId])

  async function post(body: Record<string, unknown>) {
    const response = await fetch('/api/admin/client-crm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error || 'Unable to complete this action.')
    return result
  }

  async function loadNotes(opportunityId: string, before?: string) {
    const params = new URLSearchParams({ notesFor: opportunityId })
    if (before) params.set('before', before)
    const response = await fetch(`/api/admin/client-crm?${params.toString()}`, { cache: 'no-store' })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error || 'Unable to load internal notes.')
    if (activeNotesOpportunityId.current !== opportunityId) return
    setNoteHistory((current) => before ? [...current, ...(result.notes ?? [])] : (result.notes ?? []))
    setNotesCursor(typeof result.nextCursor === 'string' && result.nextCursor ? result.nextCursor : null)
  }

  function startEmailFollowUp(emailId: string) {
    const original = selectedLead?.communications.find((item) => item.id === emailId && item.status === 'sent')
    if (!original) return
    const template = data?.templates.find((item) => item.id === CRM_FOLLOW_UP_TEMPLATE_ID && item.status === 'published')
    setFollowUpQuoteSendId('')
    setQuoteAttachmentSendId('')
    setFollowUpToId(original.id)
    setCompose((current) => ({ ...current, templateId: template?.id || '', subject: crmFollowUpSubject(original.subject),
      body: template?.body || 'Hi <<first_name>>,\n\nDid you receive my earlier email below? Please let me know if you have any questions or would like to discuss your cleaning requirements.',
      bodyHtml: template?.bodyHtml || '', bodyDocument: template?.bodyDocument || null }))
    setEmailFollowUp({ enabled: template?.followUpDays != null, at: businessDayFollowUp(template?.followUpDays ?? 2), note: template?.followUpNote || 'Follow up outreach email' })
    setComposeEditorKey((current) => current + 1)
    setEmailPreview(null)
    document.getElementById('crm-email-composer')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  async function viewQuoteArchive(sendId: string, document: boolean) {
    if (!selectedLead || historyRequest.current) return
    const controller = new AbortController()
    historyRequest.current = controller
    setBusy(`quote-history:${sendId}`)
    try {
      const params = new URLSearchParams({ opportunity: selectedLead.id, quoteSendId: sendId, document: document ? '1' : '0' })
      const response = await fetch(`/api/admin/client-crm?${params}`, { cache: 'no-store', signal: controller.signal })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Unable to load quote history.')
      if (!controller.signal.aborted) setQuoteArchive({ ...result.email, document })
    } catch (error) { if (!controller.signal.aborted) setStatus({ type: 'error', message: error instanceof Error ? error.message : 'Unable to load quote history.' }) }
    finally { if (historyRequest.current === controller) { historyRequest.current = null; setBusy('') } }
  }

  function startQuoteFollowUp(sendId: string) {
    const original = selectedLead?.quoteSends?.find(send => send.id === sendId)
    if (!original) return
    setFollowUpToId('')
    setFollowUpQuoteSendId(sendId)
    setQuoteAttachmentSendId('')
    setCompose(current => ({ ...current, templateId: '', subject: crmFollowUpSubject(original.subject),
      body: 'Hi <<first_name>>,\n\nI am following up on our cleaning quote. Have you had a chance to review it? Please let me know if you have any questions or would like to discuss the next steps.', bodyHtml: '', bodyDocument: null }))
    setEmailFollowUp({ enabled: true, at: businessDayFollowUp(2), note: `Follow up quote ${original.quoteRef}` })
    setComposeEditorKey(current => current + 1)
    setEmailPreview(null)
    document.getElementById('crm-email-composer')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  }

  function quoteHistoryHref(quoteRef: string) {
    const path = portal === 'agent' && data?.actor.availabilityAssigneeId
      ? `/availability/quotes/${encodeURIComponent(data.actor.availabilityAssigneeId)}/${encodeURIComponent(quoteRef)}`
      : `/admin/quotes/${encodeURIComponent(quoteRef)}`
    return `${path}?opportunity=${encodeURIComponent(selectedLeadId)}`
  }

  function chooseTemplate(templateId: string) {
    setSmsPermissionConfirmed(false)
    const template = data?.templates.find((item) => item.id === templateId)
    if (!template || !selectedLead) {
      setEmailFollowUp({ enabled: false, at: '', note: '' })
      setCompose((current) => ({ ...current, templateId: '', subject: '', body: '', bodyHtml: '', bodyDocument: null }))
      setComposeEditorKey((current) => current + 1)
      setEmailPreview(null)
      return
    }
    setEmailFollowUp({ enabled: template.followUpDays !== null, at: businessDayFollowUp(template.followUpDays ?? 2), note: template.followUpNote || 'Follow up outreach email' })
    setCompose((current) => ({
      ...current,
      templateId,
      subject: (followUpToId || followUpQuoteSendId) ? current.subject : template.subject,
      body: template.body,
      bodyHtml: template.bodyHtml || plainTextToEmailHtml(template.body),
      bodyDocument: template.bodyDocument,
    }))
    setComposeEditorKey((current) => current + 1)
    setEmailPreview(null)
  }

  async function createLead(event: React.FormEvent) {
    event.preventDefault()
    setBusy('lead')
    setStatus(null)
    try {
      const result = await post({ action: 'opportunity.create', ...leadDraft })
      setLeadDraft(emptyLeadDraft(data?.defaultCity ?? ''))
      setView('pipeline')
      await loadWorkspace(result.result?.id)
      setStatus({ type: 'success', message: data?.actor.role === 'agent' ? 'Opportunity created and assigned to you for your state.' : 'Opportunity created and assigned using the selected agent or postcode coverage.' })
    } catch (error) {
      setStatus({ type: 'error', message: error instanceof Error ? error.message : 'Unable to create the opportunity.' })
    } finally {
      setBusy('')
    }
  }

  useEffect(() => {
    const refresh = () => { if (document.visibilityState === 'visible') void loadWorkspace().catch(error => setStatus({ type: 'error', message: error instanceof Error ? error.message : 'Unable to refresh CRM.' })) }
    window.addEventListener('crm-followup-updated', refresh)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.removeEventListener('crm-followup-updated', refresh)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
    // Refresh the selected record after dashboard reminder actions.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedLeadId])

  async function updateLead() {
    if (!selectedLead) return
    setBusy('lead-update')
    setStatus(null)
    let workflowSaved = false
    try {
      const { assignedStaffId, ...workflowFields } = leadEdit
      await post({
        action: 'opportunity.update',
        id: selectedLead.id,
        ...workflowFields,
        nextFollowUpAt: followUpIso(leadEdit.nextFollowUpAt),
        expectedNextFollowUpAt: selectedLead.nextFollowUpAt,
        ...(data?.actor.role === 'owner' || data?.actor.role === 'manager' ? { assignedStaffId } : {}),
      })
      workflowSaved = true
      if (leadEdit.stage === 'quoting' && selectedLead.quotes.length === 0) {
        if (!globalThis.crypto?.randomUUID) throw new Error('Unable to create a secure quote request. Refresh the page and try again.')
        const created = await post({
          action: 'quote.create',
          opportunityId: selectedLead.id,
          idempotencyKey: crypto.randomUUID(),
        })
        const quoteRef = String(created.result?.quoteRef ?? '')
        if (!quoteRef) throw new Error('The quote was created without a reference. Reload the client record before trying again.')
        const quotePath = portal === 'agent' && data?.actor.availabilityAssigneeId
          ? `/availability/quotes/${encodeURIComponent(data.actor.availabilityAssigneeId)}/${encodeURIComponent(quoteRef)}?opportunity=${encodeURIComponent(selectedLead.id)}`
          : `/admin/quotes/${encodeURIComponent(quoteRef)}?opportunity=${encodeURIComponent(selectedLead.id)}`
        globalThis.location.assign(quotePath)
        return
      }
      await loadWorkspace(selectedLead.id)
      setStatus({ type: 'success', message: 'Opportunity workflow updated.' })
    } catch (error) {
      if (workflowSaved) await loadWorkspace(selectedLead.id).catch(() => undefined)
      setStatus({ type: 'error', message: error instanceof Error ? error.message : 'Unable to update the opportunity.' })
    } finally {
      setBusy('')
    }
  }

  async function createQuote() {
    if (!selectedLead) return
    if (!globalThis.crypto?.randomUUID) {
      setStatus({ type: 'error', message: 'Unable to create a secure quote request. Refresh the page and try again.' })
      return
    }
    setBusy('quote-create')
    setStatus(null)
    try {
      const created = await post({
        action: 'quote.create',
        opportunityId: selectedLead.id,
        idempotencyKey: crypto.randomUUID(),
      })
      const quoteRef = String(created.result?.quoteRef ?? '')
      if (!quoteRef) throw new Error('The quote was created without a reference. Reload the client record before trying again.')
      const quotePath = portal === 'agent' && data?.actor.availabilityAssigneeId
        ? `/availability/quotes/${encodeURIComponent(data.actor.availabilityAssigneeId)}/${encodeURIComponent(quoteRef)}?opportunity=${encodeURIComponent(selectedLead.id)}`
        : `/admin/quotes/${encodeURIComponent(quoteRef)}?opportunity=${encodeURIComponent(selectedLead.id)}`
      globalThis.location.assign(quotePath)
    } catch (error) {
      setStatus({ type: 'error', message: error instanceof Error ? error.message : 'Unable to create the quote.' })
    } finally {
      setBusy('')
    }
  }

  async function saveProfile() {
    if (!selectedLead) return
    setBusy('profile-update')
    setStatus(null)
    try {
      const result = await post({
        action: 'client-record.update',
        opportunityId: selectedLead.id,
        city: selectedLead.city,
        expectedOpportunityUpdatedAt: selectedLead.updatedAt,
        expectedOrganisationUpdatedAt: selectedLead.organisationUpdatedAt,
        expectedContactUpdatedAt: selectedLead.contactUpdatedAt,
        expectedSiteUpdatedAt: selectedLead.siteUpdatedAt,
        ...profileEdit,
      })
      await loadWorkspace(String(result.result?.id || selectedLead.id))
      setProfileEditing(false)
      setStatus({ type: 'success', message: 'Business, contact, and site details updated.' })
    } catch (error) {
      setStatus({ type: 'error', message: error instanceof Error ? error.message : 'Unable to update the client details.' })
    } finally {
      setBusy('')
    }
  }

  async function createAppointment() {
    if (!selectedLead || !appointmentDraft.assignedStaffId || !appointmentDraft.startTime || !globalThis.crypto?.randomUUID) return
    setBusy('appointment')
    setStatus(null)
    try {
      const result = await post({
        action: 'inspection.create',
        opportunityId: selectedLead.id,
        preferredDate: appointmentDraft.preferredDate,
        startTime: appointmentDraft.startTime,
        durationMinutes: Number(appointmentDraft.durationMinutes),
        assignedStaffId: appointmentDraft.assignedStaffId,
        premisesType: appointmentDraft.premisesType,
        frequency: appointmentDraft.frequency,
        timePreference: appointmentDraft.timePreference,
        idempotencyKey: crypto.randomUUID(),
      })
      await loadWorkspace(selectedLead.id)
      setAppointmentOpen(false)
      setStatus({
        type: 'success',
        message: `Inspection appointment ${result.result?.bookingRef ?? ''} created and added to the schedule.`,
      })
    } catch (error) {
      setStatus({ type: 'error', message: error instanceof Error ? error.message : 'Unable to create the appointment.' })
    } finally {
      setBusy('')
    }
  }

  async function addNote() {
    if (!selectedLead || !noteDraft.trim() || !globalThis.crypto?.randomUUID) return
    setBusy('note-add')
    setStatus(null)
    try {
      await post({
        action: 'opportunity-note.add',
        opportunityId: selectedLead.id,
        body: noteDraft,
        idempotencyKey: crypto.randomUUID(),
      })
      setNoteDraft('')
      await loadNotes(selectedLead.id)
      setStatus({ type: 'success', message: 'Internal CRM note added.' })
    } catch (error) {
      setStatus({ type: 'error', message: error instanceof Error ? error.message : 'Unable to add the note.' })
    } finally {
      setBusy('')
    }
  }

  async function closeWon() {
    if (!selectedLead) return
    setBusy('close-won')
    setStatus(null)
    try {
      const result = await post({
        action: 'opportunity.close-won',
        opportunityId: selectedLead.id,
        expectedUpdatedAt: selectedLead.updatedAt,
        ...wonDraft,
      })
      await loadWorkspace(selectedLead.id)
      setWonOpen(false)
      setStatus({ type: 'success', message: 'Opportunity closed as won and a draft contract product was created.' })
      const productId = result.result?.productId
      if (productId) {
        window.location.assign(portal === 'agent' && data?.actor.availabilityAssigneeId
          ? `/availability/products/${encodeURIComponent(data.actor.availabilityAssigneeId)}?product=${encodeURIComponent(productId)}`
          : `/admin/products?product=${encodeURIComponent(productId)}`)
      }
    } catch (error) {
      setStatus({ type: 'error', message: error instanceof Error ? error.message : 'Unable to close this opportunity as won.' })
    } finally {
      setBusy('')
    }
  }

  function composePayload() {
    if (!selectedLead) return null
    return {
      opportunityId: selectedLead.id,
      followUpToId: followUpToId || null,
      followUpQuoteSendId: followUpQuoteSendId || null,
      quoteAttachmentSendId: quoteAttachmentSendId || null,
      smsPermissionConfirmed,
      senderStaffId: compose.senderStaffId,
      templateId: compose.templateId || null,
      subject: compose.subject,
      body: compose.body,
      bodyHtml: compose.bodyHtml,
      bodyDocument: compose.bodyDocument,
    }
  }

  async function previewEmail() {
    const payload = composePayload()
    if (!payload) return
    setBusy('email-preview')
    setStatus(null)
    try {
      const result = await post({ action: 'email.preview', ...payload })
      setEmailPreview(result.result as ClientEmailPreview)
    } catch (error) {
      setStatus({ type: 'error', message: error instanceof Error ? error.message : 'Unable to preview the email.' })
    } finally {
      setBusy('')
    }
  }

  async function sendEmail() {
    if (!selectedLead || !globalThis.crypto?.randomUUID) return
    const payload = composePayload()
    if (!payload || !emailPreview?.previewFingerprint) return
    if (emailFollowUp.enabled && !emailFollowUp.at) { setStatus({ type: 'error', message: 'Choose a follow-up time.' }); return }
    setBusy('email')
    setStatus(null)
    try {
      await post({
        action: 'email.send',
        ...payload,
        followUpAt: emailFollowUp.enabled ? followUpIso(emailFollowUp.at) : null,
        followUpNote: emailFollowUp.note,
        previewFingerprint: emailPreview.previewFingerprint,
        idempotencyKey: crypto.randomUUID(),
      })
      setEmailPreview(null)
      setSmsPermissionConfirmed(false)
      setFollowUpToId('')
      setFollowUpQuoteSendId('')
      setQuoteAttachmentSendId('')
      setQuoteArchive(null)
      setCompose((current) => ({ ...current, templateId: '', subject: '', body: '', bodyHtml: '', bodyDocument: null }))
      setComposeEditorKey((current) => current + 1)
      await loadWorkspace(selectedLead.id)
      setStatus({ type: 'success', message: 'Email accepted by the provider and recorded in the opportunity history.' })
    } catch (error) {
      setStatus({ type: 'error', message: error instanceof Error ? error.message : 'Unable to send the email.' })
    } finally {
      setBusy('')
    }
  }

  function editTemplate(template: CrmEmailTemplate) {
    setTemplateDraft({
      followUpDays: template.followUpDays,
      followUpNote: template.followUpNote,
      id: template.id,
      name: template.name,
      description: template.description,
      category: template.category,
      purpose: template.purpose,
      visibility: template.visibility,
      status: template.status,
      subject: template.subject,
      body: template.body,
      bodyHtml: template.bodyHtml || plainTextToEmailHtml(template.body),
      bodyDocument: template.bodyDocument,
      attachmentIds: template.attachments.map((attachment) => attachment.id),
    })
    setTemplateEditorKey((current) => current + 1)
    setView('templates')
  }

  async function saveTemplate(event: React.FormEvent) {
    event.preventDefault()
    setBusy('template')
    setStatus(null)
    try {
      await post({ action: 'template.save', ...templateDraft })
      setTemplateDraft(emptyTemplateDraft(data?.actor.role ?? 'agent'))
      setTemplateEditorKey((current) => current + 1)
      await loadWorkspace(selectedLeadId)
      setStatus({ type: 'success', message: 'Email template saved with a new audit version.' })
    } catch (error) {
      setStatus({ type: 'error', message: error instanceof Error ? error.message : 'Unable to save the template.' })
    } finally {
      setBusy('')
    }
  }

  function toggleTemplateDocument(documentId: string) {
    setTemplateDraft((current) => {
      if (current.attachmentIds.includes(documentId)) {
        return { ...current, attachmentIds: current.attachmentIds.filter((id) => id !== documentId) }
      }
      const selected = data?.templateDocuments.filter((document) => [...current.attachmentIds, documentId].includes(document.id)) ?? []
      if (selected.length > 3) {
        setStatus({ type: 'error', message: 'A template can include up to three PDF attachments.' })
        return current
      }
      if (selected.reduce((total, document) => total + document.sizeBytes, 0) > 20 * 1024 * 1024) {
        setStatus({ type: 'error', message: 'Automatic template attachments must total 20 MB or less.' })
        return current
      }
      setStatus(null)
      return { ...current, attachmentIds: [...current.attachmentIds, documentId] }
    })
  }

  async function uploadTemplateDocument(file: File) {
    if (!data || (data.actor.role !== 'owner' && data.actor.role !== 'manager')) return
    if (file.type !== 'application/pdf' || !/\.pdf$/i.test(file.name) || file.size < 1 || file.size > 10 * 1024 * 1024) {
      setStatus({ type: 'error', message: 'Choose a PDF no larger than 10 MB.' })
      return
    }
    const selectedDocuments = data.templateDocuments.filter((document) => templateDraft.attachmentIds.includes(document.id))
    if (selectedDocuments.length >= 3) {
      setStatus({ type: 'error', message: 'Remove an attachment before uploading another PDF for this template.' })
      return
    }
    if (selectedDocuments.reduce((total, document) => total + document.sizeBytes, 0) + file.size > 20 * 1024 * 1024) {
      setStatus({ type: 'error', message: 'Remove an attachment so the selected PDFs total 20 MB or less.' })
      return
    }
    setBusy('template-document')
    setStatus(null)
    try {
      const created = await post({
        action: 'template-document.upload.create',
        fileName: file.name,
        contentType: file.type,
        sizeBytes: file.size,
      })
      const upload = created.result as { documentId: string; bucket: string; path: string; token: string }
      const uploaded = await supabase.storage.from(upload.bucket).uploadToSignedUrl(upload.path, upload.token, file, {
        cacheControl: '3600',
        contentType: 'application/pdf',
        upsert: false,
      })
      if (uploaded.error) throw uploaded.error
      const finalized = await post({ action: 'template-document.upload.finalize', documentId: upload.documentId })
      const document = finalized.result as CrmTemplateDocument
      setTemplateDraft((current) => ({ ...current, attachmentIds: [...current.attachmentIds, document.id] }))
      await loadWorkspace(selectedLeadId)
      setStatus({ type: 'success', message: `${document.fileName} uploaded privately and selected for this template.` })
    } catch (error) {
      setStatus({ type: 'error', message: error instanceof Error ? error.message : 'Unable to upload the template document.' })
    } finally {
      setBusy('')
      if (templateDocumentInput.current) templateDocumentInput.current.value = ''
    }
  }

  if (!data) {
    return <div><AdminPageHeader title="Client CRM" description="Loading client records and outreach tools..." />{status ? <p className="rounded-xl border border-red-200 bg-red-50 p-4 text-red-700">{status.message}</p> : null}</div>
  }

  const canManageShared = data.actor.role === 'owner' || data.actor.role === 'manager'
  const selectedComposeTemplate = data.templates.find((template) => template.id === compose.templateId) ?? null
  const selectedSender = data.senders.find((sender) => sender.id === compose.senderStaffId) ?? null
  const signatureMissing = selectedSender ? getMissingCrmSignatureFields(selectedSender) : ['sender']
  const hasUnresolvedEmail = selectedLead?.hasContactUnresolvedEmail ?? false
  const canPrepareEmail = Boolean(selectedLead && selectedSender && signatureMissing.length === 0 && compose.subject.trim() && hasRichEmailContent({ html: compose.bodyHtml, text: compose.body }))
  const canSend = Boolean(canPrepareEmail && !selectedLead?.suppressed && !hasUnresolvedEmail && emailPreview?.previewFingerprint)
  const appointmentAgents = data.agents.filter((agent) => agent.availabilityAssigneeId)
  const selectedAppointmentAgent = appointmentAgents.find((agent) => agent.id === appointmentDraft.assignedStaffId) ?? null
  const appointmentRecordReady = Boolean(
    selectedLead?.contactId
    && selectedLead.city,
  )
  const profileHasUnsavedChanges = Boolean(selectedLead && (
    profileEdit.premisesType !== (selectedLead.premisesType || '')
    || profileEdit.premisesTypeOther !== (selectedLead.premisesTypeOther || '')
    || profileEdit.businessName !== selectedLead.businessName
    || profileEdit.firstName !== selectedLead.firstName
    || profileEdit.lastName !== selectedLead.lastName
    || profileEdit.positionTitle !== selectedLead.positionTitle
    || profileEdit.email !== selectedLead.email
    || profileEdit.phone !== selectedLead.phone
    || profileEdit.siteName !== selectedLead.siteName
    || profileEdit.address !== selectedLead.address
    || profileEdit.suburb !== selectedLead.suburb
    || profileEdit.postcode !== selectedLead.postcode
  ))

  return (
    <div>
      <AdminPageHeader
        title="Client CRM"
        description={portal === 'agent' ? 'Manage assigned opportunities, client follow-ups, quote history, and email activity.' : 'Capture enquiry intakes, assign regional agents, and keep each customer/site sales cycle connected to its full quote history.'}
        actions={<div className="flex flex-wrap gap-2"><button type="button" onClick={() => setView('pipeline')} className={`rounded-lg px-3 py-2 text-sm font-semibold ${view === 'pipeline' ? 'bg-teal-700 text-white' : 'border border-gray-200 bg-white text-gray-700'}`}>Pipeline</button><button type="button" onClick={() => setView('new')} className={`rounded-lg px-3 py-2 text-sm font-semibold ${view === 'new' ? 'bg-teal-700 text-white' : 'border border-gray-200 bg-white text-gray-700'}`}>New opportunity</button><button type="button" onClick={() => setView('templates')} className={`rounded-lg px-3 py-2 text-sm font-semibold ${view === 'templates' ? 'bg-teal-700 text-white' : 'border border-gray-200 bg-white text-gray-700'}`}>Templates</button>{showSitesLink ? <Link href="/admin/clients?view=sites" className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-semibold text-gray-700 hover:border-teal-300 hover:text-teal-700">Site details</Link> : null}</div>}
      />

      <ActionToast message={status?.message} tone={status?.type} onDismiss={() => setStatus(null)} />
      <ClientLeadCsvPanel reload={() => loadWorkspace()} />
      {view === 'templates' && data && data.actor.role !== 'agent' ? <CrmPremisesSettings options={data.premisesOptions} reload={() => loadWorkspace()} /> : null}
      {view === 'new' ? <form onSubmit={createLead} className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
        <h2 className="text-lg font-bold text-gray-900">Create an opportunity</h2>
        <p className="mt-1 text-sm text-gray-600">One opportunity represents one customer/site sales cycle. Agents can create records within their assigned state; postcode coverage suggests the agent for owner or manager entries. An existing active opportunity for the same customer and site is reused by online quotes and cannot be duplicated manually.</p>
        <div className="mt-4 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
          <PremisesTypeField value={leadDraft.premisesType} other={leadDraft.premisesTypeOther} options={data?.premisesOptions ?? []} onChange={(premisesType, premisesTypeOther) => setLeadDraft({ ...leadDraft, premisesType, premisesTypeOther })} />
          <label className="text-sm font-medium text-gray-700">Business name (optional)<input value={leadDraft.businessName} onChange={(event) => setLeadDraft({ ...leadDraft, businessName: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label>
          <label className="text-sm font-medium text-gray-700">First name<input required maxLength={100} autoComplete="given-name" value={leadDraft.firstName} onChange={(event) => setLeadDraft({ ...leadDraft, firstName: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label>
          <label className="text-sm font-medium text-gray-700">Last name (optional)<input maxLength={100} autoComplete="family-name" value={leadDraft.lastName} onChange={(event) => setLeadDraft({ ...leadDraft, lastName: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label>
          <label className="text-sm font-medium text-gray-700">Email<input required type="email" value={leadDraft.email} onChange={(event) => setLeadDraft({ ...leadDraft, email: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label>
          <label className="text-sm font-medium text-gray-700">Phone<input value={leadDraft.phone} onChange={(event) => setLeadDraft({ ...leadDraft, phone: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label>
          <label className="text-sm font-medium text-gray-700">Cleaning frequency (optional)<select value={leadDraft.cleaningFrequency} onChange={(event) => setLeadDraft({ ...leadDraft, cleaningFrequency: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5"><option value="">Not specified yet</option>{frequencyOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <label className="text-sm font-medium text-gray-700">Cleaning time preference<select value={leadDraft.cleaningTimePreference} onChange={(event) => setLeadDraft({ ...leadDraft, cleaningTimePreference: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5">{timeOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <label className="text-sm font-medium text-gray-700 lg:col-span-2">Site address<input value={leadDraft.address} onChange={(event) => setLeadDraft({ ...leadDraft, address: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label>
          <label className="text-sm font-medium text-gray-700">Service region<select required value={leadDraft.city} disabled={data.actor.role === 'agent'} onChange={(event) => setLeadDraft({ ...leadDraft, city: event.target.value as CrmServiceRegion, suburb: '', postcode: '' })} className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5"><option value="">Select service region</option><option value="melbourne">Melbourne / VIC</option><option value="sydney">Sydney / NSW</option><option value="brisbane">Queensland / QLD</option></select></label>
          <div className="md:col-span-2 lg:col-span-3"><LocalityAutocomplete key={leadDraft.city} city={leadDraft.city || undefined} suburb={leadDraft.suburb} postcode={leadDraft.postcode} onChange={(updates) => setLeadDraft({ ...leadDraft, suburb: updates.suburb, postcode: updates.postcode })} /></div>
          <label className="text-sm font-medium text-gray-700">Enquiry source<select aria-label="Enquiry source" value={leadDraft.sourceType} onChange={(event) => { const source = data?.commissionSources?.find(rule => `referral:${rule.id}` === event.target.value); setLeadDraft({ ...leadDraft, sourceType: event.target.value, sourceProvider: source?.name || '', assignedStaffId: source?.agentId || '' }) }} className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5">{sourceOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}{data?.commissionSources?.filter(rule => rule.active).map(rule => <option key={rule.id} value={`referral:${rule.id}`}>{rule.name}</option>)}</select></label>
          <label className="text-sm font-medium text-gray-700">Contact basis<select value={leadDraft.contactBasis} onChange={(event) => setLeadDraft({ ...leadDraft, contactBasis: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5">{basisOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
          <label className="text-sm font-medium text-gray-700">Provider or public source<input readOnly={leadDraft.sourceType.startsWith('referral:')} value={leadDraft.sourceProvider} onChange={(event) => setLeadDraft({ ...leadDraft, sourceProvider: event.target.value })} placeholder="Required for purchased/cold/telemarketing leads" className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label>
          <label className="text-sm font-medium text-gray-700">Provider reference<input value={leadDraft.sourceReference} onChange={(event) => setLeadDraft({ ...leadDraft, sourceReference: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label>
          {canManageShared ? <label className="text-sm font-medium text-gray-700">Assigned regional agent<select aria-label="Assigned regional agent" disabled={leadDraft.sourceType.startsWith('referral:')} value={leadDraft.assignedStaffId} onChange={(event) => setLeadDraft({ ...leadDraft, assignedStaffId: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5"><option value="">Automatic from postcode</option>{data.agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.displayName}</option>)}</select></label> : null}
          <label className="text-sm font-medium text-gray-700 md:col-span-2 lg:col-span-3">Source explanation override<textarea rows={2} value={leadDraft.sourceExplanation} onChange={(event) => setLeadDraft({ ...leadDraft, sourceExplanation: event.target.value })} placeholder="Leave blank to generate the disclosure from the source fields." className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label>
          <label className="text-sm font-medium text-gray-700 md:col-span-2 lg:col-span-3">Internal notes<textarea rows={3} value={leadDraft.notes} onChange={(event) => setLeadDraft({ ...leadDraft, notes: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label>
        </div>
        <button type="submit" disabled={busy === 'lead'} className="mt-4 rounded-lg bg-green-600 px-5 py-3 font-semibold text-white disabled:opacity-60">{busy === 'lead' ? 'Creating...' : 'Create opportunity'}</button>
      </form> : null}

      {view === 'templates' ? <div className="grid gap-5 lg:grid-cols-[minmax(0,0.8fr)_minmax(0,1.2fr)]">
        <section className="rounded-2xl border border-gray-200 bg-white p-4 shadow-sm"><h2 className="font-bold text-gray-900">Stored templates</h2><div className="mt-3 space-y-2">{data.templates.map((template) => <button key={template.id} type="button" onClick={() => editTemplate(template)} className="block w-full rounded-xl border border-gray-200 p-3 text-left hover:border-teal-300"><span className="font-semibold text-gray-900">{template.name}</span><span className="mt-1 block text-xs text-gray-500">{template.visibility} - {template.status} - version {template.currentVersion}{template.attachments.length ? ` - ${template.attachments.length} automatic attachment${template.attachments.length === 1 ? '' : 's'}` : ''}</span></button>)}</div></section>
        <form onSubmit={saveTemplate} className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm"><h2 className="font-bold text-gray-900">{templateDraft.id ? 'Edit template' : 'New template'}</h2><div className="mt-4 grid gap-4 md:grid-cols-2">
          <label className="text-sm font-medium text-gray-700">Name<input required value={templateDraft.name} onChange={(event) => setTemplateDraft({ ...templateDraft, name: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label>
          <div className="md:col-span-2 rounded-lg border p-3"><label><input type="checkbox" checked={templateDraft.followUpDays !== null} onChange={(e) => setTemplateDraft({ ...templateDraft, followUpDays: e.target.checked ? 2 : null })} /> Create follow-up after sending</label>{templateDraft.followUpDays !== null ? <div className="mt-2 flex flex-wrap gap-3"><label>Business days <input type="number" min={1} max={60} value={templateDraft.followUpDays} onChange={(e) => setTemplateDraft({ ...templateDraft, followUpDays: Number(e.target.value) })} className="w-20 border p-2" /></label><label>Suggested action <input maxLength={1000} value={templateDraft.followUpNote} onChange={(e) => setTemplateDraft({ ...templateDraft, followUpNote: e.target.value })} className="border p-2" /></label></div> : null}</div>
          <label className="text-sm font-medium text-gray-700">Description<input value={templateDraft.description} onChange={(event) => setTemplateDraft({ ...templateDraft, description: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label>
          <label className="text-sm font-medium text-gray-700">Purpose<span className="mt-1 block rounded-lg border border-gray-300 bg-gray-100 px-3 py-2.5 font-normal">Client outreach</span><span className="mt-1 block text-xs font-normal text-gray-500">All CRM-composer emails respect marketing unsubscribe preferences.</span></label>
          <label className="text-sm font-medium text-gray-700">Visibility<select disabled={!canManageShared} value={templateDraft.visibility} onChange={(event) => setTemplateDraft({ ...templateDraft, visibility: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 disabled:bg-gray-100"><option value="shared">Shared</option><option value="personal">Personal</option></select></label>
          <label className="text-sm font-medium text-gray-700">Status<select disabled={!canManageShared} value={templateDraft.status} onChange={(event) => setTemplateDraft({ ...templateDraft, status: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 disabled:bg-gray-100"><option value="draft">Draft</option><option value="published">Published</option><option value="archived">Archived</option></select></label>
          <label className="text-sm font-medium text-gray-700 md:col-span-2">Subject<input required value={templateDraft.subject} onChange={(event) => setTemplateDraft({ ...templateDraft, subject: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /><span className="mt-2 block"><EmailMergeFieldPicker fields={CLIENT_EMAIL_MERGE_FIELDS} onInsert={(token) => setTemplateDraft((current) => ({ ...current, subject: appendEmailMergeField(current.subject, token) }))} /></span></label>
          <div className="md:col-span-2"><RichEmailEditor value={createRichEmailContent({ document: templateDraft.bodyDocument, html: templateDraft.bodyHtml, text: templateDraft.body })} resetKey={`crm-template-${templateEditorKey}`} minHeight={300} mergeFields={CLIENT_EMAIL_MERGE_FIELDS} onChange={(message) => setTemplateDraft((current) => ({ ...current, body: message.text, bodyHtml: message.html, bodyDocument: message.document }))} /></div>
          <section className="md:col-span-2 rounded-xl border border-gray-200 bg-gray-50 p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div><h3 className="font-semibold text-gray-900">Automatic PDF attachments</h3><p className="mt-1 text-xs text-gray-600">Selected documents are attached automatically whenever this exact template version is used. The email preview lists every file before sending.</p></div>
              {canManageShared ? <div><input ref={templateDocumentInput} type="file" accept="application/pdf,.pdf" className="hidden" onChange={(event) => { const file = event.currentTarget.files?.[0]; if (file) void uploadTemplateDocument(file) }} /><button type="button" disabled={busy === 'template-document'} onClick={() => templateDocumentInput.current?.click()} className="rounded-lg border border-teal-700 bg-white px-3 py-2 text-sm font-semibold text-teal-800 disabled:opacity-60">{busy === 'template-document' ? 'Uploading...' : 'Upload PDF'}</button></div> : null}
            </div>
            <div className="mt-3 space-y-2">
              {data.templateDocuments.map((document) => <label key={document.id} className="flex cursor-pointer items-start gap-3 rounded-lg border border-gray-200 bg-white p-3 text-sm"><input type="checkbox" className="mt-0.5" checked={templateDraft.attachmentIds.includes(document.id)} onChange={() => toggleTemplateDocument(document.id)} /><span className="min-w-0"><span className="block truncate font-semibold text-gray-900">{document.fileName}</span><span className="text-xs text-gray-500">{(document.sizeBytes / (1024 * 1024)).toFixed(2)} MB</span></span></label>)}
              {data.templateDocuments.length === 0 ? <p className="rounded-lg border border-dashed border-gray-300 bg-white p-3 text-sm text-gray-500">No reusable PDFs have been uploaded yet.</p> : null}
            </div>
            <p className="mt-3 text-xs text-gray-500">PDF only. Maximum 10 MB per file, three files per template, and 20 MB combined. Replacing a document means uploading a new copy and selecting it for the next template version; earlier sent history stays unchanged.</p>
          </section>
        </div><p className="mt-3 text-xs text-gray-500">Choose a database field from the menus to insert it. The selected client&apos;s current saved details are filled during preview; older {'{{field}}'} templates remain supported. The agent signature and unsubscribe section are added automatically.</p><div className="mt-4 flex gap-3"><button type="submit" disabled={busy === 'template'} className="rounded-lg bg-green-600 px-5 py-3 font-semibold text-white disabled:opacity-60">{busy === 'template' ? 'Saving...' : 'Save template'}</button><button type="button" onClick={() => { setTemplateDraft(emptyTemplateDraft(data.actor.role)); setTemplateEditorKey((current) => current + 1) }} className="rounded-lg border border-gray-200 px-5 py-3 font-semibold text-gray-700">New template</button></div></form>
      </div> : null}

      {view === 'pipeline' ? <ClientFollowUps refreshKey={data} /> : null}
      {view === 'pipeline' ? <div className="grid gap-5 lg:grid-cols-[minmax(280px,0.8fr)_minmax(0,1.7fr)]">
        <section className="rounded-2xl border border-gray-200 bg-white p-3 shadow-sm">
          <input type="search" aria-label="Search client leads" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Business, contact, suburb, postcode or provider" className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm" />
          <label className="mt-2 flex items-center gap-2 text-xs text-gray-600">Stage
            <select aria-label="Filter leads by stage" value={leadStageFilter} onChange={event => changeLeadStageFilter(event.target.value)} className="min-w-0 flex-1 rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-sm">
              <option value="all">All stages</option>
              {CRM_LEAD_STAGE_FILTERS.map(stage => <option key={stage} value={stage}>{crmLeadStage(stage).label}</option>)}
            </select>
          </label>
          <label className="mt-2 flex items-center gap-2 text-xs text-gray-600">Source
            <select aria-label="Filter leads by source" value={leadSourceFilter} onChange={event => setLeadSourceFilter(event.target.value)} className="min-w-0 flex-1 rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-sm">
              <option value="all">All sources</option>
              {[...sourceOptions, ['online_quote', 'Online quote'], ['direct_booking', 'Direct booking'], ...(data?.commissionSources ?? []).map(rule => [`referral:${rule.id}`, rule.name])].map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="mt-2 flex items-center gap-2 text-xs text-gray-600">Sort
            <select aria-label="Sort client leads" value={leadSort} onChange={event => changeLeadSort(event.target.value)} className="min-w-0 flex-1 rounded-lg border border-gray-300 bg-white px-2 py-1.5 text-sm">
              {Object.entries(CRM_LEAD_SORTS).map(([value,label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <details className="mt-2 text-xs text-gray-600">
            <summary className="cursor-pointer">Stage colour key</summary>
            <div className="mt-2 flex flex-wrap gap-1" aria-label="Stage colour key">
              {['new','contacted','inspection','quoting','proposal_sent','won','lost'].map(stage => <span key={stage} className={`rounded border px-2 py-1 text-gray-900 ${crmLeadStage(stage).colour}`}>{crmLeadStage(stage).label}</span>)}
            </div>
          </details>
          <div className="mt-2 max-h-[70vh] space-y-1.5 overflow-y-auto p-1">
            {filteredLeads.map(lead => <button key={lead.id} type="button" onClick={() => setSelectedLeadId(lead.id)}
              title={[`Contact: ${lead.contactName || 'Not specified'}`, `Source: ${(lead.sourceType.startsWith('referral:') ? lead.sourceProvider : lead.sourceType.replaceAll('_', ' '))}`, `Telemarketing: ${(lead.telemarketingCompanies ?? []).join(", ") || "None"}`, `Provider: ${lead.sourceProvider || "Not specified"}`, `Agent: ${lead.assignedStaffName || 'Unassigned'}`, `Email: ${lead.email}`, `Updated: ${dateLabel(lead.updatedAt)}`].join('\n')}
              className={`block w-full rounded-lg border px-2.5 py-2 text-left ${crmLeadStage(lead.stage).colour} ${lead.id === selectedLeadId ? 'ring-2 ring-teal-600 ring-offset-1' : ''}`}>
              <span className="line-clamp-2 text-sm font-semibold leading-tight text-gray-900">{lead.businessName || lead.contactName || lead.email}</span>
              <span className="mt-1 flex flex-wrap items-center gap-1"><span className="rounded bg-white/80 px-1.5 py-0.5 text-xs font-semibold text-gray-900">{crmLeadStage(lead.stage).label}</span>
                {isCrmLeadOverdue(lead.stage, lead.nextFollowUpAt) ? <span className="rounded bg-red-100 px-1.5 py-0.5 text-xs font-semibold text-red-700">Overdue</span> : null}
                {lead.suppressed ? <span className="rounded bg-red-100 px-1.5 py-0.5 text-xs font-semibold text-red-700">{lead.suppression?.reason === 'unsubscribed' ? 'Unsubscribed' : 'Email suppressed'}</span> : null}
              </span>
              <span className="mt-1 block truncate text-xs text-gray-600">{[lead.suburb, lead.postcode].filter(Boolean).join(' ') || 'Site to confirm'} · {lead.quotes.length} quote{lead.quotes.length === 1 ? '' : 's'}</span>
              {lead.telemarketingCompanies?.length ? <span className="mt-1 block truncate text-xs text-teal-800">Telemarketing: {lead.telemarketingCompanies.join(', ')}</span> : null}
            </button>)}
            {filteredLeads.length === 0 ? <p className="p-3 text-sm text-gray-500">No matching opportunities.</p> : null}
          </div>
        </section>
        {selectedLead ? <div className="space-y-5">
          <section className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-3"><div><h2 className="text-xl font-bold text-gray-900">Client and site details</h2><span className={`mt-2 inline-block rounded-full border px-3 py-1 text-sm font-semibold ${crmLeadStage(selectedLead.stage).colour}`}>{crmLeadStage(selectedLead.stage).label}</span><p className="mt-1 text-sm text-gray-600">Structured details used across this customer’s CRM records.</p>{selectedLead.telemarketingCompanies?.length ? <p className="mt-1 text-sm font-medium text-teal-800">Telemarketing partner: {selectedLead.telemarketingCompanies.join(', ')}</p> : null}</div><div className="flex flex-wrap items-center gap-2"><span className="rounded-full bg-gray-100 px-3 py-1 text-xs font-semibold uppercase text-gray-700">{(selectedLead.sourceType.startsWith('referral:') ? selectedLead.sourceProvider : selectedLead.sourceType.replaceAll('_', ' '))}</span>{!profileEditing ? <button type="button" onClick={() => setProfileEditing(true)} className="rounded-lg border border-teal-300 bg-white px-4 py-2 text-sm font-semibold text-teal-800 hover:bg-teal-50">Edit client details</button> : null}</div></div>
            <ClientEmailStatus lead={selectedLead} />
            <fieldset disabled={!profileEditing} className="mt-5 grid gap-5 disabled:opacity-75 xl:grid-cols-3">
              <fieldset className="rounded-xl border border-gray-200 p-4"><legend className="px-1 text-sm font-bold text-gray-900">Business</legend><label className="mt-1 block text-sm font-medium text-gray-700">Business name (optional)<input value={profileEdit.businessName} onChange={(event) => setProfileEdit({ ...profileEdit, businessName: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label><p className="mt-2 text-xs text-gray-500">This name is shared across the organisation’s CRM records.</p><div className="mt-4"><PremisesTypeField value={profileEdit.premisesType} other={profileEdit.premisesTypeOther} options={data?.premisesOptions ?? []} onChange={(premisesType, premisesTypeOther) => setProfileEdit({ ...profileEdit, premisesType, premisesTypeOther })} /></div></fieldset>
              <fieldset className="rounded-xl border border-gray-200 p-4"><legend className="px-1 text-sm font-bold text-gray-900">Primary contact</legend><div className="grid gap-3 sm:grid-cols-2"><label className="text-sm font-medium text-gray-700">First name<input value={profileEdit.firstName} onChange={(event) => setProfileEdit({ ...profileEdit, firstName: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label><label className="text-sm font-medium text-gray-700">Last name (optional)<input value={profileEdit.lastName} onChange={(event) => setProfileEdit({ ...profileEdit, lastName: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label><label className="text-sm font-medium text-gray-700 sm:col-span-2">Position / title<input value={profileEdit.positionTitle} onChange={(event) => setProfileEdit({ ...profileEdit, positionTitle: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label><label className="text-sm font-medium text-gray-700 sm:col-span-2">Email<input type="email" value={profileEdit.email} onChange={(event) => setProfileEdit({ ...profileEdit, email: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label><label className="text-sm font-medium text-gray-700 sm:col-span-2">Phone<input type="tel" value={profileEdit.phone} onChange={(event) => setProfileEdit({ ...profileEdit, phone: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label></div></fieldset>
              <fieldset className="rounded-xl border border-gray-200 p-4"><legend className="px-1 text-sm font-bold text-gray-900">{selectedLead.siteId ? 'Site' : 'Add site details'}</legend>{!selectedLead.siteId ? <p className="mb-3 text-sm text-gray-600">Enter and save any site details currently available. The rest can be added later.</p> : null}<div className="grid gap-3 sm:grid-cols-2"><label className="text-sm font-medium text-gray-700 sm:col-span-2">Site name<input value={profileEdit.siteName} onChange={(event) => setProfileEdit({ ...profileEdit, siteName: event.target.value })} placeholder={selectedLead.businessName} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label><label className="text-sm font-medium text-gray-700 sm:col-span-2">Street address<input value={profileEdit.address} onChange={(event) => setProfileEdit({ ...profileEdit, address: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label><div className="sm:col-span-2"><LocalityAutocomplete key={selectedLead.id} city={selectedLead.city ?? undefined} suburb={profileEdit.suburb} postcode={profileEdit.postcode} onChange={(updates) => setProfileEdit({ ...profileEdit, suburb: updates.suburb, postcode: updates.postcode })} /></div><label className="text-sm font-medium text-gray-700 sm:col-span-2">State / service region<span className="mt-1 block rounded-lg border border-gray-200 bg-gray-50 px-3 py-2.5 font-normal">{selectedLead.state}</span></label></div></fieldset>
            </fieldset>
            <div className="mt-4 flex flex-wrap gap-3">
              {profileEditing ? <><button type="button" onClick={() => void saveProfile()} disabled={busy === 'profile-update' || !profileHasUnsavedChanges} className="rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60">{busy === 'profile-update' ? 'Saving details...' : 'Save client details'}</button><button type="button" onClick={() => { setProfileEdit({ premisesType: selectedLead.premisesType || '', premisesTypeOther: selectedLead.premisesTypeOther || '', businessName: selectedLead.businessName, firstName: selectedLead.firstName, lastName: selectedLead.lastName, positionTitle: selectedLead.positionTitle, email: selectedLead.email, phone: selectedLead.phone, siteName: selectedLead.siteName, address: selectedLead.address, suburb: selectedLead.suburb, postcode: selectedLead.postcode }); setProfileEditing(false) }} disabled={busy === 'profile-update'} className="rounded-lg border border-gray-300 bg-white px-4 py-2.5 text-sm font-semibold text-gray-700 disabled:opacity-60">Cancel</button></> : null}
              <button
                type="button"
                onClick={() => setAppointmentOpen((current) => !current)}
                disabled={!appointmentRecordReady || profileHasUnsavedChanges}
                className="rounded-lg bg-green-600 px-4 py-2.5 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50"
              >
                {appointmentOpen ? 'Close appointment form' : 'Book another appointment'}
              </button>
            </div>
            {!profileEditing ? <p className="mt-4 rounded-lg bg-gray-50 p-3 text-sm text-gray-600">Use Edit client details to update the shared business, contact, or site record.</p> : null}
            {!appointmentRecordReady ? <p className="mt-3 text-sm font-medium text-amber-700">A linked contact and service region are required before booking an appointment. Other details can be added later.</p> : null}
            {profileHasUnsavedChanges ? <p className="mt-3 text-sm font-medium text-amber-700">Save the client and site changes before booking so the appointment uses the current details.</p> : null}
          </section>
          <section className={`rounded-xl border px-4 py-3 shadow-sm ${selectedLead.scheduledInspections.length > 0 ? 'border-blue-200 bg-blue-50' : 'border-gray-200 bg-white'}`}>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-bold text-gray-900">Pending site inspection{selectedLead.scheduledInspections.length === 1 ? '' : 's'}</h2>
                {selectedLead.scheduledInspections.length === 0 ? <p className="mt-1 text-sm text-gray-500">No pending inspection appointment is currently scheduled.</p> : null}
              </div>
              {selectedLead.scheduledInspections.length > 0 ? <Link href={portal === 'agent' && data.actor.availabilityAssigneeId ? `/availability/quoters/${encodeURIComponent(data.actor.availabilityAssigneeId)}` : '/admin/calendar'} className="text-sm font-semibold text-blue-700 hover:underline">View calendar</Link> : null}
            </div>
            {selectedLead.scheduledInspections.length > 0 ? <div className="mt-2 divide-y divide-blue-200">{selectedLead.scheduledInspections.map((inspection) => <div key={inspection.bookingRef} className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-2 text-sm"><span className="font-semibold text-blue-950">{inspectionDateLabel(inspection.scheduledFor, inspection.endsAt, selectedLead.city)}</span><span className="text-blue-800">{inspection.assignedAgentName ?? selectedLead.assignedStaffName ?? 'Agent to be confirmed'} · {inspection.bookingRef}</span></div>)}</div> : null}
          </section>
          {appointmentOpen ? <section className="rounded-2xl border border-green-200 bg-white p-5 shadow-sm">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div><h2 className="text-lg font-bold text-gray-900">Book a site appointment</h2><p className="mt-1 text-sm text-gray-600">Create an initial inspection or another client visit at the exact time required. This private staff booking is not limited by public inspection zones or preset availability.</p></div>
              <span className="rounded-full bg-green-50 px-3 py-1 text-xs font-semibold text-green-800">{selectedLead.suburb} {selectedLead.postcode}</span>
            </div>
            <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
              Manual staff override: the appointment can be placed outside the agent’s public hours and during a block-out. Check the agent’s calendar before confirming to avoid an accidental clash.
            </div>
            <div className="mt-4 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              <label className="text-sm font-medium text-gray-700">Inspection date<input type="date" min={melbourneToday()} value={appointmentDraft.preferredDate} onChange={(event) => setAppointmentDraft({ ...appointmentDraft, preferredDate: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label>
              <label className="text-sm font-medium text-gray-700">Start time<input type="time" required value={appointmentDraft.startTime} onChange={(event) => setAppointmentDraft({ ...appointmentDraft, startTime: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label>
              <label className="text-sm font-medium text-gray-700">Duration (minutes)<input type="number" required min="15" max="480" step="15" value={appointmentDraft.durationMinutes} onChange={(event) => setAppointmentDraft({ ...appointmentDraft, durationMinutes: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label>
              <label className="text-sm font-medium text-gray-700">Inspection agent<select disabled={Boolean(selectedLead.assignedStaffId) || data.actor.role === 'agent'} value={appointmentDraft.assignedStaffId} onChange={(event) => setAppointmentDraft({ ...appointmentDraft, assignedStaffId: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 disabled:bg-gray-100"><option value="">Select agent</option>{appointmentAgents.map((agent) => <option key={agent.id} value={agent.id}>{agent.displayName}</option>)}</select>{selectedLead.assignedStaffId ? <span className="mt-1 block text-xs font-normal text-gray-500">Change the assigned agent in Opportunity workflow if needed.</span> : null}</label>
              <label className="text-sm font-medium text-gray-700">Premises type<select value={appointmentDraft.premisesType} onChange={(event) => setAppointmentDraft({ ...appointmentDraft, premisesType: event.target.value as PremisesType })} className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5">{premisesOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
              <label className="text-sm font-medium text-gray-700">Cleaning frequency<select required value={appointmentDraft.frequency} onChange={(event) => setAppointmentDraft({ ...appointmentDraft, frequency: event.target.value as CleaningFrequency })} className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5"><option value="">Select cleaning frequency</option>{frequencyOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
              <label className="text-sm font-medium text-gray-700">Cleaning time<select value={appointmentDraft.timePreference} onChange={(event) => setAppointmentDraft({ ...appointmentDraft, timePreference: event.target.value as TimePreference })} className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5">{timeOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
            </div>
            {!selectedAppointmentAgent ? <p className="mt-4 text-sm font-medium text-amber-700">Choose an active inspection agent with a linked calendar before booking.</p> : null}
            <div className="mt-4 flex flex-wrap items-center gap-3"><button type="button" onClick={() => void createAppointment()} disabled={busy === 'appointment' || profileHasUnsavedChanges || !appointmentDraft.preferredDate || !appointmentDraft.startTime || !selectedAppointmentAgent || !Number.isInteger(Number(appointmentDraft.durationMinutes)) || Number(appointmentDraft.durationMinutes) < 15 || Number(appointmentDraft.durationMinutes) > 480} className="rounded-lg bg-green-600 px-5 py-3 font-semibold text-white disabled:cursor-not-allowed disabled:opacity-50">{busy === 'appointment' ? 'Creating appointment...' : 'Create appointment'}</button><p className="text-xs text-gray-500">The assigned agent receives the calendar event. The client also receives confirmation when a valid email is saved.</p></div>
          </section> : null}
          <section className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
            <h2 className="text-lg font-bold text-gray-900">Opportunity workflow</h2><p className="text-xs text-gray-500">Sales cycle {selectedLead.cycleNumber} · retained for opportunity history</p>
            <p className="mt-2 text-sm font-semibold text-teal-800">Saved follow-up: {dateLabel(selectedLead.nextFollowUpAt)}. Times use your device timezone.</p>
            <p className="mt-2 text-sm text-gray-600">Booking or moving an inspection resets the reminder to 9 am two business days after the visit. Sending a quote resets it to two business days after sending, or after an upcoming inspection if later. These defaults use the site&apos;s local time. You can change the date below.</p>
            <label className="mt-3 block text-sm">Internal workflow / follow-up note<textarea value={leadEdit.notes} onChange={(event) => setLeadEdit({ ...leadEdit, notes: event.target.value })} className="mt-1 w-full rounded-lg border p-2" /></label>
            <p className="mt-1 text-sm text-gray-600">Stages advance automatically after sent outreach, a booked inspection, and quote preparation or sending. Record calls or visits by selecting Contacted and saving. Closed opportunities stay closed.</p>
            <div className="mt-4 grid gap-4 md:grid-cols-2 lg:grid-cols-4">
              <label className="text-sm font-medium text-gray-700">Stage<select value={leadEdit.stage} disabled={Boolean(selectedLead.productId)} onChange={(event) => { if (event.target.value === 'won') { setWonOpen(true); return } setLeadEdit({ ...leadEdit, stage: event.target.value }) }} className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5 disabled:bg-gray-100">{(leadEdit.stage === 'qualified' ? [...stageOptions, 'qualified'] : stageOptions).map((stage) => <option key={stage} value={stage}>{crmLeadStage(stage).label}</option>)}</select></label>
              <label className="text-sm font-medium text-gray-700">Next follow-up<input type="datetime-local" value={leadEdit.nextFollowUpAt} onChange={(event) => setLeadEdit({ ...leadEdit, nextFollowUpAt: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label>
              {canManageShared ? <label className="text-sm font-medium text-gray-700">Assigned agent<select value={leadEdit.assignedStaffId} onChange={(event) => setLeadEdit({ ...leadEdit, assignedStaffId: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5"><option value="">Unassigned</option>{data.agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.displayName}</option>)}</select></label> : null}
              <label className="text-sm font-medium text-gray-700">Contact basis<select value={leadEdit.contactBasis} onChange={(event) => setLeadEdit({ ...leadEdit, contactBasis: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5"><option value="">Select basis</option>{basisOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select></label>
              <label className="text-sm font-medium text-gray-700">Provider or public source<input readOnly={selectedLead.sourceType.startsWith('referral:')} value={leadEdit.sourceProvider} onChange={(event) => setLeadEdit({ ...leadEdit, sourceProvider: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label>
              <label id="crm-source-details" className="text-sm font-medium text-gray-700 md:col-span-2">Source explanation (included in client emails; not an internal note)<textarea id="crm-source-explanation" rows={2} value={leadEdit.sourceExplanation} onChange={(event) => setLeadEdit({ ...leadEdit, sourceExplanation: event.target.value })} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label>
            </div>
            <div className="mt-4 flex flex-wrap gap-3">
              <button type="button" onClick={() => void updateLead()} disabled={Boolean(busy) || Boolean(selectedLead.productId)} className="rounded-lg bg-gray-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60">
                {busy === 'lead-update' ? 'Saving...' : leadEdit.stage === 'quoting' && selectedLead.quotes.length === 0 ? 'Save & create quote' : 'Save workflow'}
              </button>
              {selectedLead.stage === 'quoting' && selectedLead.quotes.length === 0 ? <button type="button" onClick={() => void createQuote()} disabled={Boolean(busy)} className="rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60">{busy === 'quote-create' ? 'Creating quote...' : 'Create Quote'}</button> : null}
              {!selectedLead.productId && !['won', 'lost', 'cancelled'].includes(selectedLead.stage) ? <button type="button" onClick={() => setWonOpen(true)} className="rounded-lg bg-green-600 px-4 py-2.5 text-sm font-semibold text-white">Close as won & create product</button> : null}
              {selectedLead.productId ? <Link href={portal === 'agent' && data.actor.availabilityAssigneeId ? `/availability/products/${encodeURIComponent(data.actor.availabilityAssigneeId)}?product=${encodeURIComponent(selectedLead.productId)}` : `/admin/products?product=${encodeURIComponent(selectedLead.productId)}`} className="rounded-lg bg-teal-700 px-4 py-2.5 text-sm font-semibold text-white">Open {selectedLead.productStatus} product</Link> : null}
              {data.actor.role === 'owner' ? <DeleteClientCrmButton opportunityId={selectedLead.id} onDeleted={() => { setSelectedLeadId(''); void loadWorkspace() }} /> : null}
            </div>
            {leadEdit.stage === 'quoting' && selectedLead.quotes.length === 0 ? <p className="mt-3 rounded-lg border border-teal-200 bg-teal-50 p-3 text-sm text-teal-900">Starting the quoting stage creates a linked draft using the saved client, site, premises, and cleaning-frequency details. Nothing is emailed until the quote is reviewed and sent.</p> : null}
            {wonOpen ? <div className="mt-5 rounded-xl border border-green-200 bg-green-50 p-4"><h3 className="font-bold text-green-950">Confirm the accepted contract</h3><p className="mt-1 text-sm text-green-900">This closes the opportunity, marks and locks the winning quote as accepted, and creates one editable draft product from that saved quote.</p><div className="mt-4 grid gap-4 md:grid-cols-2"><label className="text-sm font-medium">Winning saved quote<select value={wonDraft.quoteId} onChange={(event) => setWonDraft({ ...wonDraft, quoteId: event.target.value })} className="mt-1 w-full rounded-lg border border-green-200 bg-white px-3 py-2.5"><option value="">Select saved quote</option>{selectedLead.quotes.map((quote) => <option key={quote.id} value={quote.id}>{quote.quoteRef} · {dateLabel(quote.createdAt)}{quote.finalQuoteSentAt ? ' · sent final' : quote.hasFinalDocument ? ' · reviewed final' : ' · saved quote'}</option>)}</select></label><label className="text-sm font-medium">Acceptance date<input type="date" max={melbourneToday()} value={wonDraft.acceptanceDate} onChange={(event) => setWonDraft({ ...wonDraft, acceptanceDate: event.target.value })} className="mt-1 w-full rounded-lg border border-green-200 px-3 py-2.5" /></label><label className="text-sm font-medium">Acceptance method<select value={wonDraft.acceptanceMethod} onChange={(event) => setWonDraft({ ...wonDraft, acceptanceMethod: event.target.value })} className="mt-1 w-full rounded-lg border border-green-200 bg-white px-3 py-2.5"><option value="email">Email</option><option value="signed_agreement">Signed agreement</option><option value="phone">Phone</option><option value="other">Other</option></select></label><label className="text-sm font-medium">Acceptance evidence or note<input value={wonDraft.acceptanceNote} onChange={(event) => setWonDraft({ ...wonDraft, acceptanceNote: event.target.value })} placeholder="e.g. Accepted by email on 28 August" className="mt-1 w-full rounded-lg border border-green-200 px-3 py-2.5" /></label></div><div className="mt-4 flex gap-3"><button type="button" onClick={() => void closeWon()} disabled={busy === 'close-won' || !wonDraft.quoteId || wonDraft.acceptanceNote.trim().length < 3} className="rounded-lg bg-green-700 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60">{busy === 'close-won' ? 'Creating product...' : 'Confirm win & create draft product'}</button><button type="button" onClick={() => setWonOpen(false)} className="rounded-lg border border-green-300 bg-white px-4 py-2.5 text-sm font-semibold text-green-900">Cancel</button></div>{selectedLead.quotes.length === 0 ? <p className="mt-3 text-sm font-semibold text-amber-800">Save a quote before closing this opportunity as won.</p> : null}</div> : null}
          </section>
          <section className="rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
            <h2 className="text-lg font-bold text-gray-900">Notes &amp; activity</h2>
            <p className="mt-1 text-sm text-gray-600">Add separate timestamped notes. These are internal only and never appear in client emails, quotes, or scopes.</p>
            <label className="mt-4 block text-sm font-medium text-gray-700">New note<textarea rows={3} maxLength={4000} value={noteDraft} onChange={(event) => setNoteDraft(event.target.value)} placeholder="Record a call, site detail, follow-up, or internal context" className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /></label>
            <div className="mt-3 flex items-center justify-between gap-3"><span className="text-xs text-gray-500">{noteDraft.length}/4000 characters</span><button type="button" onClick={() => void addNote()} disabled={busy === 'note-add' || !noteDraft.trim()} className="rounded-lg bg-gray-900 px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-60">{busy === 'note-add' ? 'Adding note...' : 'Add note'}</button></div>
            <div className="mt-4 flex gap-2" role="tablist" aria-label="Notes and activity">
              {([['all', 'All activity'], ['notes', 'Notes'], ['emails', 'Emails'], ['quotes', 'Quotes']] as const).map(([tab, label]) => <button key={tab} id={`crm-activity-${tab}`} type="button" role="tab" aria-selected={activityTab === tab} aria-controls="crm-activity-panel" onClick={() => { setActivityTab(tab); setActivityLimit(10) }} className={`rounded-lg px-3 py-2 text-sm font-semibold ${activityTab === tab ? 'bg-teal-700 text-white' : 'bg-gray-100 text-gray-700'}`}>{label}</button>)}
            </div>
            <ClientEmailStatus lead={selectedLead} />
            <div id="crm-activity-panel" role="tabpanel" aria-labelledby={`crm-activity-${activityTab}`} className="mt-3 divide-y divide-gray-100 border-t border-gray-100">
              {activityEntries.slice(0, activityLimit).map(entry => {
                if (entry.kind === 'note') { const note = entry.value; return <article key={`note:${note.id}`} className="py-4"><p className="mb-1 text-xs font-semibold text-gray-500">Internal note</p><p className="whitespace-pre-wrap text-sm leading-6 text-gray-800">{note.body}</p><p className="mt-2 text-xs font-medium text-gray-500">{note.authorName} · {dateLabel(note.createdAt)}</p></article> }
                if (entry.kind === 'quote') { const quote = entry.value; return <article key={`quote:${quote.id}`} className="py-3"><p className="text-xs font-semibold text-indigo-700">Quote created</p><div className="flex flex-wrap items-center justify-between gap-2"><strong>#{quote.sequenceNumber} - {quote.quoteRef}</strong><Link href={quoteHistoryHref(quote.quoteRef)} className="rounded-lg border px-3 py-1.5 text-xs font-semibold">Open quote</Link></div><p className="mt-1 text-xs text-gray-500">{dateLabel(quote.createdAt)} · Current status: {quote.status}</p>{quote.finalQuoteSentAt && !selectedLead.quoteSends?.some(send => send.quoteRef === quote.quoteRef) ? <p className="mt-1 text-xs text-gray-500">Recorded as sent {dateLabel(quote.finalQuoteSentAt)}. Detailed send archive unavailable.</p> : null}</article> }
                if (entry.kind === 'quoteSend') { const send = entry.value; return <article key={`quote-send:${send.id}`} className="py-3"><p className="mb-1 text-xs font-semibold text-teal-700">Quote email sent · {send.quoteRef} · version {send.version}</p><strong>{send.subject}</strong><p className="mt-1 text-xs text-gray-500">{send.senderName} · {dateLabel(send.at)} · To: {send.recipient}</p><div className="mt-2 flex flex-wrap gap-2">{send.hasEmail ? <button disabled={!!busy} onClick={() => void viewQuoteArchive(send.id, false)} className="rounded-lg border px-3 py-1.5 text-xs font-semibold">View sent email</button> : <span className="text-xs text-gray-500">Original email content not archived</span>}{send.hasDocument ? <button disabled={!!busy} onClick={() => void viewQuoteArchive(send.id, true)} className="rounded-lg border px-3 py-1.5 text-xs font-semibold">View sent quote</button> : <span className="text-xs text-gray-500">Sent document version not retained</span>}<button disabled={!!busy || selectedLead.suppressed || hasUnresolvedEmail} onClick={() => startQuoteFollowUp(send.id)} className="rounded-lg border border-teal-300 px-3 py-1.5 text-xs font-semibold text-teal-700 disabled:opacity-50">Follow up quote</button><Link href={quoteHistoryHref(send.quoteRef)} className="px-3 py-1.5 text-xs font-semibold text-gray-600">Open current quote</Link></div></article> }
                const item = entry.value
                return <div key={`email:${item.id}`} className="py-3"><p className="mb-1 text-xs font-semibold text-teal-700">Email</p><div className="flex flex-wrap items-center justify-between gap-2"><span className="font-semibold text-gray-900">{item.subject}</span><div className="flex items-center gap-2">{<button type="button" disabled={!!busy} onClick={() => void viewSentEmail(selectedLead.id, item.id)} className="rounded-lg border border-gray-200 px-3 py-1.5 text-xs font-semibold text-gray-700 hover:border-teal-300 hover:text-teal-700">View sent email</button>}{item.status === 'sent' ? <button type="button" disabled={!!busy || selectedLead.suppressed || hasUnresolvedEmail} onClick={() => startEmailFollowUp(item.id)} className="rounded-lg border border-teal-300 px-3 py-1.5 text-xs font-semibold text-teal-700 disabled:opacity-50">Follow up</button> : null}<span className={`rounded-full px-2 py-1 text-xs font-semibold ${item.status === 'sent' ? 'bg-green-100 text-green-700' : item.status === 'unknown' ? 'bg-amber-100 text-amber-800' : 'bg-gray-100 text-gray-700'}`}>{item.status}</span></div></div><p className="mt-1 text-xs text-gray-500">{item.senderName} - {dateLabel(item.sentAt || item.createdAt)}</p>{item.sms ? <div className="mt-2 rounded-lg bg-teal-50 p-2 text-xs text-teal-950"><strong>Outreach SMS: {item.sms.status}</strong>{item.sms.reason ? <span> - {item.sms.reason.replace(/_/g, ' ')}</span> : null}<p className="mt-1">{item.sms.message}</p></div> : null}{item.followUpToId ? <p className="mt-1 text-xs text-teal-700">Follow-up to: {selectedLead.communications.find((original) => original.id === item.followUpToId)?.subject || 'Earlier email'}</p> : null}</div>
              })}
              {activityEntries.length === 0 ? <p className="py-4 text-sm text-gray-500">No {activityTab === 'notes' ? 'internal notes' : activityTab === 'emails' ? 'emails' : 'activity'} to show.</p> : null}
            </div>
            {activityEntries.length > activityLimit || ((activityTab === 'all' || activityTab === 'notes') && notesCursor) ? <button type="button" disabled={olderActivityLoading} onClick={async () => {
              setOlderActivityLoading(true)
              try {
                if ((activityTab === 'all' || activityTab === 'notes') && notesCursor && activityLimit >= activityEntries.length) await loadNotes(selectedLead.id, notesCursor)
                if (activeNotesOpportunityId.current === selectedLead.id) setActivityLimit(limit => limit + 10)
              } catch (error) { setStatus({ type: 'error', message: error instanceof Error ? error.message : 'Unable to load older activity.' }) }
              finally { setOlderActivityLoading(false) }
            }} className="mt-3 rounded-lg border border-gray-200 px-3 py-2 text-sm font-semibold text-gray-700 disabled:opacity-50">{olderActivityLoading ? 'Loading...' : 'Show older activity'}</button> : null}
          </section>
          <section id="crm-email-composer" className="scroll-mt-40 rounded-2xl border border-gray-200 bg-white p-5 shadow-sm">
            <h2 className="text-lg font-bold text-gray-900">Email client</h2>
            {followUpQuoteSendId ? <div className="mt-3 rounded-lg border border-teal-200 bg-teal-50 p-3 text-sm text-teal-900"><strong>Following up quote: {selectedLead.quoteSends?.find(send => send.id === followUpQuoteSendId)?.quoteRef}</strong><p>The saved earlier email text and sent details will be included where available. Older emails without saved wording include their quote reference and date only.</p><button type="button" onClick={() => { setFollowUpQuoteSendId(''); setQuoteAttachmentSendId(''); setEmailPreview(null) }} className="mt-2 font-semibold underline">Remove quote reference</button></div> : null}
            {followUpToId ? <div className="mt-3 rounded-lg border border-teal-200 bg-teal-50 p-3 text-sm text-teal-900"><strong>Following up: {selectedLead.communications.find((item) => item.id === followUpToId)?.subject}</strong><p>The earlier message and its sent date will appear below your message in the preview. Use the option below to attach a saved quote again. Inbox grouping depends on the recipient’s email app.</p><button type="button" onClick={() => void viewSentEmail(selectedLead.id, followUpToId)} className="mr-4 mt-2 font-semibold underline">View earlier email</button><button type="button" onClick={() => { setFollowUpToId(''); setEmailPreview(null) }} className="mt-2 font-semibold underline">Remove earlier email</button></div> : null}
            {(attachableQuotes.length > 0 || followUpQuoteSendId) ? <div className="mt-3 rounded-lg border border-gray-200 p-3 text-sm">
              <label className="flex items-center gap-2 font-semibold"><input type="checkbox" checked={Boolean(quoteAttachmentSendId)} disabled={!attachableQuotes.length} onChange={event => { setQuoteAttachmentSendId(event.target.checked ? attachableQuotes[0]?.id || '' : ''); setEmailPreview(null) }} />Attach quote again (PDF)</label>
              {attachableQuotes.length ? <p className="mt-1 text-gray-600">Includes the saved sent version, with its price and scope of works. Review the PDF in the email preview before sending.</p> : <p className="mt-1 text-amber-800">The saved document for this sent version is unavailable or its recipient no longer matches this client.</p>}
              {quoteAttachmentSendId ? <label className="mt-2 block">Quote to attach<select className="mt-1 w-full rounded-lg border border-gray-300 p-2" value={quoteAttachmentSendId} onChange={event => { setQuoteAttachmentSendId(event.target.value); setEmailPreview(null) }}>{attachableQuotes.map(send => <option key={send.id} value={send.id}>{send.quoteRef} - version {send.version} - {dateLabel(send.at)}</option>)}</select></label> : null}
            </div> : null}
            <p className="mt-1 text-sm text-gray-600">To: <strong>{selectedLead.email}</strong>. Sender access, recipient details, contact source, signature, unsubscribe state, and unresolved sends are verified again when you send.</p>
            <ClientEmailStatus lead={selectedLead} />
            {hasUnresolvedEmail ? <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">A previous email has an unresolved delivery outcome. Reconcile it before sending again.</p> : null}
            {signatureMissing.length > 0 ? <p className="mt-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Sending as this person is disabled until Team Access has: {signatureMissing.join(', ')}.</p> : null}
            <div className="mt-4 grid gap-4 md:grid-cols-2 lg:grid-cols-3">
              <label className="text-sm font-medium text-gray-700">Send as
                {canManageShared ? <select value={compose.senderStaffId} onChange={(event) => { setCompose({ ...compose, senderStaffId: event.target.value }); setEmailPreview(null) }} className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5">
                  {data.senders.map((sender) => <option key={sender.id} value={sender.id}>{sender.displayName} - {sender.jobTitle}</option>)}
                </select> : <span className="mt-1 block rounded-lg border border-gray-300 bg-gray-100 px-3 py-2.5 font-normal">{selectedSender?.displayName ?? data.actor.displayName}</span>}
              </label>
              <label className="text-sm font-medium text-gray-700">Template<select value={compose.templateId} onChange={(event) => chooseTemplate(event.target.value)} className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2.5"><option value="">Custom marketing email</option>{data.templates.filter((template) => template.status === 'published' || template.createdByStaffId === data.actor.id).map((template) => <option key={template.id} value={template.id}>{template.name}{template.attachments.length ? ` (${template.attachments.length} attachment${template.attachments.length === 1 ? '' : 's'})` : ''}</option>)}</select></label>
              <label className="text-sm font-medium text-gray-700">Subject<input value={compose.subject} onChange={(event) => { setCompose({ ...compose, subject: event.target.value }); setEmailPreview(null) }} className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" /><span className="mt-2 block"><EmailMergeFieldPicker fields={CLIENT_EMAIL_MERGE_FIELDS} onInsert={(token) => { setCompose((current) => ({ ...current, subject: appendEmailMergeField(current.subject, token) })); setEmailPreview(null) }} /></span></label>
              <div className="md:col-span-2 lg:col-span-3 rounded-lg border p-3"><label><input type="checkbox" checked={emailFollowUp.enabled} onChange={(e) => setEmailFollowUp({ ...emailFollowUp, enabled: e.target.checked, at: emailFollowUp.at || businessDayFollowUp(2) })} /> Remind the assigned agent to follow up after sending</label>{emailFollowUp.enabled ? <div className="mt-2 space-y-2"><label className="block">Follow-up time (device timezone) <input required type="datetime-local" value={emailFollowUp.at} onChange={(e) => setEmailFollowUp({ ...emailFollowUp, at: e.target.value })} className="border p-2" /></label><label className="block">Internal action <input maxLength={1000} value={emailFollowUp.note} onChange={(e) => setEmailFollowUp({ ...emailFollowUp, note: e.target.value })} className="border p-2" /></label><p className="text-xs">Created after successful sending. The previous reminder is replaced after a successful follow-up. No automatic client email is sent.</p></div> : null}</div>
              <div className="md:col-span-2 lg:col-span-3"><RichEmailEditor value={createRichEmailContent({ document: compose.bodyDocument, html: compose.bodyHtml, text: compose.body })} resetKey={`crm-compose-${composeEditorKey}`} mergeFields={CLIENT_EMAIL_MERGE_FIELDS} onChange={(message: RichEmailContent) => { setCompose((current) => ({ ...current, body: message.text, bodyHtml: message.html, bodyDocument: message.document })); setEmailPreview(null) }} /></div>
              {selectedComposeTemplate?.smsNotification === 'purchased_lead_first_outreach' ? <div className="md:col-span-2 lg:col-span-3 rounded-lg border border-teal-200 bg-teal-50 p-3 text-sm text-teal-950"><strong>Initial outreach SMS</strong><p className="mt-1">After a successful email send, notify this lead to check their inbox and junk folder. Preview shows the SMS and whether it can be sent. Existing opt-outs are respected.</p><label className="mt-2 flex items-start gap-2"><input type="checkbox" checked={smsPermissionConfirmed} onChange={event => { setSmsPermissionConfirmed(event.target.checked); setEmailPreview(null) }} className="mt-1" /><span>The lead supplied this mobile number and permitted SMS contact from Secure Cleaning about their cleaning enquiry.</span></label><p className="mt-1 text-xs">Confirm only where supported by the lead provider&apos;s enquiry or permission record. Buying a lead alone does not record SMS permission. Existing recorded SMS permission also qualifies.</p></div> : null}
              {selectedComposeTemplate?.attachments.length ? <div className="md:col-span-2 lg:col-span-3 rounded-lg border border-teal-200 bg-teal-50 p-3 text-sm text-teal-950"><strong>Attached automatically with this template:</strong><ul className="mt-1 list-disc pl-5">{selectedComposeTemplate.attachments.map((attachment) => <li key={attachment.id}>{attachment.fileName} ({(attachment.sizeBytes / (1024 * 1024)).toFixed(2)} MB)</li>)}</ul><p className="mt-2 text-xs">These files are fixed to template version {selectedComposeTemplate.currentVersion} and will appear in the email preview.</p></div> : null}
            </div>
            <div className="mt-4 rounded-xl border border-gray-200 bg-gray-50 p-4 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="font-semibold text-gray-900">Email details</div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" onClick={() => { document.getElementById('crm-source-details')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); document.getElementById('crm-source-explanation')?.focus() }} className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs font-semibold text-gray-700 hover:border-teal-300 hover:text-teal-700">Edit source wording</button>
                  {data.actor.role === 'owner' && selectedSender ? <Link href={`/admin/staff?account=${encodeURIComponent(selectedSender.id)}&returnTo=${encodeURIComponent(`/admin/clients?opportunity=${selectedLead.id}`)}`} className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-xs font-semibold text-gray-700 hover:border-teal-300 hover:text-teal-700">Edit sender details</Link> : null}
                </div>
              </div>
              <p className="mt-1 text-gray-600">Source: {selectedLead.sourceExplanation || 'Missing - sending blocked'}</p>
              {selectedSender ? <p className="mt-2 whitespace-pre-line text-gray-700">{`Kind regards,\n\n${selectedSender.displayName}\n${selectedSender.jobTitle}\nSecure Cleaning\n${selectedSender.phone}\n${selectedSender.email}\nsecurecleaning.com.au`}</p> : null}
              {selectedSender ? <p className="mt-2 text-xs font-semibold text-teal-800">Sent from {selectedSender.email}. Replies return directly to this address.</p> : null}
              <p className="mt-2 text-xs text-gray-500">Source wording is saved with this client workflow. Sender details come from Team Access. The unsubscribe link and company footer are added automatically.</p>
            </div>
            <div className="mt-4 flex flex-wrap gap-3"><button type="button" onClick={() => void previewEmail()} disabled={!canPrepareEmail || busy === 'email-preview'} className="rounded-lg bg-gray-900 px-5 py-3 font-semibold text-white disabled:opacity-60">{busy === 'email-preview' ? 'Preparing preview...' : 'Preview email'}</button><button type="button" onClick={() => void sendEmail()} disabled={!canSend || busy === 'email'} className="rounded-lg bg-green-600 px-5 py-3 font-semibold text-white disabled:opacity-60">{busy === 'email' ? 'Sending...' : 'Send email'}</button></div>
            <p className="mt-2 text-xs text-gray-500">Preview is required after every change. The system verifies sender permission, recipient consistency, contact source, unsubscribe status, signature completeness, and unresolved prior sends again before delivery.</p>
          </section>


        </div> : <section className="rounded-2xl border border-gray-200 bg-white p-6 text-gray-600">Create or select an opportunity to begin.</section>}
      </div> : null}
      <EmailPreviewModal open={Boolean(quoteArchive)} title={quoteArchive?.document ? 'Sent quote archive' : 'Sent quote email'} description={quoteArchive?.document ? 'Read-only client-facing content from the saved sent version.' : 'The email content archived at sending time.'} subject={quoteArchive?.subject ?? ''} html={quoteArchive?.html ?? ''} from={quoteArchive?.from} to={quoteArchive?.to} cc={quoteArchive?.cc} onClose={() => setQuoteArchive(null)} />
      <EmailPreviewModal open={Boolean(emailPreview)} title={emailPreview?.history ? 'Sent email' : 'Client email preview'} subject={emailPreview?.subject ?? ''} from={emailPreview?.from} to={emailPreview?.to} cc={emailPreview?.cc} html={emailPreview?.html ?? ''} attachments={emailPreview?.attachments} warnings={emailPreview?.warnings} sending={busy === 'email'} onClose={() => { historyRequest.current?.abort(); setEmailPreview(null) }} onSend={emailPreview?.history ? undefined : () => void sendEmail()} />
    </div>
  )
}
