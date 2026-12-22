'use client'

import MachineCleanFields from '@/components/admin/MachineCleanFields'
import MachineCleanSummary from '@/components/quote/MachineCleanSummary'
import { machineCleanEligible, machineCleanError, type MachineClean } from '@/lib/machineClean'
import QuoteEmailTemplateEditor from '@/components/admin/QuoteEmailTemplateEditor'
import { firstQuoteWording, quoteEmailDraft as mergeQuoteEmailDraft } from '@/lib/quoteEmailTemplate'
import { QUOTE_TERMS_PDF_PATH } from '@/lib/quoteTerms'

import { appendSavedQuoteField, overrideIncludedQuoteField, getSavedQuoteOptions, appendGlobalQuoteTask } from '@/lib/savedQuoteFields'
import EmailPreviewModal from '@/components/admin/EmailPreviewModal'
import CleaningMultiplierReview from '@/components/admin/CleaningMultiplierReview'
import RoomPriceSummary from '@/components/admin/RoomPriceSummary'
import RefreshQuotePricesDialog from '@/components/admin/RefreshQuotePricesDialog'

import QuoteSmsPanel from '@/components/sms/QuoteSmsPanel'
import { INDUSTRY_MERGE_FIELD } from '@/lib/emailMergeFields'
import RichEmailEditor from '@/components/admin/RichEmailComposer'
import { createRichEmailContent } from '@/lib/richEmailContent'

import { useEffect, useMemo, useRef, useState } from 'react'
import { formatCurrency, formatPriceRange } from '@/lib/quoteEngine'
import { getCombinedRoomScopeTasks } from '@/lib/scopeOfWorks'
import { quoteEntries, moveQuoteEntry } from '@/lib/quoteSections'
import { duplicateQuoteRoom } from '@/lib/quoteRoomEditing'
import type { QuotePricingConfig } from '@/lib/pricing'
import type { QuoteInputs, QuoteResult, PremisesType } from '@/lib/types'
import type { QuoteWorkflowRecord } from '@/lib/quoteWorkflowData'
import {
  buildFirmQuotePreview,
  createRoomItem,
  deriveQuoteInputsFromRooms,
  getFinalQuoteReadiness,
  getRoomAreaAllocationTotal,
  getRoomAreaAllocations,
  getRoomTaskContribution,
  getCleaningSubtotalMultiplier,
  getRoomMoppingContribution,
  getRoomTaskQuantity,
  getRoomMetricFieldExtra,
  getRoomPricingBreakdown,
  getWorkflowRoomMetricFields,
  getWorkflowRoomTypeConfig,
  selectWorkflowRoomMoppingRate,
  isQuoteSpecificMetricField,
  type FirmQuoteDraft,
  type InspectionReport,
  type WorkflowRoomItem,
  type WorkflowRoomType,
} from '@/lib/quoteWorkflow'
import {
  getDefaultRoomScopeTaskSelections,
  getGlobalMoppingMinutesPerSqm,
  getMoppingRate,
  getMoppingRateOptions,
  getRoomScopeTaskDefinitions,
  getRoomScopeTaskGlobalRateCode,
  getRoomTaskCadenceLabel,
  getRoomTypeConfigById,
  isMoppingPricedRoomTask,
  ROOM_TASK_CADENCE_OPTIONS,
  type QuoteRoomTypeConfig,
  type RoomMetricFieldConfig,
  type RoomTaskCadence,
} from '@/lib/roomTypeConfig'

type Props = {
  quote: QuoteWorkflowRecord
  pricingConfig: QuotePricingConfig
  roomTypeConfig: QuoteRoomTypeConfig
  workflowApiPath?: string
  canEmailScope?: boolean
  updatedQuoteApiPath?: string
  canEmailUpdatedQuote?: boolean
  canReconcileDelivery?: boolean
  canReviseAcceptedFinal?: boolean
}

const frequencyOptions = [
  ['daily', '5 days per week'],
  ['7x_week', '7 days per week'],
  ['3x_week', '3x per week'],
  ['2x_week', '2x per week'],
  ['weekly', 'Weekly'],
  ['fortnightly', 'Fortnightly'],
  ['monthly', 'Monthly'],
] as const

const timeOptions = [
  ['business_hours', 'Business hours'],
  ['after_hours', 'After hours'],
  ['weekend', 'Weekend'],
] as const

const premisesOptions: Array<[PremisesType, string]> = [
  ['office', 'Office'],
  ['medical', 'Medical / Healthcare'],
  ['industrial', 'Industrial'],
  ['childcare', 'Childcare'],
  ['retail', 'Retail'],
  ['gym', 'Gym / Fitness'],
  ['warehouse', 'Warehouse'],
  ['function_centre', 'Function Centre / Venue'],
  ['sports_facility', 'Sports Facility / Recreation Centre'],
  ['other', 'Other'],
]

function labelForFrequency(value?: string) {
  return frequencyOptions.find(([key]) => key === value)?.[1] ?? (value === 'once_off' ? 'Recurring service' : value) ?? '—'
}

function labelForTime(value?: string) {
  return timeOptions.find(([key]) => key === value)?.[1] ?? value ?? '—'
}

function labelForPremises(value?: string) {
  return premisesOptions.find(([key]) => key === value)?.[1] ?? value ?? '—'
}

function originalSummary(result: QuoteResult) {
  return formatPriceRange(result.totalLow, result.totalHigh)
}

function describeFieldPricing(field: RoomMetricFieldConfig, room: WorkflowRoomItem, frequency: QuoteInputs['frequency'], multiplier = 1) {
  const rate = Number(field.pricePerUnit ?? 0)
  if (!Number.isFinite(rate) || rate === 0) {
    return `Current contribution ${formatTaskCurrency(0)} per clean · No additional charge`
  }

  const included = isQuoteSpecificMetricField(room, field) ? 0 : Math.max(0, Number(field.includedUnits ?? 0))
  const allowance = included > 0 ? `${included} unit${included === 1 ? '' : 's'} included in the room price · ` : ''
  const rateLabel = field.inputType === 'boolean'
    ? `${formatTaskCurrency(rate)} when included`
    : `${formatTaskCurrency(rate)} per ${included > 0 ? 'additional ' : ''}unit`
  return `${allowance}${rateLabel} · Current contribution ${formatTaskCurrency(getRoomMetricFieldExtra(room, field, frequency) * multiplier)} per clean`
}

