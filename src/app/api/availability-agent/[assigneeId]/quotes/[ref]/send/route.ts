import { recordQuoteSmsRequest } from '@/lib/quoteSmsRequest'
import { getQuoteEmailRouting, QuoteAgentEmailError } from '@/lib/quoteEmailRecipients'
import { parseRichEmailContent } from '@/lib/richEmailServer'
import { randomUUID } from 'node:crypto'
import { NextRequest, NextResponse } from 'next/server'
import { getAvailabilityAssignee, getAvailabilityConfig } from '@/lib/availability'
import { isAuthorizedAvailabilityAgentRequest } from '@/lib/availabilityAgentAuth'
import { canAvailabilityAgentAccessQuote } from '@/lib/clientCrmQuoteAccess'
import { getAdminSessionIdentityFromRequest } from '@/lib/adminAuth'
import { getStaffAccountById } from '@/lib/staffAccounts'
import { EmailProviderRejectedError, buildUpdatedQuoteEmail, sendUpdatedQuoteEmail } from '@/lib/email'
import {
  archiveFinalQuoteEmail, completeFinalQuoteSend, createFinalQuoteSendAttempt,
  getPublicQuoteWorkflowByRef, getQuoteWorkflowByRef, recordFinalQuoteProviderAccepted, recordFinalQuoteSendFailure,
} from '@/lib/quoteWorkflowData'
import { getFinalQuoteReadiness } from '@/lib/quoteWorkflow'
import { machineCleanError } from '@/lib/machineClean'
import { getSendFailureDisposition, resolveFinalQuoteRecipient } from '@/lib/finalQuoteSendPolicy'

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export async function POST(
  request: NextRequest,
  props: { params: Promise<{ assigneeId: string; ref: string }> }
) {
  const params = await props.params
  if (!await isAuthorizedAvailabilityAgentRequest(request, params.assigneeId)) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  }
  let attemptId: string | null = null
  let providerAccepted = false
  let providerCallStarted = false
  try {
    const config = await getAvailabilityConfig()
    const assignee = getAvailabilityAssignee(config, params.assigneeId)
    const quote = await getQuoteWorkflowByRef(params.ref)
    if (!assignee || !quote) return NextResponse.json({ success: false, error: 'Quote not found.' }, { status: 404 })
    const allowed = await canAvailabilityAgentAccessQuote(config, params.assigneeId, quote)
    if (!allowed) return NextResponse.json({ success: false, error: 'This quote is outside your assigned service region.' }, { status: 403 })
    const accepted = quote.status === 'accepted' || quote.firmQuoteDraft.status === 'accepted'
    const readiness = getFinalQuoteReadiness(accepted && quote.finalDocument
      ? { ...quote.finalDocument.firmQuoteDraft, status: 'reviewed' } : quote.firmQuoteDraft)
    if (!quote.workflowColumnsAvailable || !quote.finalDocument || !readiness.ready) {
      return NextResponse.json({ success: false, error: readiness.errors[0] ?? 'The final document is not ready.' }, { status: 409 })
    }
    const body = await request.json().catch(() => ({})) as { expectedDocumentVersion?: unknown; previewOnly?: unknown; quoteRequestConfirmed?: unknown; to?: unknown; subject?: unknown; message?: unknown; messageHtml?: unknown; messageDocument?: unknown }
    const machineClean = quote.finalDocument.firmQuoteDraft.machineClean
    const offerError = machineCleanError(machineClean, quote.finalDocument.inputs, quote.inputs.city)
    if (offerError) return NextResponse.json({ success: false, error: offerError }, { status: 409 })
    if ((accepted || machineClean || body.expectedDocumentVersion !== undefined) && body.expectedDocumentVersion !== quote.finalDocument.version) {
      return NextResponse.json({ success: false, error: 'The saved quote has changed. Reopen and preview the latest saved correction before sending.' }, { status: 409 })
    }
    if (accepted && quote.sentAt) {
      return NextResponse.json({ success: false, error: 'This accepted version has already been emailed. Save a new correction before emailing again.' }, { status: 409 })
    }
    const recipient = resolveFinalQuoteRecipient(quote.finalDocument.inputs.email, body.to)
    if (!recipient.matches) {
      return NextResponse.json({ success: false, error: 'The recipient must match the reviewed final document.' }, { status: 400 })
    }
    const to = recipient.authoritative
    const subject = typeof body.subject === 'string' ? body.subject.trim() : undefined
    const message = typeof body.message === 'string' ? body.message.trim() : undefined
    if (to.length > 254 || !EMAIL_PATTERN.test(to)) return NextResponse.json({ success: false, error: 'Enter a valid customer email address.' }, { status: 400 })
    if (subject && subject.length > 180) return NextResponse.json({ success: false, error: 'The email subject is too long.' }, { status: 400 })
    if (message && message.length > 4000) return NextResponse.json({ success: false, error: 'The email message is too long.' }, { status: 400 })

    const sessionIdentity = await getAdminSessionIdentityFromRequest(request)
    const staffAccount = sessionIdentity ? await getStaffAccountById(sessionIdentity.id) : null
    const actor = staffAccount?.active && staffAccount.role === 'agent' && staffAccount.availability_assignee_id === assignee.id
      ? { kind: 'staff_account' as const, id: staffAccount.id, name: staffAccount.display_name || staffAccount.username }
      : { kind: 'agent_session' as const, id: assignee.id, name: assignee.name }
    const richMessage = parseRichEmailContent({ ...body, message: message || `Following our review of your requirements, your ${quote.hasPreviousQuoteEmail ? 'updated ' : ''}quote is ready to view online.` }, { text: 'message', html: 'messageHtml', document: 'messageDocument', maxText: 4000 })
    const routing = await getQuoteEmailRouting(params.ref, quote.finalDocument.inputs, to)
    if (body.previewOnly === true) {
      const preview = await buildUpdatedQuoteEmail(params.ref, quote.finalDocument.inputs, quote.finalDocument.displayPrice, {
        isUpdate: quote.hasPreviousQuoteEmail === true, validUntil: quote.validUntil, to, agentCc: routing.cc, agentReplyTo: routing.replyTo, subject, message: richMessage.text, messageHtml: richMessage.html,
        includeConsumablesCatalogue: quote.finalDocument.firmQuoteDraft.includeConsumablesCatalogue,
        machineClean,
      })
      return NextResponse.json({ success: true, preview }, { headers: { 'Cache-Control': 'no-store' } })
    }
    if (body.quoteRequestConfirmed === true) {
      await recordQuoteSmsRequest({ quoteRef: params.ref, phone: quote.finalDocument.inputs.phone, source: 'agent_request', actorId: actor.id, allowed: true })
    }
    attemptId = randomUUID()
    if (!await createFinalQuoteSendAttempt(params.ref, attemptId, actor, to, quote.finalDocument.version)) {
      return NextResponse.json({ success: false, error: 'This final quote already has a sent or unresolved delivery attempt.' }, { status: 409 })
    }
    const finalQuote = await getPublicQuoteWorkflowByRef(params.ref, 'final')
    if (!finalQuote) throw new Error('Final document unavailable after send claim.')
    if (finalQuote.finalDocument?.version !== quote.finalDocument.version) throw new Error('Final document version changed after send claim.')
    const providerResult = await sendUpdatedQuoteEmail(finalQuote.quoteRef, finalQuote.inputs, finalQuote.displayPrice, {
      machineClean,
      archiveBeforeSend: async payload => { await archiveFinalQuoteEmail(attemptId!, payload); providerCallStarted = true },
      isUpdate: quote.hasPreviousQuoteEmail === true, validUntil: quote.validUntil, to, agentCc: routing.cc, agentReplyTo: routing.replyTo, subject, message: richMessage.text, messageHtml: richMessage.html, includeConsumablesCatalogue: finalQuote.firmQuoteDraft.includeConsumablesCatalogue,
    })
    providerAccepted = true
    await recordFinalQuoteProviderAccepted(attemptId, typeof providerResult?.id === 'string' ? providerResult.id : null)
    const completed = await completeFinalQuoteSend(params.ref, attemptId, quote.finalDocument.version)
    attemptId = null
    return NextResponse.json({ success: true, status: accepted ? 'accepted' : 'sent', sentAt: completed.sentAt, recipient: to, documentVariant: 'final' })
  } catch (error) {
    const disposition = getSendFailureDisposition(providerCallStarted, providerAccepted, error instanceof EmailProviderRejectedError)
    if (attemptId && disposition.markFailed && disposition.failureStage) await recordFinalQuoteSendFailure(attemptId, disposition.failureStage)
    console.error('[api/availability-agent/quote-send] Failed to send final quote:', error)
    return NextResponse.json({
      success: false,
      error: error instanceof QuoteAgentEmailError ? error.message : disposition.error,
      reconciliationRequired: disposition.reconciliationRequired,
      providerAccepted: disposition.providerAccepted,
    }, { status: disposition.status })
  }
}
