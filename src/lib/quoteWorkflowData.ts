import { hasPreviousQuoteEmail } from '@/lib/quoteEmailHistory'
import { allNumbersFinite, assertStoredDocumentBounded } from '@/lib/securityInput'
import { canStaffAccessQuote } from '@/lib/quoteStaffAccess'
import { resolveQuoteCapability } from '@/lib/quoteBookingAccess'
import { getAdminSupabase } from '@/lib/supabase'
import type { QuoteInputs, QuoteResult } from '@/lib/types'
import {
  applyFirmQuoteDisplayPrice,
  buildFirmQuotePreview,
  createDefaultFirmQuoteDraft,
  createDefaultInspectionReport,
  getFirmQuoteDisplayPrice,
  getFinalQuoteReadiness,
  parseFirmQuoteDraft,
  parseInspectionReport,
  type FirmQuoteDraft,
  type FirmQuoteDisplayPrice,
  type FirmQuotePreview,
  type InspectionReport,
} from '@/lib/quoteWorkflow'
import { getQuotePricingConfig, type QuotePricingConfig } from '@/lib/pricing'
import { DEFAULT_QUOTE_ROOM_TYPE_CONFIG, getQuoteRoomTypeConfig, type QuoteRoomTypeConfig } from '@/lib/roomTypeConfig'
import { buildClientScopeReport, type ClientScopeReport } from '@/lib/scopeOfWorks'
import { toPublicQuoteDocument } from '@/lib/publicQuoteDocument'
import { getQuoteCustomerJourney, type QuoteCustomerJourney } from '@/lib/quoteCustomerJourney'

export type QuoteDocumentVariant = 'remote_review' | 'final'

export class QuoteWorkflowConflictError extends Error {}

export type QuoteWorkflowActor = {
  kind: 'staff_account' | 'agent_session'
  id: string
  name: string
}


export type FinalQuoteDocument = {
  variant: 'final'
  version: number
  reviewedAt: string
  reviewedBy: QuoteWorkflowActor
  inputs: QuoteInputs
  result: QuoteResult
  firmQuoteDraft: FirmQuoteDraft
  pricingPreview: FirmQuotePreview
  displayPrice: FirmQuoteDisplayPrice
  roomTypeConfig: QuoteRoomTypeConfig
}

export type QuoteWorkflowRecord = {
  id: string
  quoteRef: string
  inputs: QuoteInputs
  result: QuoteResult
  status: string
  customerJourney: QuoteCustomerJourney
  validUntil?: string | null
  createdAt?: string | null
  updatedAt?: string | null
  inspectionReport: InspectionReport
  firmQuoteDraft: FirmQuoteDraft
  workflowColumnsAvailable: boolean
  finalDocument: FinalQuoteDocument | null
  finalDocumentVersion?: number | null
  reviewedAt?: string | null
  reviewedBy?: QuoteWorkflowActor | null
  hasPreviousQuoteEmail?: boolean
  sentAt?: string | null
  sentBy?: QuoteWorkflowActor | null
  sentTo?: string | null
  sentDocumentVariant?: QuoteDocumentVariant | null
}

export type PublicQuoteWorkflowRecord = QuoteWorkflowRecord & {
  pricingPreview: FirmQuotePreview
  displayPrice: FirmQuoteDisplayPrice
  roomTypeConfig: QuoteRoomTypeConfig
}

function isMissingColumnError(error: unknown) {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : ''
  return message.includes('column') && (
    message.includes('inspection_report') ||
    message.includes('firm_quote_workflow') ||
    message.includes('final_quote_document')
  )
}