function formatTaskCurrency(amount: number) {
  return new Intl.NumberFormat('en-AU', {
    style: 'currency',
    currency: 'AUD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount)
}

export default function QuoteWorkflowEditor({
  quote,
  pricingConfig: initialPricingConfig,
  roomTypeConfig: initialRoomTypeConfig,
  workflowApiPath = `/api/admin/quotes/${quote.quoteRef}/workflow`,
  canEmailScope = false,
  updatedQuoteApiPath = `/api/admin/quotes/${quote.quoteRef}/send`,
  canEmailUpdatedQuote = true,
  canReconcileDelivery = false,
  canReviseAcceptedFinal = false,
}: Props) {
  const [pricingConfig, setPricingConfig] = useState(initialPricingConfig)
  const [roomTypeConfig, setRoomTypeConfig] = useState(initialRoomTypeConfig)
  const [showPriceRefresh, setShowPriceRefresh] = useState(false)
  const [quoteRequestConfirmed, setQuoteRequestConfirmed] = useState(false)
  const [inspectionReport, setInspectionReport] = useState<InspectionReport>(quote.inspectionReport)
  const [firmQuoteDraft, setFirmQuoteDraft] = useState<FirmQuoteDraft>(quote.firmQuoteDraft)
  const roomDrag = useRef<{ roomId: string; startX: number; startY: number; targetId: string | null } | null>(null)
  const [roomDropTarget, setRoomDropTarget] = useState<string | null>(null)
  const [roomEditMessage, setRoomEditMessage] = useState('')
  const roomSectionRef = useRef<HTMLDivElement>(null)
  const [floatingRoomControls, setFloatingRoomControls] = useState(false)
  useEffect(() => {
    const update = () => {
      const section = roomSectionRef.current
      if (!section || !section.getClientRects().length) {
        setFloatingRoomControls(false)
        return
      }
      const rect = section.getBoundingClientRect()
      setFloatingRoomControls(rect.top < 100 && rect.bottom > 240)
    }
    update()
    window.addEventListener('scroll', update, true)
    window.addEventListener('resize', update)
    document.addEventListener('toggle', update, true)
    return () => {
      window.removeEventListener('scroll', update, true)
      window.removeEventListener('resize', update)
      document.removeEventListener('toggle', update, true)
    }
  }, [])
  const [savedEmailDraft, setSavedEmailDraft] = useState(JSON.stringify(quote.firmQuoteDraft))
  const [savedOffer, setSavedOffer] = useState(quote.finalDocument?.firmQuoteDraft.machineClean)
  const [acceptedVersionEmailed, setAcceptedVersionEmailed] = useState(Boolean(quote.sentAt))
  const [reviewedEmailKey, setReviewedEmailKey] = useState('')
  const [finalPublished, setFinalPublished] = useState(Boolean(quote.finalDocument))
  const [documentVersion, setDocumentVersion] = useState(quote.finalDocumentVersion ?? quote.finalDocument?.version ?? null)
  const [previewMode, setPreviewMode] = useState(false)
  const [saveState, setSaveState] = useState<{ saving: boolean; message: string | null; error: string | null }>({
    saving: false,
    message: null,
    error: null,
  })
  const [previewHighlighted, setPreviewHighlighted] = useState(false)
  const previewRef = useRef<HTMLElement | null>(null)
  const [scopeAction, setScopeAction] = useState<{ busy: boolean; message: string | null; error: string | null }>({
    busy: false,
    message: null,
    error: null,
  })
  const [quoteEmailAction, setQuoteEmailAction] = useState<{ busy: boolean; message: string | null; error: string | null }>({
    busy: false,
    message: null,
    error: null,
  })
  const [quoteEmailPreview, setQuoteEmailPreview] = useState<{ from: string; to: string; cc?: string[]; replyTo: string; subject: string; html: string } | null>(null)
  const [quoteEmailPreviewBusy, setQuoteEmailPreviewBusy] = useState(false)
  const [quoteEmailComposerOpen, setQuoteEmailComposerOpen] = useState(false)
  const [quoteEmailRich, setQuoteEmailRich] = useState({ html: '', document: null as Record<string, unknown> | null })
  const [quoteEmailDraft, setQuoteEmailDraft] = useState({
    to: quote.finalDocument?.inputs.email ?? quote.inputs.email,
    subject: `Your ${quote.hasPreviousQuoteEmail ? 'updated ' : ''}Secure Cleaning quote — ${quote.quoteRef}`,
    message: `Following our review of your requirements, your ${quote.hasPreviousQuoteEmail ? 'updated ' : ''}quote is ready to view online.`,
  })

  const [quoteTemplateCanEdit, setQuoteTemplateCanEdit] = useState(false)
  const [quoteTemplateReset, setQuoteTemplateReset] = useState(0)
  async function loadQuoteTemplate() {
    setQuoteEmailPreview(null)
    setQuoteEmailPreviewBusy(true)
    try {
      const response = await fetch('/api/quote-email-template', { cache: 'no-store' })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Unable to load template.')
      const draft = mergeQuoteEmailDraft(data.template, { quote_ref: quote.quoteRef, business_name: quote.finalDocument?.inputs.businessName || quote.inputs.businessName || '' })
      setQuoteEmailDraft(current => ({ ...current, subject: quote.hasPreviousQuoteEmail ? draft.subject : firstQuoteWording(draft.subject), message: quote.hasPreviousQuoteEmail ? draft.body : firstQuoteWording(draft.body) }))
      setQuoteEmailRich({ html: quote.hasPreviousQuoteEmail ? draft.bodyHtml : firstQuoteWording(draft.bodyHtml), document: null })
      setQuoteTemplateCanEdit(data.canEdit === true)
      setQuoteTemplateReset(key => key + 1)
    } catch (error) { setQuoteEmailAction({ busy: false, message: null, error: error instanceof Error ? error.message : 'Unable to load template.' }) }
    finally { setQuoteEmailPreviewBusy(false) }
  }

  const derivedInputs = useMemo(() => deriveQuoteInputsFromRooms(firmQuoteDraft, roomTypeConfig), [firmQuoteDraft, roomTypeConfig])
  const preview = useMemo(() => buildFirmQuotePreview(firmQuoteDraft, pricingConfig, roomTypeConfig), [firmQuoteDraft, pricingConfig, roomTypeConfig])
  const roomPricingBreakdown = useMemo(
    () => getRoomPricingBreakdown(firmQuoteDraft, pricingConfig, roomTypeConfig),
    [firmQuoteDraft, pricingConfig, roomTypeConfig]
  )
  const roomAreas = useMemo(() => getRoomAreaAllocations(firmQuoteDraft, roomTypeConfig), [firmQuoteDraft, roomTypeConfig])
  const roomTypeOptions = useMemo(
    () => roomTypeConfig.roomTypes
      .map((roomType) => [roomType.id as WorkflowRoomType, roomType.label] as const)
      .sort((a, b) => a[1].localeCompare(b[1], 'en-AU', { sensitivity: 'base', numeric: true })),
    [roomTypeConfig]
  )
  const savedQuoteOptions = useMemo(() => getSavedQuoteOptions(roomTypeConfig), [roomTypeConfig])
  const offer = firmQuoteDraft.machineClean
  const offerError = machineCleanError(offer, derivedInputs, quote.inputs.city)
  const emailReviewKey = JSON.stringify([documentVersion, quoteEmailDraft, quoteEmailRich, offer])
  const acceptedEmailNeedsSave = JSON.stringify(firmQuoteDraft) !== savedEmailDraft || !finalPublished
  const isAcceptedFinal = quote.status === 'accepted' || firmQuoteDraft.status === 'accepted'
  const canReviseFinal = (finalPublished || isAcceptedFinal) && (!isAcceptedFinal || canReviseAcceptedFinal)
  const acceptedEditingLocked = isAcceptedFinal && !canReviseFinal

  // Keep an unsaved revision (including removal) out of a saved-version email.
  const offerNeedsSave = finalPublished && Boolean(offer || savedOffer) && acceptedEmailNeedsSave
  const emailBlocked = Boolean(offerError) || offerNeedsSave ||
    (isAcceptedFinal && (acceptedEmailNeedsSave || acceptedVersionEmailed))
  const previewRequired = (Boolean(offer) || isAcceptedFinal) && reviewedEmailKey !== emailReviewKey

  function updateMachineClean(machineClean?: MachineClean) {
    setFirmQuoteDraft(current => ({ ...current, machineClean }))
    setSaveState({ saving: false, message: null, error: null })
    setReviewedEmailKey('')
    setQuoteEmailPreview(null)
    setQuoteEmailComposerOpen(false)
    setQuoteEmailAction({ busy: false, message: null, error: null })
  }

  function openPreview(options?: { smooth?: boolean }) {
    const behavior = options?.smooth === false ? 'auto' : 'smooth'
    setPreviewMode(true)
    setPreviewHighlighted(true)
    window.requestAnimationFrame(() => {
      window.requestAnimationFrame(() => {
        window.scrollTo({ top: 0, behavior })
        previewRef.current?.scrollIntoView({ behavior, block: 'start' })
        previewRef.current?.focus()
        if (window.location.hash !== '#firm-quote-preview') {
          window.history.replaceState(null, '', '#firm-quote-preview')
        }
      })
    })
    window.setTimeout(() => setPreviewHighlighted(false), 2200)
  }

  function closePreview() {
    setPreviewMode(false)
    if (window.location.hash === '#firm-quote-preview') {
      window.history.replaceState(null, '', window.location.pathname + window.location.search)
    }
  }

  async function getScopeUrl() {
    const variant = finalPublished || firmQuoteDraft.status === 'sent' ? 'final' : 'remote_review'
    const response = await fetch(`/api/quote/${encodeURIComponent(quote.quoteRef)}/access`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ variant }),
    })
    const result = await response.json()
    if (!response.ok || !result.token) throw new Error(result.error || 'Unable to create the link.')
    return `${window.location.origin}/scope/${quote.quoteRef}?${new URLSearchParams({ variant, access: result.token })}`
  }

  async function copyScopeLink() {
    setScopeAction({ busy: true, message: null, error: null })
    try {
      if (typeof ClipboardItem !== 'undefined') {
        const link = getScopeUrl().then((url) => new Blob([url], { type: 'text/plain' }))
        await navigator.clipboard.write([new ClipboardItem({ 'text/plain': link })])
      } else {
        await navigator.clipboard.writeText(await getScopeUrl())
      }
      setScopeAction({ busy: false, message: 'Client scope link copied.', error: null })
    } catch (error) {
      setScopeAction({ busy: false, message: null, error: error instanceof Error ? error.message : 'Your browser did not allow the link to be copied.' })
    }
  }

  async function sendScopeLink() {
    setScopeAction({ busy: true, message: null, error: null })

    try {
      const response = await fetch('/api/admin/ops', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'quote.scopeResend', quoteRef: quote.quoteRef }),
      })
      const result = await response.json()
      if (!response.ok || !result.success) throw new Error(result.error || 'Failed to send the scope link.')
      setScopeAction({ busy: false, message: `Scope link sent to ${quote.inputs.email}.`, error: null })
    } catch (error) {
      setScopeAction({
        busy: false,
        message: null,
        error: error instanceof Error ? error.message : 'Failed to send the scope link.',
      })
    }
  }

  async function previewQuoteEmail() {
    if (emailBlocked) return
    setReviewedEmailKey('')
    setQuoteEmailPreview(null)
    setQuoteEmailPreviewBusy(true)
    setQuoteEmailAction({ busy: false, message: null, error: null })
    try {
      const response = await fetch(updatedQuoteApiPath, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...quoteEmailDraft, messageHtml: quoteEmailRich.html, messageDocument: quoteEmailRich.document, previewOnly: true, expectedDocumentVersion: documentVersion ?? undefined }),
      })
      const result = await response.json()
      if (!response.ok || !result.success || !result.preview) throw new Error(result.error || 'Unable to preview the email.')
      setQuoteEmailPreview(result.preview)
      setReviewedEmailKey(emailReviewKey)
    } catch (error) {
      setQuoteEmailAction({ busy: false, message: null, error: error instanceof Error ? error.message : 'Unable to preview the email.' })
    } finally { setQuoteEmailPreviewBusy(false) }
  }

  async function sendUpdatedQuote() {
    if (emailBlocked || previewRequired) return
    setQuoteEmailAction({ busy: true, message: null, error: null })

    try {
      const response = await fetch(updatedQuoteApiPath, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...quoteEmailDraft, expectedDocumentVersion: documentVersion ?? undefined, quoteRequestConfirmed, messageHtml: quoteEmailRich.html, messageDocument: quoteEmailRich.document }),
      })
      const result = await response.json()
      if (!response.ok || !result.success) throw new Error(result.error || 'Failed to email the updated quote.')
      setQuoteEmailComposerOpen(false)
      setFirmQuoteDraft((current) => ({ ...current, status: isAcceptedFinal ? 'accepted' : 'sent' }))
      if (isAcceptedFinal) setAcceptedVersionEmailed(true)
      setQuoteEmailAction({ busy: false, message: `Updated quote emailed to ${quoteEmailDraft.to}.`, error: null })
    } catch (error) {
      setQuoteEmailAction({
        busy: false,
        message: null,
        error: error instanceof Error ? error.message : 'Failed to email the updated quote.',
      })
    }
  }

  async function openFinalQuoteEmail() {
    if (firmQuoteDraft.status === 'sent' || emailBlocked) return
    if (finalPublished) {
      if (!quoteTemplateReset) await loadQuoteTemplate()
      setQuoteEmailComposerOpen(true)
      return
    }

    const reviewedDraft: FirmQuoteDraft = {
      ...firmQuoteDraft,
      status: 'reviewed',
      revisedInputs: derivedInputs,
    }
    const readiness = getFinalQuoteReadiness(reviewedDraft)
    if (!readiness.ready) {
      setQuoteEmailAction({ busy: false, message: null, error: readiness.errors[0] })
      return
    }

    setQuoteEmailAction({ busy: true, message: null, error: null })
    try {
      const response = await fetch(workflowApiPath, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inspectionReport, firmQuoteDraft: reviewedDraft }),
      })
      const result = await response.json()
      if (!response.ok || !result.success || result.status !== 'reviewed') {
        throw new Error(result.error || 'The final quote could not be prepared for sending.')
      }

      if (!quoteTemplateReset) await loadQuoteTemplate()
      setFirmQuoteDraft(reviewedDraft)
      setSavedEmailDraft(JSON.stringify(reviewedDraft))
      setSavedOffer(reviewedDraft.machineClean)
      setDocumentVersion(result.documentVersion ?? 1)
      setReviewedEmailKey('')
      setFinalPublished(true)
      setQuoteEmailDraft((current) => ({ ...current, to: derivedInputs.email.trim().toLowerCase() }))
      setQuoteEmailComposerOpen(true)
      setSaveState({ saving: false, message: 'Final quote saved. Review the email before sending. Any further changes need a saved revision.', error: null })
      setQuoteEmailAction({ busy: false, message: 'Final quote prepared. Review the email below, then send it to the client.', error: null })
    } catch (error) {
      setQuoteEmailAction({
        busy: false,
        message: null,
        error: error instanceof Error ? error.message : 'The final quote could not be prepared for sending.',
      })
    }
  }

  async function reconcileDelivery(resolution: 'confirmed_rejected' | 'confirmed_accepted') {
    setQuoteEmailAction({ busy: true, message: null, error: null })
    try {
      const path = `/api/admin/quotes/${quote.quoteRef}/send/reconcile`
      const inspect = await fetch(path)
      const inspected = await inspect.json()
      if (!inspect.ok || !inspected.success) throw new Error(inspected.error || 'Unable to inspect delivery status.')
      if (!inspected.attempt) throw new Error('There is no unresolved delivery attempt for this quote.')
      const evidence = window.prompt('Enter the provider evidence or support reference used to confirm this outcome:')?.trim()
      if (!evidence) throw new Error('Provider evidence is required before reconciliation.')
      const response = await fetch(path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ attemptId: inspected.attempt.id, resolution, evidence, providerMessageId: inspected.attempt.provider_message_id }),
      })
      const result = await response.json()
      if (!response.ok || !result.success) throw new Error(result.error || 'Delivery reconciliation failed.')
      if (resolution === 'confirmed_accepted') {
        setFirmQuoteDraft((current) => ({ ...current, status: isAcceptedFinal ? 'accepted' : 'sent' }))
        if (isAcceptedFinal) setAcceptedVersionEmailed(true)
      }
      setQuoteEmailAction({ busy: false, message: resolution === 'confirmed_accepted' ? isAcceptedFinal ? 'Delivery confirmed. The quote remains accepted.' : 'Delivery confirmed and quote finalized as sent.' : 'Provider rejection confirmed. The quote can be retried safely.', error: null })
    } catch (error) {
      setQuoteEmailAction({ busy: false, message: null, error: error instanceof Error ? error.message : 'Delivery reconciliation failed.' })
    }
  }

  async function handleSave(previewAfterSave = true) {
    if (offerError) {
      setSaveState({ saving: false, message: null, error: offerError })
      return
    }
    setSaveState({ saving: true, message: null, error: null })

    try {
      const isRevision = finalPublished
      const initializeAccepted = isAcceptedFinal && !isRevision
      if (initializeAccepted && !canReviseAcceptedFinal) throw new Error('Only the owner can correct an accepted quote.')
      if (isRevision && (!canReviseFinal || !documentVersion)) {
        throw new Error('This final quote cannot be revised from the workbench.')
      }
      const submittedDraft: FirmQuoteDraft = {
        ...firmQuoteDraft,
        status: isAcceptedFinal ? 'accepted' : isRevision ? 'reviewed' : firmQuoteDraft.status,
        revisedInputs: derivedInputs,
      }
      const response = await fetch(workflowApiPath, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          inspectionReport,
          firmQuoteDraft: submittedDraft,
          revision: isRevision,
          initializeAccepted,
          expectedUpdatedAt: initializeAccepted ? quote.updatedAt : undefined,
          expectedDocumentVersion: isRevision ? documentVersion : undefined,
        }),
      })

      const result = await response.json()
      if (!response.ok || !result.success) {
        throw new Error(result.error || 'Failed to save workflow.')
      }

      const savedDraft = result.status === 'accepted' ? { ...submittedDraft, status: 'accepted' as const } : submittedDraft
      setFirmQuoteDraft(savedDraft)
      setSavedEmailDraft(JSON.stringify(savedDraft))
      setSavedOffer(savedDraft.machineClean)
      setAcceptedVersionEmailed(false)
      setReviewedEmailKey('')
      setQuoteEmailPreview(null)
      if (Number.isInteger(result.documentVersion)) setDocumentVersion(result.documentVersion)
      if (result.status === 'reviewed' || result.status === 'accepted') setFinalPublished(true)
      if (result.status === 'reviewed' || result.status === 'accepted') {
        setQuoteEmailDraft((current) => ({ ...current, to: derivedInputs.email.trim().toLowerCase() }))
      }
      setSaveState({
        saving: false,
        message: result.revised
          ? result.status === 'accepted'
            ? `Accepted quote correction version ${result.documentVersion} saved. The quote remains accepted and the client quote and scope now use this version.`
            : `Revised final quote version ${result.documentVersion} saved. The client scope now uses this version; resend the final quote when ready.`
          : result.status === 'reviewed'
          ? 'Final quote saved. Review the email before sending. Any further changes need a saved revision.'
          : 'Inspection summary and firm quote draft saved.',
        error: null,
      })
      if (previewAfterSave) openPreview()
    } catch (error) {
      setSaveState({
        saving: false,
        message: null,
        error: error instanceof Error ? error.message : 'Failed to save workflow.',
      })
    }
  }

  function updateDraftInput<K extends keyof QuoteInputs>(key: K, value: QuoteInputs[K]) {
    setFirmQuoteDraft((current) => ({
      ...current,
      revisedInputs: {
        ...current.revisedInputs,
        [key]: value,
      },
    }))
  }

  function updateRoom(roomId: string, patch: Partial<WorkflowRoomItem>) {
    setFirmQuoteDraft((current) => ({
      ...current,
      roomItems: current.roomItems.map((room) => (
        room.id === roomId
          ? {
              ...room,
              ...patch,
              label:
                patch.type && (!patch.label || patch.label === room.label)
                  ? getRoomTypeConfigById(roomTypeConfig, patch.type)?.defaultLabel
                    ?? getRoomTypeConfigById(roomTypeConfig, patch.type)?.label
                    ?? room.label
                  : patch.label ?? room.label,
            }
          : room
      )),
    }))
  }

  const orderedEntries = quoteEntries(firmQuoteDraft.roomItems, firmQuoteDraft.sectionTitles)

  function moveRoom(roomId: string, targetId: string) {
    setFirmQuoteDraft((current) => ({
      ...current,
      ...moveQuoteEntry(current.roomItems, current.sectionTitles ?? [], roomId, targetId),
    }))
    setRoomEditMessage('Room order updated. Save the quote to update the scope order.')
  }

  function expandRoom(details: HTMLDetailsElement) {
    const container = details.closest('[data-quote-rooms]')
    container?.querySelectorAll<HTMLDetailsElement>('[data-room-panel]').forEach(panel => {
      if (panel !== details) panel.open = false
    })
    details.open = true
  }

  function duplicateRoom(roomId: string) {
    const newId = `room-${crypto.randomUUID()}`
    setFirmQuoteDraft((current) => ({
      ...current,
      roomItems: duplicateQuoteRoom(current.roomItems, roomId, newId),
    }))
    setRoomEditMessage('Room duplicated below the original with all settings copied. Rename it, then save the quote.')
    window.requestAnimationFrame(() => {
      const details = document.getElementById(`quote-room-${newId}`) as HTMLDetailsElement | null
      if (!details) return
      expandRoom(details)
      const label = details.querySelector<HTMLInputElement>('[data-room-label]')
      label?.focus()
      label?.select()
    })
  }

  function addSectionTitle() {
    const id = `section-${crypto.randomUUID()}`
    setFirmQuoteDraft(current => ({ ...current, sectionTitles: [...(current.sectionTitles ?? []), { id, label: 'New section', beforeRoomId: null }] }))
    document.querySelectorAll<HTMLDetailsElement>('[data-room-panel]').forEach(panel => { panel.open = false })
    window.requestAnimationFrame(() => {
      const input = document.getElementById(id) as HTMLInputElement | null
      input?.scrollIntoView({ block: 'center' })
      input?.focus({ preventScroll: true })
      input?.select()
    })
  }

  function addRoom(type: WorkflowRoomType = 'office') {
    const initialRoom = createRoomItem(type, roomTypeConfig)
    const room = selectWorkflowRoomMoppingRate(initialRoom, roomTypeConfig, initialRoom.moppingRateCode ?? 'mopping')
    setFirmQuoteDraft((current) => ({
      ...current,
      roomItems: [...current.roomItems, room],
      sectionTitles: current.sectionTitles?.map(section => section.beforeRoomId === null ? { ...section, beforeRoomId: room.id } : section),
    }))
    window.requestAnimationFrame(() => {
      const details = document.getElementById(`quote-room-${room.id}`) as HTMLDetailsElement | null
      if (!details) return
      expandRoom(details)
      details.scrollIntoView({ block: 'start' })
      const label = details.querySelector<HTMLInputElement>('[data-room-label]')
      label?.focus({ preventScroll: true })
      label?.select()
    })
  }

  function removeRoom(roomId: string) {
    setFirmQuoteDraft((current) => ({
      ...current,
      roomItems: current.roomItems.length > 1
        ? current.roomItems.filter((room) => room.id !== roomId)
        : current.roomItems,
      sectionTitles: current.roomItems.length > 1 ? current.sectionTitles?.map(section => section.beforeRoomId === roomId
        ? { ...section, beforeRoomId: current.roomItems[current.roomItems.findIndex(room => room.id === roomId) + 1]?.id ?? null } : section) : current.sectionTitles,
    }))
  }

  function addSystemMetricField(room: WorkflowRoomItem, fieldId: string) {
    const option = savedQuoteOptions.find(candidate => candidate.value === fieldId)
    if (!option) return
    if (option.rate) {
      const type = getWorkflowRoomTypeConfig(room, roomTypeConfig)
      if ((room.quoteTasks?.length ?? 0) >= 100 || (type && getRoomScopeTaskDefinitions(type).length >= 100)) {
        window.alert('This room has reached its task limit.')
        return
      }
      updateRoom(room.id, appendGlobalQuoteTask(room, roomTypeConfig, option.rate.code, `quote-task-${crypto.randomUUID()}`))
      setRoomEditMessage(`${option.label} added under Tasks included in this room. Save the quote to keep it.`)
      return
    }
    const field = option.field
    if (!field) return
    if ((room.customMetricFields ?? []).length >= 20 || getWorkflowRoomMetricFields(room, roomTypeConfig).length >= 30) {
      window.alert('This room has reached its extra-field limit. Add another room to include more fields.')
      return
    }
    const id = `saved_${crypto.randomUUID()}`
    updateRoom(room.id, appendSavedQuoteField(room, field, id))
  }

  function removeMetricField(room: WorkflowRoomItem, fieldId: string) {
    const isCustom = (room.customMetricFields ?? []).some((field) => field.id === fieldId)
    const metrics = { ...(room.metrics ?? {}) }
    delete metrics[fieldId]
    updateRoom(room.id, isCustom ? {
      customMetricFields: (room.customMetricFields ?? []).filter((field) => field.id !== fieldId),
      metrics,
    } : {
      excludedMetricFieldIds: [...new Set([...(room.excludedMetricFieldIds ?? []), fieldId])],
      metrics,
    })
  }

  function updateCustomMetricField(room: WorkflowRoomItem, fieldId: string, patch: Partial<RoomMetricFieldConfig>) {
    const custom = (room.customMetricFields ?? []).some(field => field.id === fieldId)
    if (!custom) {
      const field = getWorkflowRoomMetricFields(room, roomTypeConfig).find(candidate => candidate.id === fieldId)
      if (!field) return
      if ((room.customMetricFields ?? []).length >= 20 || new Set([...(room.excludedMetricFieldIds ?? []), fieldId]).size > 30) {
        window.alert('This room has reached its editable extra-field limit. Remove an unused extra or add another room.')
        return
      }
      updateRoom(room.id, overrideIncludedQuoteField(room, field, patch))
      return
    }
    updateRoom(room.id, {
      customMetricFields: (room.customMetricFields ?? []).map((field) => field.id === fieldId ? { ...field, ...patch } : field),
    })
  }

  const previewSection = (
    <section
      id="firm-quote-preview"
      ref={previewRef}
      tabIndex={-1}
      className={`rounded-2xl border bg-white p-6 shadow-sm transition-all ${
        previewHighlighted ? 'border-green-400 ring-4 ring-green-100' : 'border-gray-200'
      }`}
      style={{ scrollMarginTop: '96px' }}
    >
      <div className="flex items-start justify-between gap-4 mb-4">
        <div>
          <h2 className="text-xl font-bold" style={{ color: '#1a2744' }}>Client Quote Preview</h2>
          <p className="text-sm text-gray-600 mt-1">
            This is the simplified firm quote view generated from the room schedule and summary fields.
          </p>
          {saveState.message ? (
            <div className="mt-3 inline-flex rounded-full border border-green-200 bg-green-50 px-3 py-1 text-xs font-semibold text-green-700">
              Preview refreshed
            </div>
          ) : null}
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          {canReviseFinal ? (
            <button
              type="button"
              onClick={() => handleSave()}
              disabled={saveState.saving || quoteEmailAction.busy || quoteEmailPreviewBusy || Boolean(offerError)}
              className="rounded-lg bg-green-600 px-3 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60"
            >
              {saveState.saving ? 'Saving revised final…' : isAcceptedFinal ? 'Save accepted correction' : 'Save revised final'}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => window.open(`/scope/${quote.quoteRef}${finalPublished || firmQuoteDraft.status === 'sent' ? '?variant=final' : ''}`, '_blank', 'noopener,noreferrer')}
            className="rounded-lg bg-teal-700 px-3 py-2 text-sm font-semibold text-white hover:bg-teal-800"
          >
            Open client view
          </button>
          <button
            type="button"
            onClick={copyScopeLink}
            disabled={scopeAction.busy}
            className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-semibold text-gray-700"
          >
            Copy link
          </button>
          {canEmailScope ? (
            <button
              type="button"
              onClick={sendScopeLink}
              disabled={scopeAction.busy}
              className="rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm font-semibold text-green-700 disabled:cursor-not-allowed disabled:opacity-60"
            >
              {scopeAction.busy ? 'Sending...' : 'Email scope link'}
            </button>
          ) : null}
          {canEmailUpdatedQuote ? (
            <button
              type="button"
              onClick={() => quoteEmailComposerOpen ? setQuoteEmailComposerOpen(false) : void openFinalQuoteEmail()}
              disabled={quoteEmailAction.busy || saveState.saving || firmQuoteDraft.status === 'sent' || (!quoteEmailComposerOpen && emailBlocked)}
              className="rounded-lg border border-green-200 bg-green-600 px-3 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60"
            >
              {quoteEmailAction.busy ? quoteEmailComposerOpen ? 'Sending...' : 'Preparing final quote...' : quoteEmailComposerOpen ? 'Close email' : isAcceptedFinal ? acceptedVersionEmailed ? 'Accepted revision emailed' : 'Email revised accepted quote' : firmQuoteDraft.status === 'sent' ? 'Final quote sent' : finalPublished ? 'Edit quote email' : 'Prepare final quote & email'}
            </button>
          ) : null}
          {canReconcileDelivery && finalPublished ? (
            <>
              <button type="button" onClick={() => reconcileDelivery('confirmed_accepted')} disabled={quoteEmailAction.busy} className="rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-semibold text-blue-800 disabled:opacity-60">Confirm provider delivery</button>
              <button type="button" onClick={() => reconcileDelivery('confirmed_rejected')} disabled={quoteEmailAction.busy} className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm font-semibold text-amber-800 disabled:opacity-60">Confirm provider rejection</button>
            </>
          ) : null}
          {!previewMode ? (
            <button
              type="button"
              onClick={() => openPreview()}
              className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-semibold text-gray-700"
            >
              Focus preview
            </button>
          ) : null}
          <button
            type="button"
            onClick={closePreview}
            className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-semibold text-gray-700"
          >
            Back to editor
          </button>
        </div>
      </div>
      {scopeAction.message ? <div className="mb-4 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-800">{scopeAction.message}</div> : null}
      {scopeAction.error ? <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{scopeAction.error}</div> : null}
      {offerError ? <p role="alert" className="mb-4 text-sm text-red-800">{offerError}</p> : null}
      {offerNeedsSave && !isAcceptedFinal ? <p className="mb-4 text-sm text-amber-800">Save the revised final before previewing or sending the email.</p> : null}
      {isAcceptedFinal && acceptedEmailNeedsSave ? <p className="mb-4 text-sm text-amber-800">Save accepted correction first, then email the saved revision. Preview the email before sending.</p> : null}
      {quoteEmailAction.message ? <div className="mb-4 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-800">{quoteEmailAction.message}</div> : null}
      {quoteEmailAction.error ? <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{quoteEmailAction.error}</div> : null}
      {canReviseFinal ? (
        <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900">
          This preview reflects the current editor values. Use <strong>{isAcceptedFinal ? 'Save accepted correction' : 'Save revised final'}</strong> to update the client quote and scope; the previous version stays in history and no email is sent automatically.
        </div>
      ) : null}
      {canEmailUpdatedQuote && quoteEmailComposerOpen ? (
        <div className="mb-5 rounded-xl border border-green-200 bg-green-50 p-4">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h3 className="font-semibold text-gray-900">{isAcceptedFinal ? 'Email revised accepted quote' : quote.hasPreviousQuoteEmail ? 'Email updated quote' : 'Email quote'}</h3>
              {isAcceptedFinal ? <p className="text-sm text-gray-600">Preview the email before sending. This sends the saved correction and keeps the quote accepted.</p> : null}
              <p className="mt-1 text-sm text-gray-600">Edit the subject and formatted message before previewing. Pricing, quote links and the terms PDF are added automatically. Nothing is sent until you choose Send final quote.</p>
            </div>
            <button
              type="button"
              onClick={() => { setQuoteEmailPreview(null); setQuoteEmailComposerOpen(false) }}
              disabled={quoteEmailPreviewBusy || quoteEmailAction.busy}
              className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-semibold text-gray-700"
            >
              Cancel
            </button>
          </div>
          <button type="button" disabled={quoteEmailPreviewBusy || quoteEmailAction.busy} onClick={() => void loadQuoteTemplate()} className="mt-3 rounded-lg border px-3 py-2 text-sm">Replace message with saved template</button>
          {quoteTemplateCanEdit ? <QuoteEmailTemplateEditor /> : null}
          <div className="mt-4 grid gap-4 md:grid-cols-2">
            <label className="text-sm font-semibold text-gray-700">
              To
              <input
                type="email"
                value={quoteEmailDraft.to}
                readOnly
                className="mt-1 w-full cursor-not-allowed rounded-lg border border-gray-300 bg-gray-100 px-3 py-2 font-normal text-gray-900"
              />
              <span className="mt-1 block text-xs font-normal text-gray-500">Recipient is locked to the reviewed final document.</span>
            </label>
            <label className="text-sm font-semibold text-gray-700">
              Subject
              <input
                type="text"
                value={quoteEmailDraft.subject}
                disabled={quoteEmailPreviewBusy || quoteEmailAction.busy}
                onChange={(event) => { setQuoteEmailPreview(null); setQuoteEmailDraft((current) => ({ ...current, subject: event.target.value })) }}
                className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 font-normal text-gray-900"
              />
            </label>
          </div>
          {offer && !offerError ? (
            <div className="my-4">
              <p className="mb-2 text-sm font-medium text-teal-900">Included automatically below the price. Preview the email before sending.</p>
              <MachineCleanSummary offer={offer} />
            </div>
          ) : null}
          <RichEmailEditor mergeFields={[INDUSTRY_MERGE_FIELD]} value={createRichEmailContent({ text: quoteEmailDraft.message, ...quoteEmailRich })} resetKey={`quote-email-${quote.quoteRef}-${quoteTemplateReset}`} disabled={quoteEmailPreviewBusy || quoteEmailAction.busy} label="Message" onChange={content => { setQuoteEmailPreview(null); setQuoteEmailDraft(current => ({ ...current, message: content.text })); setQuoteEmailRich({ html: content.html, document: content.document }) }} />
          <label className="mt-3 flex items-start gap-3 text-sm text-gray-700">
            <input type="checkbox" checked={quoteRequestConfirmed} onChange={e => setQuoteRequestConfirmed(e.target.checked)} className="mt-1 h-4 w-4" />
            <span>The client requested this quote and supplied this mobile number for quote contact. I have explained that Secure Cleaning may send an SMS when the quote is emailed, and that they can reply STOP or request email-only contact. Record this quote request as the SMS permission basis. Existing opt-outs remain in force. <a href="/terms" target="_blank" rel="noopener noreferrer" className="underline">View terms</a>.</span>
          </label>
          <EmailPreviewModal open={Boolean(quoteEmailPreview)} title="Final quote email preview" subject={quoteEmailPreview?.subject ?? ''} from={quoteEmailPreview?.from} to={quoteEmailPreview?.to} cc={quoteEmailPreview?.cc?.join(', ')} replyTo={quoteEmailPreview?.replyTo} html={quoteEmailPreview?.html ?? ''} attachments={[{ filename: 'Quote & Service Terms.pdf', url: QUOTE_TERMS_PDF_PATH }]} onClose={() => setQuoteEmailPreview(null)} />
          <div className="mt-3 flex justify-end gap-3">
            <button type="button" onClick={() => void previewQuoteEmail()} disabled={quoteEmailPreviewBusy || quoteEmailAction.busy || saveState.saving || emailBlocked} className="rounded-lg border border-green-700 bg-white px-4 py-2 text-sm font-semibold text-green-800 disabled:opacity-60">{quoteEmailPreviewBusy ? 'Preparing preview...' : 'Preview email'}</button>
            <button
              type="button"
              onClick={sendUpdatedQuote}
              disabled={quoteEmailPreviewBusy || quoteEmailAction.busy || saveState.saving || emailBlocked || previewRequired}
              className="rounded-lg bg-green-600 px-4 py-2 text-sm font-semibold text-white disabled:cursor-not-allowed disabled:opacity-60"
            >
              {quoteEmailAction.busy ? 'Sending...' : isAcceptedFinal ? 'Send revised accepted quote' : 'Send final quote'}
            </button>
          </div>
        </div>
      ) : null}
      <div className="rounded-2xl border border-gray-200 bg-gray-50 p-5 space-y-5">
        <div>
          <div className="text-xs uppercase tracking-wide text-gray-500">Quote reference</div>
          <div className="font-mono font-semibold">{quote.quoteRef}</div>
        </div>
        <div>
          <div className="text-xs uppercase tracking-wide text-gray-500">Indicative confirmed pricing</div>
          <div className="text-3xl font-bold text-green-700">
            {preview.suggestedPrice
              ? formatCurrency(preview.suggestedPrice)
              : `${formatCurrency(preview.adjustedLow)} – ${formatCurrency(preview.adjustedHigh)}`}
          </div>
          <div className="text-sm text-gray-500 mt-1">Per visit · excl. GST · finalised after inspection review</div>
        </div>

        {offer && !offerError ? <MachineCleanSummary offer={offer} /> : null}
        <div>
          <div className="text-xs uppercase tracking-wide text-gray-500 mb-2">Quoted areas</div>
          <div className="space-y-2">
            {orderedEntries.map((room) => room.kind === 'section' ? (
              <h3 key={room.id} className="border-b-2 border-teal-700 pb-2 pt-6 text-xl font-bold text-teal-900">{room.label}</h3>
            ) : (
              <div key={room.id} className="rounded-xl bg-white border border-gray-200 px-4 py-3 text-sm text-gray-700">
                <div className="font-semibold" style={{ color: '#1a2744' }}>{room.label}</div>
                {room.description?.trim() ? <div className="mt-2 whitespace-pre-wrap text-gray-700">{room.description}</div> : null}
                <div className="text-gray-500 mt-1">
                  {(getRoomTypeConfigById(roomTypeConfig, room.type)?.label ?? room.type)} · Qty {room.quantity}
                  {getRoomTypeConfigById(roomTypeConfig, room.type)?.tracksSize && room.size > 0 ? ` · ${room.size} sqm each` : ''}
                  {room.floor > 1 ? ` · Floor ${room.floor}` : ''}
                </div>
                <ul className="mt-3 space-y-1.5">
                  {getCombinedRoomScopeTasks(room, roomTypeConfig, firmQuoteDraft.revisedInputs.frequency).map((task, index) => (
                    <li key={index} className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-3"><span className="flex gap-2"><span aria-hidden="true" className="text-teal-700">•</span><span className="min-w-0 break-words">{task.label}</span></span><span className="text-xs font-semibold text-gray-500">{getRoomTaskCadenceLabel(task.cadence)}</span></li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>

        {firmQuoteDraft.scopeSummary ? (
          <div>
            <div className="text-xs uppercase tracking-wide text-gray-500">Summary</div>
            <p className="mt-1 text-sm text-gray-700 whitespace-pre-wrap">{firmQuoteDraft.scopeSummary}</p>
          </div>
        ) : null}
        {firmQuoteDraft.inclusions ? (
          <div>
            <div className="text-xs uppercase tracking-wide text-gray-500">Included services</div>
            <p className="mt-1 text-sm text-gray-700 whitespace-pre-wrap">{firmQuoteDraft.inclusions}</p>
          </div>
        ) : null}
        {firmQuoteDraft.exclusions ? (
          <div>
            <div className="text-xs uppercase tracking-wide text-gray-500">Exclusions / assumptions</div>
            <p className="mt-1 text-sm text-gray-700 whitespace-pre-wrap">{firmQuoteDraft.exclusions}</p>
          </div>
        ) : null}
        {firmQuoteDraft.serviceCommentary ? (
          <div>
            <div className="text-xs uppercase tracking-wide text-gray-500">Commentary</div>
            <p className="mt-1 text-sm text-gray-700 whitespace-pre-wrap">{firmQuoteDraft.serviceCommentary}</p>
          </div>
        ) : null}
      </div>
    </section>
  )

  if (previewMode) {
    return (
      <div className="space-y-6">
        {saveState.message ? (
          <div className="rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800">
            {saveState.message}
          </div>
        ) : null}
        {saveState.error ? (
          <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
            {saveState.error}
          </div>
        ) : null}
        {previewSection}
      </div>
    )
  }

  return (
    <div className="space-y-5">
      <QuoteSmsPanel quoteRef={quote.quoteRef} />
      <div className="grid gap-6">
        <div className="contents">
          <details open className="order-1 rounded-xl border border-gray-200 bg-white p-4 shadow-sm sm:p-5">
            <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">
              <div className="flex items-center justify-between gap-4">
                <h2 className="text-xl font-bold" style={{ color: '#1a2744' }}>Original Remote Quote</h2>
                <span className="text-sm font-semibold text-gray-500">Expand / collapse</span>
              </div>
            </summary>
            <div className="mt-4">
            <div className="grid gap-4 sm:grid-cols-2 text-sm">
              <div>
                <div className="text-gray-500">Business</div>
                <div className="font-semibold">{quote.inputs.businessName}</div>
              </div>
              <div>
                <div className="text-gray-500">Contact</div>
                <div className="font-semibold">{quote.inputs.contactName}</div>
              </div>
              <div>
                <div className="text-gray-500">Location</div>
                <div className="font-semibold">
                  {[quote.inputs.suburb, quote.inputs.postcode].filter(Boolean).join(' ')} · {quote.inputs.city}
                </div>
              </div>
              <div>
                <div className="text-gray-500">Premises</div>
                <div className="font-semibold">
                  {labelForPremises(quote.inputs.premisesType)} · {quote.inputs.floorArea} sqm
                </div>
              </div>
              <div>
                <div className="text-gray-500">Frequency</div>
                <div className="font-semibold">{labelForFrequency(quote.inputs.frequency)}</div>
              </div>
              <div>
                <div className="text-gray-500">Time preference</div>
                <div className="font-semibold">{labelForTime(quote.inputs.timePreference)}</div>
              </div>
              <div>
                <div className="text-gray-500">Instant estimate</div>
                <div className="font-semibold">{originalSummary(quote.result)}</div>
              </div>
              <div>
                <div className="text-gray-500">Status</div>
                <div className="font-semibold capitalize">{quote.status}</div>
              </div>
            </div>
            <div className="mt-4 rounded-xl bg-gray-50 p-4 text-sm text-gray-700">
              <div className="font-semibold mb-2">Original client notes</div>
              <div>{quote.inputs.notes?.trim() || 'No notes captured on the remote quote.'}</div>
            </div>
            </div>
          </details>

          <section className="order-3 rounded-2xl border border-gray-200 bg-white p-6 shadow-sm">
            <h2 className="text-xl font-bold mb-4" style={{ color: '#1a2744' }}>Inspection Summary</h2>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="text-sm">
                <span className="mb-1 block font-medium text-gray-700">Inspector name</span>
                <input
                  value={inspectionReport.inspectorName}
                  onChange={(event) => setInspectionReport((current) => ({ ...current, inspectorName: event.target.value }))}
                  className="w-full rounded-xl border border-gray-300 px-4 py-3"
                />
              </label>
              <label className="text-sm">
                <span className="mb-1 block font-medium text-gray-700">Inspection date</span>
                <input
                  type="date"
                  value={inspectionReport.inspectedAt}
                  onChange={(event) => setInspectionReport((current) => ({ ...current, inspectedAt: event.target.value }))}
                  className="w-full rounded-xl border border-gray-300 px-4 py-3"
                />
              </label>
              <label className="text-sm">
                <span className="mb-1 block font-medium text-gray-700">Site contact</span>
                <input
                  value={inspectionReport.siteContact}
                  onChange={(event) => setInspectionReport((current) => ({ ...current, siteContact: event.target.value }))}
                  className="w-full rounded-xl border border-gray-300 px-4 py-3"
                />
              </label>
              <label className="text-sm">
                <span className="mb-1 block font-medium text-gray-700">Recommended frequency</span>
                <select
                  value={inspectionReport.recommendedFrequency}
                  onChange={(event) => setInspectionReport((current) => ({ ...current, recommendedFrequency: event.target.value as InspectionReport['recommendedFrequency'] }))}
                  className="w-full rounded-xl border border-gray-300 px-4 py-3 bg-white"
                >
                  {frequencyOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
            </div>

            <div className="mt-4 space-y-4">
              <label className="block text-sm">
                <span className="mb-1 flex flex-wrap items-center gap-2 font-medium text-gray-700">
                  Inspection summary
                  <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-semibold text-amber-800">Internal only</span>
                </span>
                <textarea
                  value={inspectionReport.summary}
                  onChange={(event) => setInspectionReport((current) => ({ ...current, summary: event.target.value }))}
                  rows={5}
                  placeholder="Record access, parking, security, risks, exclusions, and follow-up actions needed by staff or the agent."
                  className="w-full rounded-xl border border-gray-300 px-4 py-3"
                />
                <span className="mt-1 block text-xs text-gray-500">This is operational information and is never shown in the client quote or scope.</span>
              </label>
            </div>
          </section>
        </div>

        <div className="contents">
          <details open className="order-2 rounded-2xl border border-gray-200 bg-white p-6 shadow-sm">
            <summary className="cursor-pointer list-none [&::-webkit-details-marker]:hidden">
              <div className="flex items-center justify-between gap-4">
                <div>
                  <h2 className="text-xl font-bold" style={{ color: '#1a2744' }}>Firm Quote Draft</h2>
                  <p className="text-sm text-gray-600 mt-1">
                    Build the scope by adding or removing room groups. The quote recalculates from the room schedule automatically.
                  </p>
                </div>
                <span className="text-sm font-semibold text-gray-500">Expand / collapse</span>
              </div>
            </summary>
            <div className="mt-4">
            {canReviseFinal ? (
              <div className="mb-4 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                {isAcceptedFinal ? (
                  <>This quote has been accepted. You can correct the firm quote below, then use <strong>Save accepted correction + open preview</strong>. The accepted status and prior document stay in history, while the live client quote and scope update immediately. Existing contract products, invoices, and agreements are not changed, and no email is sent automatically.</>
                ) : (
                  <>This quote already has a final document. You can update the firm quote below, then use <strong>Save revised final + open preview</strong>. The prior version is retained in history, the client scope changes only when you save, and no email is sent automatically.</>
                )}
              </div>
            ) : null}
            <label className="block text-sm">
              <span className="mb-1 block font-medium text-gray-700">Quote workflow status</span>
              <select
                value={firmQuoteDraft.status}
                disabled={finalPublished || firmQuoteDraft.status === 'sent' || firmQuoteDraft.status === 'accepted'}
                onChange={(event) => setFirmQuoteDraft((current) => ({ ...current, status: event.target.value as FirmQuoteDraft['status'] }))}
                className="w-full rounded-xl border border-gray-300 bg-white px-4 py-3 text-sm disabled:cursor-not-allowed disabled:bg-gray-100"
              >
                <option value="draft">Draft</option>
                <option value="reviewed">Reviewed</option>
                {firmQuoteDraft.status === 'sent' ? <option value="sent">Sent</option> : null}
                {firmQuoteDraft.status === 'accepted' ? <option value="accepted">Accepted</option> : null}
              </select>
              <span className="mt-1 block text-xs text-gray-500">Reviewed publishes and locks the final document. Sent is set only by the protected send action.</span>
            </label>

            <div className="grid gap-4 sm:grid-cols-2">
              <label className="text-sm">
                <span className="mb-1 block font-medium text-gray-700">Premises type</span>
                <select
                  value={firmQuoteDraft.revisedInputs.premisesType}
                  onChange={(event) => updateDraftInput('premisesType', event.target.value as QuoteInputs['premisesType'])}
                  className="w-full rounded-xl border border-gray-300 px-4 py-3 bg-white"
                >
                  {premisesOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <label className="text-sm">
                <span className="mb-1 block font-medium text-gray-700">Time preference</span>
                <select
                  value={firmQuoteDraft.revisedInputs.timePreference}
                  onChange={(event) => updateDraftInput('timePreference', event.target.value as QuoteInputs['timePreference'])}
                  className="w-full rounded-xl border border-gray-300 px-4 py-3 bg-white"
                >
                  {timeOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <label className="text-sm">
                <span className="mb-1 block font-medium text-gray-700">Frequency</span>
                <select
                  value={firmQuoteDraft.revisedInputs.frequency}
                  onChange={(event) => updateDraftInput('frequency', event.target.value as QuoteInputs['frequency'])}
                  className="w-full rounded-xl border border-gray-300 px-4 py-3 bg-white"
                >
                  {frequencyOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                </select>
              </label>
              <label className="text-sm">
                <span className="mb-1 block font-medium text-gray-700">Global mopping rate (min / sqm)</span>
                <div className="w-full rounded-xl border border-teal-100 bg-teal-50 px-4 py-3 font-semibold text-teal-800">
                  {getGlobalMoppingMinutesPerSqm(roomTypeConfig)}
                </div>
                <span className="mt-1 block text-xs text-gray-500">Standard rate from Pricing &amp; Rooms. Each area can select a different mopping rate below.</span>
              </label>
              <label className="text-sm">
                <span className="mb-1 block font-medium text-gray-700">Adjustment %</span>
                <input
                  type="number"
                  step="0.1"
                  value={firmQuoteDraft.pricingAdjustmentPercent}
                  onChange={(event) => setFirmQuoteDraft((current) => ({ ...current, pricingAdjustmentPercent: Number(event.target.value || 0) }))}
                  className="w-full rounded-xl border border-gray-300 px-4 py-3"
                />
              </label>
              <label className="text-sm">
                <span className="mb-1 block font-medium text-gray-700">Target price (optional)</span>
                <input
                  value={firmQuoteDraft.targetPrice}
                  onChange={(event) => setFirmQuoteDraft((current) => ({ ...current, targetPrice: event.target.value }))}
                  className="w-full rounded-xl border border-gray-300 px-4 py-3"
                />
              </label>
            </div>

            <div ref={roomSectionRef} className="mt-6 rounded-2xl border border-gray-200 p-4">
              <div className="mb-4">
                <div>
                  <h3 className="font-semibold" style={{ color: '#1a2744' }}>Room Types / Areas</h3>
                  <p className="text-sm text-gray-600">Drag rooms into order, use Move up/down, or duplicate a configured room. Save the quote to update the scope. Client sqm is reference-only; working pricing uses the selected room areas and room charges.</p>
                </div>
              </div>
              <div className="mb-4 min-h-28 md:min-h-14">
              <div className={floatingRoomControls
                ? "fixed right-4 top-24 z-40 w-[min(20rem,calc(100vw-2rem))] rounded-xl border border-gray-200 bg-white p-2 shadow-lg"
                : "flex justify-end rounded-xl border border-gray-200 bg-white p-2 shadow-sm"}>
                <div className="flex flex-wrap justify-end gap-2" role="group" aria-label="Room controls">
                  <button type="button" disabled={saveState.saving || acceptedEditingLocked} onClick={() => setShowPriceRefresh(true)} className="rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-sm font-semibold text-teal-800 disabled:opacity-50">Refresh all prices</button>
                  {showPriceRefresh ? <RefreshQuotePricesDialog draft={firmQuoteDraft} pricingConfig={pricingConfig} roomTypeConfig={roomTypeConfig} apiPath={workflowApiPath} onClose={() => setShowPriceRefresh(false)} onApply={(draft, configs) => {
                    setFirmQuoteDraft(draft)
                    setPricingConfig(configs.pricingConfig)
                    setRoomTypeConfig(configs.roomTypeConfig)
                    setShowPriceRefresh(false)
                    setRoomEditMessage('Prices refreshed. Review the total, then save the quote to keep these changes.')
                  }} /> : null}
                  <RoomPriceSummary
                    quoteRef={quote.quoteRef}
                    rooms={firmQuoteDraft.roomItems}
                    prices={roomPricingBreakdown}
                    moppingPrices={Object.fromEntries(firmQuoteDraft.roomItems.map(room => [room.id, getRoomMoppingContribution(room, firmQuoteDraft, pricingConfig, roomTypeConfig)]))}
                    workingLow={preview.adjustedLow}
                    workingHigh={preview.adjustedHigh}
                  />
                  <button
                    type="button"
                    onClick={() => handleSave(false)}
                    disabled={saveState.saving || quoteEmailAction.busy || quoteEmailPreviewBusy || Boolean(offerError) || acceptedEditingLocked || (finalPublished && !canReviseFinal)}
                    className="rounded-lg border border-indigo-200 bg-indigo-50 px-3 py-2 text-sm font-semibold text-indigo-800 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {saveState.saving ? 'Saving...' : 'Save'}
                  </button>
                  <button type="button" disabled={(firmQuoteDraft.sectionTitles?.length ?? 0) >= 100 || saveState.saving || acceptedEditingLocked} onClick={addSectionTitle} className="rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-sm font-semibold text-teal-800">+ Section title</button>
                  <button
                    type="button"
                    onClick={() => addRoom('office')}
                    className="rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm font-semibold text-green-700"
                  >
                    + Area
                  </button>
                  <button
                    type="button"
                    onClick={() => addRoom('bathroom')}
                    className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-semibold text-gray-700"
                  >
                    + Bathroom
                  </button>
                  <button
                    type="button"
                    onClick={() => addRoom('kitchen')}
                    className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm font-semibold text-gray-700"
                  >
                    + Kitchen
                  </button>
                </div>
                {saveState.error || saveState.message ? <p role={saveState.error ? 'alert' : 'status'} className={`mt-2 text-sm ${saveState.error ? 'text-red-700' : 'text-green-800'}`}>{saveState.error || saveState.message}</p> : null}
              </div>
              </div>
              <p role="status" className="mb-3 text-sm text-teal-800">{roomEditMessage}</p>
              <div className="space-y-3" data-quote-rooms>
                {orderedEntries.map((room, roomIndex) => (
                  <div
                    key={room.id}
                    className={`rounded-xl border ${roomDropTarget === room.id ? 'border-teal-600 ring-2 ring-teal-200' : 'border-gray-200'}`}
                    data-quote-room-id={room.id}
                  >
                    <div className="flex flex-wrap items-center gap-2 border-b border-gray-100 px-3 py-2">
                      <button
                        type="button"
                        disabled={saveState.saving || acceptedEditingLocked}
                        aria-label={`Drag to reorder ${room.label}; use Move up or Move down with a keyboard`}
                        onPointerDown={(event) => {
                          if (event.button !== 0) return
                          event.currentTarget.setPointerCapture(event.pointerId)
                          roomDrag.current = { roomId: room.id, startX: event.clientX, startY: event.clientY, targetId: null }
                        }}
                        onPointerMove={(event) => {
                          const drag = roomDrag.current
                          if (!drag) return
                          if (Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 6) {
                            drag.targetId = null
                            setRoomDropTarget(null)
                            return
                          }
                          const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-quote-room-id]')
                          drag.targetId = target?.getAttribute('data-quote-room-id') ?? null
                          setRoomDropTarget(drag.targetId !== drag.roomId ? drag.targetId : null)
                          if (event.clientY < 64) window.scrollBy(0, -18)
                          else if (event.clientY > window.innerHeight - 64) window.scrollBy(0, 18)
                        }}
                        onPointerUp={(event) => {
                          const drag = roomDrag.current
                          if (drag?.targetId && drag.targetId !== drag.roomId) moveRoom(drag.roomId, drag.targetId)
                          roomDrag.current = null
                          setRoomDropTarget(null)
                          event.currentTarget.releasePointerCapture(event.pointerId)
                        }}
                        onPointerCancel={() => {
                          roomDrag.current = null
                          setRoomDropTarget(null)
                        }}
                        onLostPointerCapture={() => {
                          roomDrag.current = null
                          setRoomDropTarget(null)
                        }}
                        className="touch-none select-none cursor-grab rounded-lg border border-gray-200 px-3 py-2 text-sm font-semibold text-gray-600 active:cursor-grabbing disabled:opacity-40"
                      >
                        Drag
                      </button>
                      <span className="mr-auto text-xs text-gray-500">{room.kind === 'section' ? 'Section title' : 'Room'} {roomIndex + 1} of {orderedEntries.length}</span>
                      <button
                        type="button"
                        aria-label={`Move ${room.label} up`}
                        disabled={roomIndex === 0 || saveState.saving || acceptedEditingLocked}
                        onClick={() => moveRoom(room.id, orderedEntries[roomIndex - 1].id)}
                        className="rounded-lg border border-gray-200 px-3 py-2 text-sm font-semibold text-gray-700 disabled:opacity-40"
                      >Move up</button>
                      <button
                        type="button"
                        aria-label={`Move ${room.label} down`}
                        disabled={roomIndex === orderedEntries.length - 1 || saveState.saving || acceptedEditingLocked}
                        onClick={() => moveRoom(room.id, orderedEntries[roomIndex + 1].id)}
                        className="rounded-lg border border-gray-200 px-3 py-2 text-sm font-semibold text-gray-700 disabled:opacity-40"
                      >Move down</button>
                      <button
                        type="button"
                        aria-label={`Duplicate ${room.label}`}
                        disabled={saveState.saving || acceptedEditingLocked}
                        onClick={() => duplicateRoom(room.id)}
                        hidden={room.kind === 'section'}
                        className="rounded-lg border border-teal-200 bg-teal-50 px-3 py-2 text-sm font-semibold text-teal-800 disabled:opacity-40"
                      >Duplicate</button>
                    </div>
                  {room.kind === 'section' ? <div className="flex items-center gap-3 rounded-b-xl bg-teal-50 p-4">
                    <label className="flex-1 text-sm font-semibold text-teal-900">Section title
                      <input disabled={saveState.saving || acceptedEditingLocked} id={room.id} value={room.label} maxLength={200} placeholder="e.g. Ground Floor" onChange={event => setFirmQuoteDraft(current => ({ ...current, sectionTitles: current.sectionTitles?.map(section => section.id === room.id ? { ...section, label: event.target.value } : section) }))} className="mt-1 w-full rounded-lg border border-teal-200 bg-white px-3 py-2 text-lg font-bold" />
                    </label>
                    <button type="button" disabled={saveState.saving || acceptedEditingLocked} onClick={() => setFirmQuoteDraft(current => ({ ...current, sectionTitles: current.sectionTitles?.filter(section => section.id !== room.id) }))} className="rounded-lg border border-red-200 bg-white px-3 py-2 text-sm text-red-700">Delete title</button>
                  </div> : <details id={`quote-room-${room.id}`} data-room-panel className="scroll-mt-64 md:scroll-mt-40"
                    onToggle={event => {
                      if (event.target === event.currentTarget && event.currentTarget.open) expandRoom(event.currentTarget)
                    }}
                  >
                    <summary className="cursor-pointer list-none border-l-4 border-teal-600 bg-teal-50 px-4 py-4 [&::-webkit-details-marker]:hidden">
                      <div className="flex items-center justify-between gap-4">
                        <div>
                          <div className="text-xl font-bold text-teal-950">{room.label}</div>
                          <div className="mt-1 text-sm text-gray-500">
                            {room.type} · Quantity {room.quantity} · {room.size} sqm each
                          </div>
                        </div>
                        <span className="text-sm font-semibold text-gray-500">Expand / collapse</span>
                      </div>
                    </summary>
                    <div className="border-t border-gray-200 p-4">
                    {(() => {
                      const typeConfig = getWorkflowRoomTypeConfig(room, roomTypeConfig)
                      const canPriceMopping = Boolean(typeConfig)
                      const moppingContribution = getRoomMoppingContribution(room, firmQuoteDraft, pricingConfig, roomTypeConfig)
                      const selectedMoppingCode = room.moppingRateCode ?? (typeConfig?.moppingRateCode ? 'mopping' : '')
                      const internalRoomPrice = roomPricingBreakdown[room.id]
                      const roomPricingCode = ['bathroom', 'female_bathroom', 'male_bathroom', 'accessible_bathroom'].includes(room.type)
                        ? 'bathrooms'
                        : room.type === 'kitchen' ? 'kitchens' : null
                      const roomPricingRate = roomPricingCode
                        ? pricingConfig.items.find((item) => item.code === roomPricingCode && item.active)?.rate ?? 0
                        : 0
                      return (
                        <>
                    <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-[180px_minmax(220px,1.7fr)_78px_96px_88px_104px] xl:items-end">
                      <label className="text-sm">
                        <span className="mb-1 block font-medium text-gray-700">Room type</span>
                        <select
                          value={room.type}
                          onChange={(event) => {
                            const nextType = event.target.value as WorkflowRoomType
                            const nextTypeConfig = getRoomTypeConfigById(roomTypeConfig, nextType)
                            updateRoom(room.id, {
                              type: nextType,
                              label: nextTypeConfig?.defaultLabel ?? nextTypeConfig?.label ?? room.label,
                              size: nextTypeConfig?.defaultSize ?? 0,
                              metrics: Object.fromEntries((nextTypeConfig?.fields ?? []).map((field) => [field.id, field.defaultValue])),
                              customMetricFields: [],
                              excludedMetricFieldIds: [],
                              scopeTaskCadences: {},
                              scopeTaskSelections: nextTypeConfig ? getDefaultRoomScopeTaskSelections(nextTypeConfig) : {},
                              moppingRateCode: nextTypeConfig?.moppingRateCode ?? 'mopping',
                              moppingMinutesPerSqm: getMoppingRate(roomTypeConfig, nextTypeConfig?.moppingRateCode, nextTypeConfig?.moppingMinutesPerSqm).minutesPerSqm,
                              moppingEnabled: nextTypeConfig?.defaultMopping ?? false,
                              pricingOverride: false,
                              pricingAdjustmentPercent: nextTypeConfig?.pricingAdjustmentPercent ?? 0,
                              fixedPricePerVisit: nextTypeConfig?.fixedPricePerVisit ?? 0,
                            })
                          }}
                          className="w-full rounded-xl border border-gray-300 px-3 py-3 bg-white"
                        >
                          {roomTypeOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                        </select>
                      </label>
                      <label className="text-sm xl:min-w-0">
                        <span className="mb-1 block font-medium text-gray-700">Label</span>
                        <input
                          data-room-label
                          value={room.label}
                          onChange={(event) => updateRoom(room.id, { label: event.target.value })}
                          className="w-full min-w-0 rounded-xl border border-gray-300 px-3 py-3"
                        />
                      </label>
                      <label className="text-sm">
                        <span className="mb-1 block font-medium text-gray-700">Qty</span>
                        <input
                          type="number"
                          min="1"
                          value={room.quantity}
                          onChange={(event) => updateRoom(room.id, { quantity: Math.max(1, Number(event.target.value || 1)) })}
                          className="w-full rounded-xl border border-gray-300 px-3 py-3"
                        />
                      </label>
                      <label className="text-sm">
                        <span className="mb-1 block font-medium text-gray-700">sqm each</span>
                        <input
                          type="number"
                          min="0"
                          step="0.1"
                          value={room.size}
                          onChange={(event) => updateRoom(room.id, { size: Math.max(0, Number(event.target.value || 0)) })}
                          className="w-full rounded-xl border border-gray-300 px-3 py-3"
                        />
                      </label>
                      <label className="text-sm">
                        <span className="mb-1 block font-medium text-gray-700">Floor</span>
                        <input
                          type="number"
                          min="1"
                          value={room.floor}
                          onChange={(event) => updateRoom(room.id, { floor: Math.max(1, Number(event.target.value || 1)) })}
                          className="w-full rounded-xl border border-gray-300 px-3 py-3"
                        />
                      </label>
                      <div className="flex items-end md:col-span-2 xl:col-span-1">
                        <button
                          type="button"
                          onClick={() => removeRoom(room.id)}
                          disabled={firmQuoteDraft.roomItems.length === 1}
                          className="w-full rounded-xl border border-red-200 px-3 py-3 text-sm font-semibold text-red-700 disabled:cursor-not-allowed disabled:opacity-50"
                        >
                          Delete
                        </button>
                      </div>
                    </div>
                    <div className="mt-3 grid items-start gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
                    {internalRoomPrice ? (
                      <div className="rounded-xl border border-indigo-100 bg-indigo-50/60 px-3 py-3">
                        <div>
                          <div className="text-xs font-semibold uppercase tracking-wide text-indigo-700">Internal room value</div>
                          <div className="mt-1 text-lg font-bold text-indigo-950">
                            {formatPriceRange(internalRoomPrice.low, internalRoomPrice.high)} per visit
                          </div>
                          {roomPricingRate > 0 ? (
                            <div className="mt-1 text-xs text-indigo-700">
                              {roomPricingCode === 'bathrooms' ? 'Bathroom charge' : 'Room charge'}: {formatCurrency(roomPricingRate)} each · {formatCurrency(roomPricingRate * room.quantity)} total
                            </div>
                          ) : null}
                        </div>
                        <div className="mt-2 text-xs text-indigo-700">Labour + room charges. Internal only.</div>
                      </div>
                    ) : null}
                    <label className="block min-w-0 text-sm">
                      <span className="mb-1 block font-medium text-gray-700">Client-facing room description</span>
                      <textarea
                        value={room.description ?? ''}
                        onChange={(event) => updateRoom(room.id, { description: event.target.value })}
                        rows={2}
                        placeholder="Optional description shown to the client for this area"
                        className="w-full rounded-xl border border-gray-300 px-3 py-3"
                      />
                    </label>
                    </div>
                    {typeConfig ? (
                      <div className="mt-4 rounded-xl border border-teal-100 bg-teal-50/40 p-4">
                        <div className="mb-3">
                          <div className="text-sm font-semibold text-gray-800">Tasks included in this room</div>
                          <div className="mt-1 text-xs text-gray-500">Edit, add or remove tasks for this quote only. Saved room defaults stay unchanged. Pricing and frequency update the working price automatically.</div>
                        </div>
                        <details className="mb-3 rounded-lg border border-teal-200 bg-white p-2">
                          <summary className="cursor-pointer text-sm font-semibold text-teal-800">+ Add task</summary>
                          <div className="mt-3 flex flex-wrap items-end gap-3">
                            <label className="min-w-0 flex-1 text-xs font-medium text-gray-700">Choose a saved task
                              <select aria-label="Choose a saved task" defaultValue="" onChange={event => { if (event.target.value) addSystemMetricField(room, event.target.value); event.target.value = '' }} className="mt-1 w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm">
                                <option value="">Select a saved task...</option>
                                {savedQuoteOptions.map(option => <option key={option.value} value={option.value}>{option.label}{option.rate ? ' (task)' : ''}</option>)}
                              </select>
                            </label>
                            <button type="button" disabled={(room.quoteTasks?.length ?? 0) >= 100 || getRoomScopeTaskDefinitions(typeConfig).length >= 100} onClick={() => updateRoom(room.id, { quoteTasks: [...(room.quoteTasks ?? []), { id: `quote-task-${crypto.randomUUID()}`, label: 'New task', cadence: 'every_clean', price: 0, minutesPerSqm: 0, pricingMode: 'fixed', defaultSelected: true }] })} className="rounded-lg border border-teal-300 px-3 py-2 text-sm font-semibold text-teal-800">Create custom task</button>
                          </div>
                        </details>
                        <div className="grid gap-2 md:grid-cols-2">
                          {getRoomScopeTaskDefinitions(typeConfig)
                            .map((task, index) => ({ task, index }))
                            .sort((a, b) => a.task.label.localeCompare(b.task.label, 'en-AU', { sensitivity: 'base', numeric: true }))
                            .map(({ task, index }) => {
                            if (task.id === `${room.type}-mopping-selected`) return null
                            const editTask = (patch: Partial<typeof task>) => updateRoom(room.id, {
                              taskDefaultPrices: { ...room.taskDefaultPrices, [task.id]: patch.price !== undefined || patch.minutesPerSqm !== undefined || patch.pricingMode !== undefined ? false : room.taskDefaultPrices?.[task.id] ?? !room.quoteTasks?.some(existing => existing.id === task.id) },
                              quoteTasks: [...(room.quoteTasks ?? []).filter(existing => existing.id !== task.id), { ...task, ...patch }],
                            })
                            const contribution = getRoomTaskContribution(room, typeConfig, index, firmQuoteDraft.revisedInputs.frequency, pricingConfig.settings.hourlyRate, roomAreas.get(room.id) ?? 0) * getCleaningSubtotalMultiplier(firmQuoteDraft) * (1 + (firmQuoteDraft.pricingAdjustmentPercent || 0) / 100)
                            const selected = isMoppingPricedRoomTask(task.label, getRoomScopeTaskGlobalRateCode(typeConfig, index))
                              ? Boolean(room.moppingEnabled)
                              : room.scopeTaskSelections?.[task.id] ?? task.defaultSelected
                            return (
                              <div key={task.id} className={`flex min-w-0 flex-col gap-2 rounded-lg border p-3 ${selected ? 'border-teal-200 bg-white' : 'border-gray-200 bg-gray-50/70'}`}>
                                <span className="flex w-full min-w-0 items-start gap-3">
                                  <input
                                    type="checkbox"
                                    aria-label={task.label}
                                    checked={selected}
                                    onChange={(event) => updateRoom(room.id, {
                                      scopeTaskSelections: {
                                        ...(room.scopeTaskSelections ?? getDefaultRoomScopeTaskSelections(typeConfig)),
                                        [task.id]: event.target.checked,
                                      },
                                      ...(isMoppingPricedRoomTask(task.label, getRoomScopeTaskGlobalRateCode(typeConfig, index)) ? { moppingEnabled: event.target.checked } : {}),
                                    })}
                                    className="mt-0.5 h-4 w-4 shrink-0 rounded border-gray-300 text-teal-700 focus:ring-teal-600"
                                  />
                                  <span className="min-w-0">
                                    <span className="block break-words text-sm font-medium leading-5 text-gray-800">{task.label}</span>
                                    <span className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">
                                    <label className="flex items-center gap-2 text-xs text-gray-700">Qty per room
                                      <input type="number" aria-label={`${task.label} quantity per room`} min="1" max="1000" step="1" value={getRoomTaskQuantity(room, task.id)} onChange={event => updateRoom(room.id, { scopeTaskQuantities: { ...room.scopeTaskQuantities, [task.id]: Math.min(1000, Math.max(1, Math.floor(Number(event.target.value) || 1))) } })} className="w-16 rounded-lg border border-gray-300 bg-white px-2 py-1" />
                                    </label>
                                    <select
                                      aria-label={`${task.label} frequency`}
                                      value={task.cadence}
                                      onChange={(event) => updateRoom(room.id, { scopeTaskCadences: { ...room.scopeTaskCadences, [task.id]: event.target.value as RoomTaskCadence } })}
                                      className="max-w-full rounded-lg border border-gray-300 bg-white px-2 py-1 text-xs text-gray-700"
                                    >
                                      {ROOM_TASK_CADENCE_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                                    </select>
                                    </span>
                                  </span>
                                </span>
                                <details className="text-sm">
                                  <summary className="cursor-pointer font-semibold text-teal-700">Edit task</summary>
                                  <div className="mt-2 grid gap-2">
                                    <label>Task wording<input aria-label="Task wording" key={task.label} defaultValue={task.label} maxLength={200} onBlur={event => { const label = event.target.value.trim(); if (label) editTask({ label }); else event.target.value = task.label }} className="mt-1 w-full rounded-lg border p-2" /></label>
                                    <label>Pricing method<select value={task.pricingMode} onChange={event => editTask({ pricingMode: event.target.value as 'area' | 'fixed' })} className="mt-1 w-full rounded-lg border p-2"><option value="fixed">Fixed amount per item when done</option><option value="area">Time per square metre</option></select></label>
                                    {task.pricingMode === 'fixed' ? <label>Amount ($)<input type="number" min="0" max="1000000" step="0.01" value={task.price} onChange={event => editTask({ price: Math.min(1000000, Math.max(0, Number(event.target.value) || 0)) })} className="mt-1 w-full rounded-lg border p-2" /></label> : <label>Minutes per sqm<input type="number" min="0" max="1000" step="0.001" value={task.minutesPerSqm} onChange={event => editTask({ minutesPerSqm: Math.min(1000, Math.max(0, Number(event.target.value) || 0)) })} className="mt-1 w-full rounded-lg border p-2" /></label>}
                                    <button type="button" onClick={() => updateRoom(room.id, { excludedTaskIds: [...(room.excludedTaskIds ?? []), task.id] })} className="rounded-lg border border-red-200 p-2 text-red-700">Remove task from this room</button>
                                  </div>
                                </details>
                                <div className="min-w-0 w-full border-t border-gray-100 pt-2 text-xs leading-5">
                                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 font-semibold text-teal-800">
                                    <span>{task.pricingMode === 'area'
                                      ? task.minutesPerSqm > 0 ? `${formatTaskCurrency(task.minutesPerSqm * pricingConfig.settings.hourlyRate / 60)} / sqm` : 'Area labour'
                                      : task.price > 0 ? `${formatTaskCurrency(task.price)} each when done` : 'Included'}</span>
                                    <span className="text-teal-900">{formatTaskCurrency(contribution)} per clean</span>
                                  </div>
                                  {task.pricingMode === 'area' && task.minutesPerSqm > 0 ? <div className="text-gray-500">{formatTaskCurrency(task.minutesPerSqm * pricingConfig.settings.hourlyRate / 60 * Math.max(0, room.size) * Math.max(0, room.quantity) * getRoomTaskQuantity(room, task.id))} for this area · {task.minutesPerSqm} min / sqm</div> : null}
                                  <p className="text-[11px] text-gray-500">{!selected ? 'Not selected.' : task.pricingMode === 'area' && task.minutesPerSqm === 0 ? 'Included in room labour.' : 'Scheduled total, including adjustments.'}</p>
                                </div>
                              </div>
                            )
                          })}
                        </div>
                      </div>
                    ) : null}
                    {canPriceMopping && typeConfig ? (
                      <div className="mt-4 rounded-xl border border-teal-100 bg-teal-50/60 p-4">
                        <label className="flex items-start gap-3 text-sm">
                          <input
                            type="checkbox"
                            checked={room.moppingEnabled ?? false}
                            onChange={(event) => {
                              const checked = event.target.checked
                              const moppingSelections = Object.fromEntries(
                                getRoomScopeTaskDefinitions(typeConfig)
                                  .filter((task, index) => isMoppingPricedRoomTask(task.label, getRoomScopeTaskGlobalRateCode(typeConfig, index)))
                                  .map((task) => [task.id, checked])
                              )
                              updateRoom(room.id, {
                                moppingEnabled: checked,
                                scopeTaskSelections: {
                                  ...(room.scopeTaskSelections ?? getDefaultRoomScopeTaskSelections(typeConfig)),
                                  ...moppingSelections,
                                },
                              })
                            }}
                            className="mt-1 h-4 w-4 rounded border-gray-300 text-teal-700 focus:ring-teal-600"
                          />
                          <span>
                            <span className="block font-medium text-gray-800">Include mopping for this room</span>
                            <span className="mt-1 block text-xs text-gray-500">
                              Mopping uses the selected rate and this room&apos;s floor area.
                            </span>
                          </span>
                        </label>
                        <div className="mt-2 text-sm font-semibold text-teal-900 sm:text-right" aria-live="polite">
                          {moppingContribution === null ? 'Choose a mopping rate to show its separate contribution.' : `Mopping contribution: ${formatTaskCurrency(moppingContribution)} per clean`}
                          {moppingContribution !== null ? <span className="block text-xs font-normal text-gray-600">Includes room quantity, schedule and quote adjustment. Already included in the calculated total.</span> : null}
                        </div>
                        <label className="mt-3 block text-sm font-medium text-gray-700">
                          Mopping rate for this area
                          <select
                            aria-label="Mopping rate for this area"
                            value={selectedMoppingCode}
                            onChange={(event) => {
                              const code = event.target.value
                              const draftRoom = firmQuoteDraft.roomItems.find(item => item.id === room.id)
                              if (!code || !draftRoom) return
                              const converted = selectWorkflowRoomMoppingRate(draftRoom, roomTypeConfig, code)
                              if (!selectedMoppingCode) {
                                const nextDraft = { ...firmQuoteDraft, roomItems: firmQuoteDraft.roomItems.map(item => item.id === room.id ? converted : item) }
                                const nextPreview = buildFirmQuotePreview(nextDraft, pricingConfig, roomTypeConfig)
                                const before = formatPriceRange(preview.adjustedLow, preview.adjustedHigh)
                                const after = formatPriceRange(nextPreview.adjustedLow, nextPreview.adjustedHigh)
                                if (!window.confirm(`Separate vacuuming and mopping for ${room.label}?\nWorking quote before: ${before}\nAfter: ${after}\nVacuuming stays separate; the selected mopping rate replaces combined pricing. Any final client price override is retained. This changes the draft only until you save.`)) return
                              }
                              updateRoom(room.id, converted)
                            }}
                            className="mt-1 block w-full rounded-lg border border-gray-300 bg-white px-3 py-2"
                          >
                            <option value="" disabled>Legacy combined pricing - select a rate to review conversion</option>
                            {selectedMoppingCode && !getMoppingRate(roomTypeConfig, selectedMoppingCode).available ? <option aria-label="Mopping rate for this area"
                            value={selectedMoppingCode}>Unavailable source - saved rate retained</option> : null}
                            {getMoppingRateOptions(roomTypeConfig).map((rate) => <option key={rate.code} value={rate.code}>{rate.label} - {rate.minutesPerSqm} min / sqm</option>)}
                          </select>
                          <span className="mt-1 block text-xs font-normal text-gray-600">Choose standard or heavy mopping. This replaces the mopping portion of combined tasks; vacuuming stays separate.</span>
                          {selectedMoppingCode ? <span className="mt-1 block text-xs text-teal-800">{getMoppingRate(roomTypeConfig, selectedMoppingCode, room.moppingMinutesPerSqm).minutesPerSqm} min / sqm x {room.size} sqm per room - {getRoomTaskCadenceLabel(typeConfig.moppingCadence ?? 'every_clean')}. Included in room task pricing.</span> : null}
                          {room.moppingEnabled && room.size <= 0 ? <span className="mt-1 block text-xs text-amber-800">Enter this room&apos;s floor area to price mopping.</span> : null}
                        </label>
                      </div>
                    ) : null}
                    <div className="mt-4 rounded-xl border border-amber-100 bg-amber-50/60 p-4">
                      <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_220px] md:items-end">
                        <label className="text-sm">
                          <span className="mb-1 block font-medium text-gray-700">Room pricing rule</span>
                          <select
                            value={room.pricingOverride ? 'override' : 'default'}
                            onChange={(event) => {
                              const useOverride = event.target.value === 'override'
                              updateRoom(room.id, {
                                pricingOverride: useOverride,
                                pricingAdjustmentPercent: useOverride
                                  ? room.pricingAdjustmentPercent ?? typeConfig?.pricingAdjustmentPercent ?? 0
                                  : room.pricingAdjustmentPercent,
                                fixedPricePerVisit: useOverride
                                  ? room.fixedPricePerVisit ?? typeConfig?.fixedPricePerVisit ?? 0
                                  : room.fixedPricePerVisit,
                              })
                            }}
                            className="w-full rounded-xl border border-gray-300 px-3 py-3 bg-white"
                          >
                            <option value="default">Use {typeConfig?.label ?? room.type} default</option>
                            <option value="override">Override for this room</option>
                          </select>
                          <span className="mt-1 block text-xs text-gray-500">
                            Default: {typeConfig?.pricingAdjustmentPercent ?? 0}% plus {formatCurrency(typeConfig?.fixedPricePerVisit ?? 0)} per room / visit.
                          </span>
                        </label>
                        {room.pricingOverride ? (
                          <div className="grid grid-cols-2 gap-3">
                            <label className="text-sm">
                              <span className="mb-1 block font-medium text-gray-700">Adjust %</span>
                              <input
                                type="number"
                                step="0.1"
                                value={room.pricingAdjustmentPercent ?? 0}
                                onChange={(event) => updateRoom(room.id, { pricingAdjustmentPercent: Number(event.target.value || 0) })}
                                className="w-full rounded-xl border border-gray-300 px-3 py-3"
                              />
                            </label>
                            <label className="text-sm">
                              <span className="mb-1 block font-medium text-gray-700">Fixed $</span>
                              <input
                                type="number"
                                min="0"
                                step="0.01"
                                value={room.fixedPricePerVisit ?? 0}
                                onChange={(event) => updateRoom(room.id, { fixedPricePerVisit: Math.max(0, Number(event.target.value || 0)) })}
                                className="w-full rounded-xl border border-gray-300 px-3 py-3"
                              />
                            </label>
                          </div>
                        ) : null}
                      </div>
                    </div>
                    <div className="mt-4 rounded-xl border border-gray-200 p-3">
                      <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
                        <div>
                          <div className="text-sm font-semibold text-gray-800">Additional task details</div>
                          <div className="text-xs text-gray-500">Existing item quantities and rates. All selected items appear in the combined client task list. Use Add task above for saved or custom tasks.</div>
                        </div>
                      </div>
                      <div className="grid gap-2 md:grid-cols-2 xl:grid-cols-3">
                        {getWorkflowRoomMetricFields(room, roomTypeConfig).map((field) => {
                          const isCustom = (room.customMetricFields ?? []).some((candidate) => candidate.id === field.id)
                          const isQuoteSpecific = isCustom && isQuoteSpecificMetricField(room, field)
                          return (
                          <div key={field.id} className="rounded-lg bg-gray-50 p-3 text-sm">
                            <div className="mb-2 flex items-center justify-between gap-2">
                              {isCustom ? (
                                <input maxLength={200} title="Field description (maximum 200 characters)" value={field.label} onChange={(event) => updateCustomMetricField(room, field.id, { label: event.target.value })} aria-label="Custom field label" className="min-w-0 flex-1 rounded-md border border-gray-300 px-2 py-1.5 font-medium" />
                              ) : <span className="font-medium text-gray-700">{field.label}</span>}
                              <button type="button" onClick={() => removeMetricField(room, field.id)} className="text-xs font-semibold text-red-600">Remove</button>
                            </div>
                            {field.inputType === 'boolean' ? (
                              <label className="block text-xs text-gray-500">Included in this room
                                <select
                                  value={room.metrics?.[field.id] === true ? 'true' : 'false'}
                                  onChange={(event) => updateRoom(room.id, {
                                    metrics: {
                                      ...(room.metrics ?? {}),
                                      [field.id]: event.target.value === 'true',
                                    },
                                  })}
                                  className="mt-1 w-full rounded-xl border border-gray-300 px-3 py-3 bg-white"
                                >
                                  <option value="false">No</option>
                                  <option value="true">Yes</option>
                                </select>
                              </label>
                            ) : (
                              <label className="block text-xs text-gray-500">Units in each room
                                <input
                                  type="number"
                                  min="0"
                                  step={field.inputType === 'integer' ? 1 : 0.1}
                                  value={String(room.metrics?.[field.id] ?? field.defaultValue ?? 0)}
                                  onChange={(event) => updateRoom(room.id, {
                                    metrics: {
                                      ...(room.metrics ?? {}),
                                      [field.id]: Number(event.target.value || 0),
                                    },
                                  })}
                                  className="mt-1 w-full rounded-xl border border-gray-300 px-3 py-3"
                                />
                              </label>
                            )}
                            {
                              <div className={`mt-2 grid gap-2 ${isQuoteSpecific ? 'grid-cols-2' : 'grid-cols-3'}`}>
                                <label className="text-xs text-gray-500">Price / unit<input type="number" min="0" step="0.1" value={field.pricePerUnit ?? 0} onChange={(event) => updateCustomMetricField(room, field.id, { pricePerUnit: Math.max(0, Number(event.target.value || 0)) })} className="mt-1 w-full rounded-md border border-gray-300 px-2 py-1.5" /></label>
                                {!isQuoteSpecific ? <label className="text-xs text-gray-500">Units included in base<input type="number" min="0" step="1" value={field.includedUnits ?? 0} onChange={(event) => updateCustomMetricField(room, field.id, { includedUnits: Math.max(0, Number(event.target.value || 0)) })} className="mt-1 w-full rounded-md border border-gray-300 px-2 py-1.5" /></label> : null}
                                <label className="text-xs text-gray-500">Frequency<select value={field.cadence ?? 'every_clean'} onChange={(event) => updateCustomMetricField(room, field.id, { cadence: event.target.value as RoomTaskCadence })} className="mt-1 w-full rounded-md border border-gray-300 bg-white px-2 py-1.5">{ROOM_TASK_CADENCE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select></label>
                              </div>
                            }
                            {field.helpText?.trim() ? <span className="mt-1 block text-xs text-gray-500">{field.helpText}</span> : null}
                            <span className="mt-1 block text-xs text-gray-500">{describeFieldPricing(field, room, firmQuoteDraft.revisedInputs.frequency, getCleaningSubtotalMultiplier(firmQuoteDraft) * (1 + (firmQuoteDraft.pricingAdjustmentPercent || 0) / 100))} · {getRoomTaskCadenceLabel(field.cadence ?? 'every_clean')}</span>
                          </div>
                        )})}
                        {getWorkflowRoomMetricFields(room, roomTypeConfig).length === 0 ? <div className="text-xs text-gray-500">No extra fields selected.</div> : null}
                      </div>
                    </div>
                        </>
                      )
                    })()}
                    </div>
                  </details>}
                  </div>
                ))}
              </div>
            </div>

            <div className="mt-4 rounded-xl bg-gray-50 p-4">
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
                <div>
                  <div className="text-sm text-gray-500">Client total floor area (reference)</div>
                  <div className="mt-1 text-2xl font-bold" style={{ color: '#1a2744' }}>{quote.inputs.floorArea} sqm</div>
                </div>
                <div>
                  <div className="text-sm text-gray-500">Selected room area priced</div>
                  <div className="mt-1 text-2xl font-bold" style={{ color: '#1a2744' }}>{getRoomAreaAllocationTotal(firmQuoteDraft, roomTypeConfig)} sqm</div>
                </div>
                <div>
                  <div className="text-sm text-gray-500">Bathrooms</div>
                  <div className="mt-1 text-2xl font-bold" style={{ color: '#1a2744' }}>{derivedInputs.addOns.bathrooms}</div>
                </div>
                <div>
                  <div className="text-sm text-gray-500">Kitchens / breakout</div>
                  <div className="mt-1 text-2xl font-bold" style={{ color: '#1a2744' }}>{derivedInputs.addOns.kitchens}</div>
                </div>
                <div>
                  <div className="text-sm text-gray-500">Floors</div>
                  <div className="mt-1 text-2xl font-bold" style={{ color: '#1a2744' }}>{derivedInputs.floors}</div>
                </div>
              </div>
              <p className="mt-4 text-sm text-gray-500">
                Working pricing uses the selected room areas and room charges below. The client total is retained as a reference for site inspection confirmation; minimum call-out still applies.
              </p>

              <div className="grid gap-4 sm:grid-cols-2 mt-5">
                <div>
                  <div className="text-sm text-gray-500">Original instant estimate</div>
                  <div className="mt-1 text-2xl font-bold" style={{ color: '#1a2744' }}>{originalSummary(quote.result)}</div>
                </div>
                <div>
                  <div className="text-sm text-gray-500">Revised working range</div>
                  <div className="mt-1 text-2xl font-bold text-green-700">
                    {formatCurrency(preview.adjustedLow)} – {formatCurrency(preview.adjustedHigh)}
                  </div>
                </div>
                <div>
                  <div className="text-sm text-gray-500">Room field extras</div>
                  <div className="mt-1 text-2xl font-bold text-green-700">
                    {formatCurrency(preview.roomFieldExtraTotal)}
                  </div>
                </div>
                <div>
                  <div className="text-sm text-gray-500">Scheduled task extras (amortised)</div>
                  <div className="mt-1 text-2xl font-bold text-green-700">
                    {formatCurrency(preview.scheduledTaskExtraTotal)}
                  </div>
                </div>
                <div>
                  <div className="text-sm text-gray-500">Mopping extras</div>
                  <div className="mt-1 text-2xl font-bold text-green-700">
                    {formatCurrency(preview.moppingExtraTotal)}
                  </div>
                </div>
                <div>
                  <div className="text-sm text-gray-500">Room pricing adjustments</div>
                  <div className="mt-1 text-2xl font-bold text-green-700">
                    {formatPriceRange(preview.roomPricingExtraLow, preview.roomPricingExtraHigh)}
                  </div>
                </div>
              </div>

              <CleaningMultiplierReview draft={firmQuoteDraft} pricingConfig={pricingConfig} roomTypeConfig={roomTypeConfig} buildingLabel={labelForPremises(firmQuoteDraft.revisedInputs.premisesType)} frequencyLabel={firmQuoteDraft.revisedInputs.frequency === 'once_off' ? 'Once-off' : labelForFrequency(firmQuoteDraft.revisedInputs.frequency)} disabled={saveState.saving || acceptedEditingLocked || (finalPublished && !canReviseFinal)} onApply={setFirmQuoteDraft} />

              <div className="mt-5 grid gap-4 md:grid-cols-2">
                <div className="rounded-xl border border-gray-200 bg-white px-4 py-3">
                  <div className="text-sm text-gray-500">Actual calculated total before minimum call-out</div>
                  <div className="mt-1 text-2xl font-bold" style={{ color: '#1a2744' }}>
                    {formatCurrency(preview.calculatedLow)} – {formatCurrency(preview.calculatedHigh)}
                  </div>
                  <div className="mt-1 text-xs text-gray-500">Includes room charges, extras, mopping, and quote adjustments.</div>
                </div>
                <label className="rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm">
                  <span className="mb-1 block font-semibold text-green-900">Final client price override (per visit)</span>
                  <input
                    type="number"
                    min="0"
                    step="0.01"
                    value={firmQuoteDraft.finalPerVisit}
                    onChange={(event) => setFirmQuoteDraft((current) => ({ ...current, finalPerVisit: event.target.value }))}
                    placeholder="Leave blank to use the revised range"
                    className="w-full rounded-xl border border-green-300 bg-white px-4 py-3"
                  />
                  <span className="mt-1 block text-xs text-green-800">Enter the price to show the client after the site inspection. This replaces the estimated range.</span>
                </label>
              </div>
            </div>

            <div className="mt-6">
              <label className="block text-sm">
                <span className="mb-1 flex flex-wrap items-center gap-2 font-medium text-gray-700">
                  Scope summary
                  <span className="rounded-full bg-blue-100 px-2 py-0.5 text-xs font-semibold text-blue-800">Client visible</span>
                </span>
                <textarea
                  value={firmQuoteDraft.scopeSummary}
                  onChange={(event) => setFirmQuoteDraft((current) => ({ ...current, scopeSummary: event.target.value }))}
                  rows={4}
                  placeholder="Summarise the agreed services, important exclusions, and assumptions in client-ready language."
                  className="w-full rounded-xl border border-gray-300 px-4 py-3"
                />
                <span className="mt-1 block text-xs text-gray-500">This appears in the client scope. Do not include keys, alarm details, hazards, staff actions, or other internal notes.</span>
              </label>
            </div>
            <MachineCleanFields
              offer={offer}
              eligible={machineCleanEligible(derivedInputs, quote.inputs.city)}
              disabled={saveState.saving || quoteEmailAction.busy || quoteEmailPreviewBusy || acceptedEditingLocked || (finalPublished && !canReviseFinal)}
              error={offerError}
              onChange={updateMachineClean}
            />
            <label className="mt-5 flex items-start gap-3 rounded-xl border border-teal-200 bg-teal-50 p-4 text-sm">
              <input
                type="checkbox"
                checked={firmQuoteDraft.includeConsumablesCatalogue}
                disabled={finalPublished || firmQuoteDraft.status === 'sent' || acceptedEditingLocked}
                onChange={(event) => setFirmQuoteDraft((current) => ({ ...current, includeConsumablesCatalogue: event.target.checked }))}
                className="mt-1 h-4 w-4"
              />
              <span>
                <span className="block font-semibold text-teal-950">Include consumables pricing catalogue</span>
                <span className="mt-1 block text-teal-800">Adds a client-safe catalogue link to the final quote page and email. Supplier costs and markup are never shown.</span>
              </span>
            </label>
            </div>
          </details>

        </div>
      </div>

      {!quote.workflowColumnsAvailable ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          Workflow storage has not been migrated in the database yet. This page is ready, but saving will stay blocked until the quote workflow migration is applied.
        </div>
      ) : null}

      {saveState.message ? (
        <div className="rounded-xl border border-green-200 bg-green-50 px-4 py-3 text-sm text-green-800">
          {saveState.message}
        </div>
      ) : null}
      {saveState.error ? (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {saveState.error}
        </div>
      ) : null}

      <div className="flex justify-end">
        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            onClick={() => openPreview()}
            className="rounded-xl border border-gray-200 bg-white px-6 py-3 text-sm font-semibold text-gray-700 hover:border-gray-300"
          >
            Preview firm quote
          </button>
          <button
            type="button"
            onClick={() => handleSave()}
            disabled={saveState.saving || quoteEmailAction.busy || quoteEmailPreviewBusy || Boolean(offerError) || acceptedEditingLocked || (finalPublished && !canReviseFinal)}
            className="rounded-xl bg-green-600 px-6 py-3 text-sm font-semibold text-white hover:bg-green-700 disabled:cursor-not-allowed disabled:opacity-70"
          >
            {saveState.saving
              ? 'Saving workflow…'
              : canReviseFinal
                ? isAcceptedFinal ? 'Save accepted correction + open preview' : 'Save revised final + open preview'
                : finalPublished
                  ? 'Final document locked'
                  : firmQuoteDraft.status === 'reviewed'
                    ? 'Publish reviewed final'
                    : 'Save + open preview'}
          </button>
        </div>
      </div>
    </div>
  )
}
