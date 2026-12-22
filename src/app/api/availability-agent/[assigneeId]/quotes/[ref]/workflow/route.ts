import { machineCleanError } from '@/lib/machineClean'
import { getWorkflowInputError, validWorkflowInput } from '@/lib/securityInput'
import { rejectLargePayload } from '@/lib/abuseProtection'
import { NextRequest, NextResponse } from 'next/server'
import { getAvailabilityAssignee, getAvailabilityConfig } from '@/lib/availability'
import { isAuthorizedAvailabilityAgentRequest } from '@/lib/availabilityAgentAuth'
import { canAvailabilityAgentAccessQuote } from '@/lib/clientCrmQuoteAccess'
import { getFinalQuoteReadiness, isEditableFirmQuoteStatus, parseFirmQuoteDraft, parseInspectionReport } from '@/lib/quoteWorkflow'
import { getQuoteWorkflowByRef, QuoteWorkflowConflictError, reviewQuoteWorkflowByRef, reviseQuoteWorkflowByRef, saveQuoteWorkflowByRef } from '@/lib/quoteWorkflowData'
import { getQuoteRoomTypeConfig } from '@/lib/roomTypeConfig'
import { getQuotePricingConfig } from '@/lib/pricing'
import { getAdminSessionIdentityFromRequest } from '@/lib/adminAuth'
import { getStaffAccountById } from '@/lib/staffAccounts'

export async function GET(request: NextRequest, props: { params: Promise<{ assigneeId: string; ref: string }> }) {
  const params = await props.params
  if (!await isAuthorizedAvailabilityAgentRequest(request, params.assigneeId)) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  const config = await getAvailabilityConfig()
  const quote = await getQuoteWorkflowByRef(params.ref)
  if (!getAvailabilityAssignee(config, params.assigneeId) || !quote) return NextResponse.json({ success: false, error: 'Quote not found.' }, { status: 404 })
  if (!await canAvailabilityAgentAccessQuote(config, params.assigneeId, quote)) return NextResponse.json({ success: false, error: 'This quote is outside your assigned service region.' }, { status: 403 })
  const [pricingConfig, roomTypeConfig] = await Promise.all([getQuotePricingConfig(), getQuoteRoomTypeConfig()])
  return NextResponse.json({ success: true, pricingConfig, roomTypeConfig }, { headers: { 'Cache-Control': 'no-store' } })
}

export async function POST(
  request: NextRequest,
  props: { params: Promise<{ assigneeId: string; ref: string }> }
) {
  const params = await props.params
  if (!await isAuthorizedAvailabilityAgentRequest(request, params.assigneeId)) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const oversized = await rejectLargePayload(request, 512 * 1024)
    if (oversized) return oversized
    const body = await request.json().catch(() => null)
    if (!validWorkflowInput(body)) return NextResponse.json({ success: false, error: getWorkflowInputError(body) ?? 'Invalid quote document fields.' }, { status: 400 })
    const requestedStatus = body?.firmQuoteDraft?.status
    if (!isEditableFirmQuoteStatus(requestedStatus) && requestedStatus !== 'accepted') {
      return NextResponse.json({ success: false, error: 'Save supports only draft or reviewed workflow states.' }, { status: 400 })
    }
    const config = await getAvailabilityConfig()
    const assignee = getAvailabilityAssignee(config, params.assigneeId)
    const roomTypeConfig = await getQuoteRoomTypeConfig()
    const quote = await getQuoteWorkflowByRef(params.ref, roomTypeConfig)

    if (!assignee || !quote) return NextResponse.json({ success: false, error: 'Quote not found.' }, { status: 404 })

    const acceptedRevision = Boolean(quote.finalDocument) && (quote.status === 'accepted' || quote.firmQuoteDraft.status === 'accepted')
    if (requestedStatus === 'accepted' && !acceptedRevision) {
      return NextResponse.json({ success: false, error: 'Accepted status can only be preserved while correcting an accepted final quote.' }, { status: 400 })
    }

    const allowed = await canAvailabilityAgentAccessQuote(config, params.assigneeId, quote)
    if (!allowed) return NextResponse.json({ success: false, error: 'This quote is outside your assigned service region.' }, { status: 403 })

    if (!quote.workflowColumnsAvailable) {
      return NextResponse.json({ success: false, error: 'Workflow storage columns are not available yet.' }, { status: 409 })
    }

    const inspectionReport = parseInspectionReport(body?.inspectionReport, quote.inputs)
    const firmQuoteDraft = parseFirmQuoteDraft(body?.firmQuoteDraft, quote.inputs, roomTypeConfig)
    if (firmQuoteDraft.machineClean) {
      const error = machineCleanError(firmQuoteDraft.machineClean, firmQuoteDraft.revisedInputs, quote.inputs.city)
      if (error) return NextResponse.json({ success: false, error }, { status: 400 })
    }
    const readiness = getFinalQuoteReadiness({ ...firmQuoteDraft, status: 'reviewed' })
    if ((firmQuoteDraft.status === 'reviewed' || firmQuoteDraft.status === 'accepted') && !readiness.ready) {
      return NextResponse.json({ success: false, error: readiness.errors[0] }, { status: 400 })
    }
    const sessionIdentity = await getAdminSessionIdentityFromRequest(request)
    const staffAccount = sessionIdentity ? await getStaffAccountById(sessionIdentity.id) : null
    const actor = staffAccount?.active && staffAccount.role === 'agent' && staffAccount.availability_assignee_id === assignee.id
      ? { kind: 'staff_account' as const, id: staffAccount.id, name: staffAccount.display_name || staffAccount.username }
      : { kind: 'agent_session' as const, id: assignee.id, name: assignee.name }

    if (quote.finalDocument) {
      if (body?.revision !== true || !Number.isInteger(body?.expectedDocumentVersion) || body.expectedDocumentVersion < 1) {
        return NextResponse.json({ success: false, error: 'A versioned final-quote revision is required.' }, { status: 409 })
      }
      const finalDocument = await reviseQuoteWorkflowByRef(
        params.ref, body.expectedDocumentVersion, inspectionReport, firmQuoteDraft, actor,
        await getQuotePricingConfig(), roomTypeConfig
      )
      return NextResponse.json({ success: true, status: finalDocument.firmQuoteDraft.status, revised: true, documentVersion: finalDocument.version })
    }

    if (quote.firmQuoteDraft.status === 'sent' || quote.firmQuoteDraft.status === 'accepted') {
      return NextResponse.json({ success: false, error: 'Reviewed and sent quotes cannot be changed by a normal save.' }, { status: 409 })
    }
    if (firmQuoteDraft.status === 'reviewed') {
      const document = await reviewQuoteWorkflowByRef(params.ref, inspectionReport, firmQuoteDraft, {
        ...actor,
      }, await getQuotePricingConfig(), roomTypeConfig)
      return NextResponse.json({ success: true, status: firmQuoteDraft.status, documentVersion: document.version })
    }
    await saveQuoteWorkflowByRef(params.ref, inspectionReport, firmQuoteDraft)

    return NextResponse.json({ success: true, status: firmQuoteDraft.status })
  } catch (error) {
    console.error('[api/availability-agent/quote-workflow] Failed to save workflow:', error)
    if (error instanceof QuoteWorkflowConflictError) {
      return NextResponse.json({ success: false, error: error.message }, { status: 409 })
    }
    return NextResponse.json({ success: false, error: 'The quote workflow could not be saved.' }, { status: 500 })
  }
}