export async function getQuoteWorkflowByRef(
  quoteRef: string,
  roomTypeConfig: QuoteRoomTypeConfig = DEFAULT_QUOTE_ROOM_TYPE_CONFIG
): Promise<QuoteWorkflowRecord | null> {
  const db = getAdminSupabase()
  const { data, error } = await db.from('quotes')
    .select('id, quote_ref, inputs, result, status, valid_until, created_at, updated_at')
    .eq('quote_ref', quoteRef).maybeSingle()
  if (error) {
    console.error('[quoteWorkflowData] Failed to load base quote:', error)
    return null
  }
  if (!data) return null
  assertStoredDocumentBounded(data.inputs, 64 * 1024)

  const crmLinkRes = await db.from('crm_opportunity_quotes')
    .select('link_source')
    .eq('quote_id', data.id)
    .maybeSingle()
  if (crmLinkRes.error) {
    console.error('[quoteWorkflowData] Failed to load quote journey:', crmLinkRes.error)
  }
  const customerJourney = getQuoteCustomerJourney(crmLinkRes.data?.link_source)

  let inspectionReport = createDefaultInspectionReport(data.inputs as QuoteInputs)
  let firmQuoteDraft = createDefaultFirmQuoteDraft(data.inputs as QuoteInputs, roomTypeConfig)
  let workflowColumnsAvailable = false
  let finalDocument: FinalQuoteDocument | null = null
  let finalDocumentVersion: number | null = null
  let reviewedAt: string | null = null
  let reviewedBy: QuoteWorkflowActor | null = null
  let sentAt: string | null = null
  let sentBy: QuoteWorkflowActor | null = null
  let sentTo: string | null = null
  let sentDocumentVariant: QuoteDocumentVariant | null = null

  const workflowRes = await db.from('quotes').select(
    'inspection_report, firm_quote_workflow, final_quote_document, final_quote_document_version, final_quote_reviewed_at, final_quote_reviewed_by, final_quote_sent_at, final_quote_sent_by, final_quote_sent_to, final_quote_sent_variant'
  ).eq('quote_ref', quoteRef).maybeSingle()

  if (workflowRes.error) {
    if (!isMissingColumnError(workflowRes.error)) console.error('[quoteWorkflowData] Failed to load workflow fields:', workflowRes.error)
  } else if (workflowRes.data) {
    assertStoredDocumentBounded(workflowRes.data.inspection_report, 128 * 1024)
    assertStoredDocumentBounded(workflowRes.data.firm_quote_workflow, 512 * 1024)
    assertStoredDocumentBounded(workflowRes.data.final_quote_document, 1024 * 1024)
    workflowColumnsAvailable = true
    inspectionReport = parseInspectionReport(workflowRes.data.inspection_report, data.inputs as QuoteInputs)
    firmQuoteDraft = parseFirmQuoteDraft(workflowRes.data.firm_quote_workflow, data.inputs as QuoteInputs, roomTypeConfig)
    finalDocument = workflowRes.data.final_quote_document as FinalQuoteDocument | null
    finalDocumentVersion = typeof workflowRes.data.final_quote_document_version === 'number'
      ? workflowRes.data.final_quote_document_version
      : finalDocument?.version ?? null
    reviewedAt = workflowRes.data.final_quote_reviewed_at
    reviewedBy = workflowRes.data.final_quote_reviewed_by as QuoteWorkflowActor | null
    sentAt = workflowRes.data.final_quote_sent_at
    sentBy = workflowRes.data.final_quote_sent_by as QuoteWorkflowActor | null
    sentTo = workflowRes.data.final_quote_sent_to
    sentDocumentVariant = workflowRes.data.final_quote_sent_variant as QuoteDocumentVariant | null
  }

  return {
    id: data.id, quoteRef: data.quote_ref, inputs: data.inputs as QuoteInputs, result: data.result as QuoteResult,
    customerJourney, hasPreviousQuoteEmail: await hasPreviousQuoteEmail(quoteRef),
    status: data.status, validUntil: data.valid_until, createdAt: data.created_at, updatedAt: data.updated_at, inspectionReport, firmQuoteDraft,
    workflowColumnsAvailable, finalDocument, finalDocumentVersion, reviewedAt, reviewedBy, sentAt, sentBy, sentTo, sentDocumentVariant,
  }
}

export async function getPublicScopeByRef(quoteRef: string, token?: string): Promise<ClientScopeReport | null> {
  return getPublicScopeDocumentByRef(quoteRef, 'remote_review', token)
}

