import { machineCleanError } from '@/lib/machineClean'
import { getWorkflowInputError, validWorkflowInput } from '@/lib/securityInput'
import { rejectLargePayload } from '@/lib/abuseProtection'
import { NextRequest, NextResponse } from 'next/server'
import { getAdminSessionIdentityFromRequest, isAuthorizedAdminRequest } from '@/lib/adminAuth'
import { getQuoteWorkflowByRef, QuoteWorkflowConflictError, reviewQuoteWorkflowByRef, reviseQuoteWorkflowByRef, saveQuoteWorkflowByRef } from '@/lib/quoteWorkflowData'
import { getFinalQuoteReadiness, isEditableFirmQuoteStatus, parseFirmQuoteDraft, parseInspectionReport } from '@/lib/quoteWorkflow'
import { getQuoteRoomTypeConfig } from '@/lib/roomTypeConfig'
import { getQuotePricingConfig } from '@/lib/pricing'

export async function GET(request: NextRequest, props: { params: Promise<{ ref: string }> }) {
  const params = await props.params
  if (!await isAuthorizedAdminRequest(request)) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
  }

  const quote = await getQuoteWorkflowByRef(params.ref)
  if (!quote) {
    return NextResponse.json({ success: false, error: 'Quote not found.' }, { status: 404 })
  }

  const [pricingConfig, roomTypeConfig] = await Promise.all([getQuotePricingConfig(), getQuoteRoomTypeConfig()])
  return NextResponse.json({ success: true, quote, pricingConfig, roomTypeConfig }, { headers: { 'Cache-Control': 'no-store' } })
}

export async function POST(request: NextRequest, props: { params: Promise<{ ref: string }> }) {
  const params = await props.params
  if (!await isAuthorizedAdminRequest(request)) {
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
    const quote = await getQuoteWorkflowByRef(params.ref)
    const roomTypeConfig = await getQuoteRoomTypeConfig()

    if (!quote) {
      return NextResponse.json({ success: false, error: 'Quote not found.' }, { status: 404 })
    }

    const acceptedRevision = quote.status === 'accepted' || quote.firmQuoteDraft.status === 'accepted'
    if (requestedStatus === 'accepted' && !acceptedRevision) {
      return NextResponse.json({ success: false, error: 'Accepted status can only be preserved while correcting an accepted final quote.' }, { status: 400 })
    }

    if (!quote.workflowColumnsAvailable) {
      return NextResponse.json(
        { success: false, error: 'Workflow storage columns are not available yet. Apply the quote workflow migration first.' },
        { status: 409 }
      )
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

    const identity = await getAdminSessionIdentityFromRequest(request)
    if (!identity) return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 })
    const actor = { kind: 'staff_account' as const, id: identity.id, name: identity.username }

    if (acceptedRevision && !quote.finalDocument) {
      if (!await isAuthorizedAdminRequest(request, 'owner')) {
        return NextResponse.json({ success: false, error: 'Only the owner can correct an accepted quote.' }, { status: 403 })
      }
      if (body.initializeAccepted !== true || requestedStatus !== 'accepted' || typeof body.expectedUpdatedAt !== 'string' || !Number.isFinite(Date.parse(body.expectedUpdatedAt))) {
        return NextResponse.json({ success: false, error: 'Reload the accepted quote before saving a correction.' }, { status: 409 })
      }
      const document = await reviseQuoteWorkflowByRef(params.ref, 0, inspectionReport, firmQuoteDraft, actor,
        await getQuotePricingConfig(), roomTypeConfig, body.expectedUpdatedAt)
      return NextResponse.json({ success: true, status: 'accepted', revised: true, documentVersion: document.version })
    }

    if (quote.finalDocument) {
      if (acceptedRevision && !await isAuthorizedAdminRequest(request, 'owner')) {
        return NextResponse.json({ success: false, error: 'Only the owner can correct an accepted quote from the admin workbench.' }, { status: 403 })
      }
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
      const document = await reviewQuoteWorkflowByRef(params.ref, inspectionReport, firmQuoteDraft, actor, await getQuotePricingConfig(), roomTypeConfig)
      return NextResponse.json({ success: true, status: firmQuoteDraft.status, documentVersion: document.version })
    }
    await saveQuoteWorkflowByRef(params.ref, inspectionReport, firmQuoteDraft)

    return NextResponse.json({ success: true, status: firmQuoteDraft.status })
  } catch (error) {
    console.error('[api/admin/quotes/[ref]/workflow] Failed to save workflow:', error)
    if (error instanceof QuoteWorkflowConflictError) {
      return NextResponse.json({ success: false, error: error.message }, { status: 409 })
    }
    return NextResponse.json(
      { success: false, error: 'The quote workflow could not be saved.' },
      { status: 500 }
    )
  }
}