export async function getPublicScopeDocumentByRef(quoteRef: string, variant: QuoteDocumentVariant, token?: string): Promise<ClientScopeReport | null> {
  if (!await resolveQuoteCapability(quoteRef, token, 'document', variant) && !await canStaffAccessQuote(quoteRef)) return null
  const quote = await getPublicQuoteWorkflowByRef(quoteRef, variant)
  if (!quote) return null
  // Only the versioned, reviewed document may promise the inclusion to the client.
  const draft = variant === 'final' ? quote.firmQuoteDraft : { ...quote.firmQuoteDraft, machineClean: undefined }
  return buildClientScopeReport(quote.quoteRef, quote.inputs, quote.result, draft, quote.roomTypeConfig,
    quote.validUntil, quote.createdAt, quote.pricingPreview, quote.customerJourney)
}

export async function getPublicQuoteWorkflowByRef(
  quoteRef: string,
  variant: QuoteDocumentVariant = 'remote_review'
): Promise<PublicQuoteWorkflowRecord | null> {
  const roomTypeConfig = await getQuoteRoomTypeConfig()
  const pricingConfig = await getQuotePricingConfig()
  const quote = await getQuoteWorkflowByRef(quoteRef, roomTypeConfig)
  if (!quote) return null

  if (variant === 'final') {
    if (!quote.finalDocument) return null
    return { ...quote, ...quote.finalDocument }
  }

  const pricingPreview = buildFirmQuotePreview(quote.firmQuoteDraft, pricingConfig, roomTypeConfig)
  const displayPrice = getFirmQuoteDisplayPrice(quote.firmQuoteDraft, pricingPreview)
  return {
    ...quote,
    inputs: quote.firmQuoteDraft.revisedInputs,
    result: applyFirmQuoteDisplayPrice(quote.result, displayPrice),
    pricingPreview,
    displayPrice,
    roomTypeConfig,
  }
}

export async function getPublicQuoteDocumentByRef(quoteRef: string, variant: QuoteDocumentVariant = 'remote_review', token?: string) {
  if (!await resolveQuoteCapability(quoteRef, token, 'document', variant) && !await canStaffAccessQuote(quoteRef)) return null
  const record = await getPublicQuoteWorkflowByRef(quoteRef, variant)
  return record ? toPublicQuoteDocument(record, variant) : null
}

export async function saveQuoteWorkflowByRef(quoteRef: string, inspectionReport: InspectionReport, firmQuoteDraft: FirmQuoteDraft) {
  const db = getAdminSupabase()
  const { data, error } = await db.from('quotes').update({
    inspection_report: inspectionReport,
    firm_quote_workflow: firmQuoteDraft,
    updated_at: new Date().toISOString(),
  }).eq('quote_ref', quoteRef).is('final_quote_document', null).select('quote_ref').maybeSingle()
  if (error) throw error
  if (!data) throw new QuoteWorkflowConflictError('Reviewed and sent quotes cannot be changed by a normal save.')
  return data
}

export async function reviewQuoteWorkflowByRef(
  quoteRef: string,
  inspectionReport: InspectionReport,
  firmQuoteDraft: FirmQuoteDraft,
  actor: QuoteWorkflowActor,
  pricingConfig: QuotePricingConfig,
  roomTypeConfig: QuoteRoomTypeConfig
) {
  const readiness = getFinalQuoteReadiness(firmQuoteDraft)
  if (!readiness.ready) throw new Error(readiness.errors[0])
  const current = await getQuoteWorkflowByRef(quoteRef, roomTypeConfig)
  if (!current) throw new Error('Quote not found.')
  const reviewedAt = new Date().toISOString()
  const pricingPreview = buildFirmQuotePreview(firmQuoteDraft, pricingConfig, roomTypeConfig)
  const displayPrice = getFirmQuoteDisplayPrice(firmQuoteDraft, pricingPreview)
  const finalDocument: FinalQuoteDocument = {
    variant: 'final', version: 1, reviewedAt, reviewedBy: actor,
    inputs: firmQuoteDraft.revisedInputs,
    result: applyFirmQuoteDisplayPrice(current.result, displayPrice),
    firmQuoteDraft, pricingPreview, displayPrice, roomTypeConfig,
  }
  if (!allNumbersFinite(finalDocument)) throw new Error('Quote exceeds supported pricing limits.')
  const db = getAdminSupabase()
  const { data, error } = await db.from('quotes').update({
    inspection_report: inspectionReport, firm_quote_workflow: firmQuoteDraft,
    final_quote_document: finalDocument, final_quote_document_version: 1,
    final_quote_reviewed_at: reviewedAt, final_quote_reviewed_by: actor, updated_at: reviewedAt,
  }).eq('quote_ref', quoteRef).is('final_quote_document', null).select('quote_ref').maybeSingle()
  if (error) throw error
  if (!data) throw new QuoteWorkflowConflictError('This quote has already been reviewed. Reload before continuing.')
  return finalDocument
}

export async function reviseQuoteWorkflowByRef(
  quoteRef: string,
  expectedDocumentVersion: number,
  inspectionReport: InspectionReport,
  firmQuoteDraft: FirmQuoteDraft,
  actor: QuoteWorkflowActor,
  pricingConfig: QuotePricingConfig,
  roomTypeConfig: QuoteRoomTypeConfig,
  expectedUpdatedAt?: string
) {
  const current = await getQuoteWorkflowByRef(quoteRef, roomTypeConfig)
  const initializeAccepted = expectedDocumentVersion === 0 && Boolean(expectedUpdatedAt) && !current?.finalDocument && (current?.status === 'accepted' || current?.firmQuoteDraft.status === 'accepted')
  if (!current || (!current.finalDocument && !initializeAccepted)) throw new QuoteWorkflowConflictError('There is no published final quote to revise.')
  const preserveAcceptance = current.status === 'accepted' || current.firmQuoteDraft.status === 'accepted'
  const revisionStatus = preserveAcceptance ? 'accepted' : 'reviewed'
  const reviewedDraft: FirmQuoteDraft = { ...firmQuoteDraft, status: 'reviewed' }
  const readiness = getFinalQuoteReadiness(reviewedDraft)
  if (!readiness.ready) throw new Error(readiness.errors[0])
  if (!initializeAccepted && current.finalDocumentVersion !== expectedDocumentVersion) {
    throw new QuoteWorkflowConflictError('The final quote changed before this revision was saved. Reload and review the latest version.')
  }

  const reviewedAt = new Date().toISOString()
  const documentVersion = expectedDocumentVersion + 1
  const revisionDraft: FirmQuoteDraft = { ...firmQuoteDraft, status: revisionStatus }
  const pricingPreview = buildFirmQuotePreview(revisionDraft, pricingConfig, roomTypeConfig)
  const displayPrice = getFirmQuoteDisplayPrice(revisionDraft, pricingPreview)
  const finalDocument: FinalQuoteDocument = {
    variant: 'final', version: documentVersion, reviewedAt, reviewedBy: actor,
    inputs: revisionDraft.revisedInputs,
    result: applyFirmQuoteDisplayPrice(current.result, displayPrice),
    firmQuoteDraft: revisionDraft, pricingPreview, displayPrice, roomTypeConfig,
  }

  const db = getAdminSupabase()
  if (!allNumbersFinite(finalDocument)) throw new Error('Quote exceeds supported pricing limits.')
  const { data, error } = await db.rpc(initializeAccepted ? 'correct_accepted_remote_quote' : 'revise_final_quote_document', {
    p_quote_ref: quoteRef,
    ...(initializeAccepted ? { p_expected_updated_at: expectedUpdatedAt } : { p_expected_document_version: expectedDocumentVersion }),
    p_inspection_report: inspectionReport,
    p_firm_quote_draft: revisionDraft,
    p_final_document: finalDocument,
    p_actor: actor,
    p_reviewed_at: reviewedAt,
  })
  if (error) throw error
  if (Number(data) !== documentVersion) {
    throw new QuoteWorkflowConflictError('The final quote changed before this revision was saved. Reload and review the latest version.')
  }
  return finalDocument
}

export type QuoteSendAttempt = {
  id: string
  status: 'claimed' | 'provider_accepted' | 'finalized' | 'failed'
  providerMessageId?: string | null
}

export async function createFinalQuoteSendAttempt(
  quoteRef: string,
  attemptId: string,
  actor: QuoteWorkflowActor,
  recipient: string,
  documentVersion: number
): Promise<QuoteSendAttempt | null> {
  const db = getAdminSupabase()
  const { data, error } = await db.rpc('claim_final_quote_send', {
    p_attempt_id: attemptId, p_quote_ref: quoteRef, p_actor: actor,
    p_recipient: recipient, p_document_version: documentVersion,
  })
  if (error) throw error
  return data ? { id: attemptId, status: 'claimed' } : null
}

export async function recordFinalQuoteProviderAccepted(attemptId: string, providerMessageId: string | null) {
  const db = getAdminSupabase()
  const { data, error } = await db.from('quote_send_attempts').update({
    status: 'provider_accepted', provider_message_id: providerMessageId, provider_accepted_at: new Date().toISOString(),
  }).eq('id', attemptId).eq('status', 'claimed').select('id').maybeSingle()
  if (error) throw error
  if (!data) throw new QuoteWorkflowConflictError('The delivery attempt changed before provider acceptance could be recorded.')
}

export async function recordFinalQuoteSendFailure(attemptId: string, failureStage: 'provider_rejected' | 'internal_before_provider') {
  const db = getAdminSupabase()
  const { data, error } = await db.from('quote_send_attempts').update({ status: 'failed', failure_stage: failureStage, failed_at: new Date().toISOString() })
    .eq('id', attemptId).eq('status', 'claimed').select('id').maybeSingle()
  if (error) throw error
  if (!data) throw new QuoteWorkflowConflictError('The delivery attempt changed before failure could be recorded.')
}

export async function completeFinalQuoteSend(quoteRef: string, attemptId: string, documentVersion: number) {
  const db = getAdminSupabase()
  const sentAt = new Date().toISOString()
  const { data, error } = await db.rpc('finalize_final_quote_send', {
    p_quote_ref: quoteRef,
    p_attempt_id: attemptId,
    p_document_version: documentVersion,
    p_sent_at: sentAt,
  })
  if (error) throw error
  if (!data) throw new Error('The send could not be finalized.')
  return { sentAt }
}

export async function getUnresolvedFinalQuoteSendAttempt(quoteRef: string) {
  const db = getAdminSupabase()
  const { data, error } = await db.from('quote_send_attempts')
    .select('id, status, recipient, document_variant, document_version, provider_message_id, claimed_at, provider_accepted_at')
    .eq('quote_ref', quoteRef).in('status', ['claimed', 'provider_accepted']).order('claimed_at', { ascending: false }).limit(1).maybeSingle()
  if (error) throw error
  return data
}

export async function reconcileFinalQuoteSend(
  quoteRef: string, attemptId: string, resolution: 'confirmed_rejected' | 'confirmed_accepted',
  evidence: string, actor: QuoteWorkflowActor, providerMessageId?: string
) {
  const db = getAdminSupabase()
  const { data, error } = await db.rpc('reconcile_final_quote_send', {
    p_quote_ref: quoteRef, p_attempt_id: attemptId, p_resolution: resolution, p_evidence: evidence,
    p_actor: actor, p_provider_message_id: providerMessageId || null, p_reconciled_at: new Date().toISOString(),
  })
  if (error) throw error
  if (!data) throw new QuoteWorkflowConflictError('The delivery attempt is no longer unresolved or did not match this quote.')
  return data
}

export function getFirmQuotePreview(record: Pick<QuoteWorkflowRecord, 'firmQuoteDraft'>, pricingConfig: QuotePricingConfig,
  roomTypeConfig?: QuoteRoomTypeConfig): FirmQuotePreview {
  return buildFirmQuotePreview(record.firmQuoteDraft, pricingConfig, roomTypeConfig)
}

export async function archiveFinalQuoteEmail(attemptId: string, payload: Record<string, unknown>) {
  const { data, error } = await getAdminSupabase().from('quote_send_attempts')
    .update({ email_snapshot: payload }).eq('id', attemptId).eq('status', 'claimed')
    .is('email_snapshot', null).select('id').maybeSingle()
  if (error) throw error
  if (!data) throw new QuoteWorkflowConflictError('Unable to archive this quote email before sending.')
}
