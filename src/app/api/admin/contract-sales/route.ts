import { NextRequest, NextResponse } from 'next/server'
import { rejectCrossOriginMutation, rejectLargePayload, rateLimit } from '@/lib/abuseProtection'
import { getContractProductActor } from '@/lib/contractProductAuth'
import {
  amendContractSalePrice,
  applyContractSaleInvoiceBankDetails,
  cancelContractSale,
  completeContractSaleHandover,
  completeContractSaleInspection,
  confirmContractSalePayment,
  createCleanerInsideContractSale,
  createContractSale,
  createContractSaleAgreement,
  createClientServiceAgreement,
  createContractSalePaymentPlan,
  previewContractSaleInspectionConfirmations,
  previewContractSaleInspectionEmail,
  saveContractSaleChecklist,
  sendContractSaleInspectionAvailabilityRequest,
  getContractSaleWorkspace,
  getContractSaleInvoiceEmailPreview,
  issueContractSaleInvoice,
  recordContractSalePayment,
  rejectContractSalePayment,
  resendContractSaleInvoice,
  scheduleContractSaleInspection,
  sendContractSaleAgreement,
  updateContractSale,
  updateContractSaleCleanerProfileTemplate,
  updateContractSaleHandoverEmailTemplate,
  updateContractSaleInvoiceTemplate,
  updateContractSaleInspectionTemplate,
} from '@/lib/contractSales'
import { ContractProductError } from '@/lib/contractProducts'

import { manageCleanerScopeEmailTemplate } from '@/lib/cleanerScopeEmailTemplateServer'
import { contractSaleScopeEmail } from '@/lib/contractSaleScopeEmail'
import { contractSaleChecklistEmail } from '@/lib/contractSaleChecklistEmail'
import { contractSaleFollowup } from '@/lib/contractSaleFollowups'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const actor = await getContractProductActor(request)
  if (!actor) return NextResponse.json({ success: false, error: 'Product sale access required.' }, { status: 403 })
  try {
    return NextResponse.json({ success: true, ...(await getContractSaleWorkspace(actor)) })
  } catch (error) {
    console.error('[api/admin/contract-sales] Failed to load:', error)
    return NextResponse.json({ success: false, error: 'Unable to load product sales.' }, { status: 500 })
  }
}

export async function POST(request: NextRequest) {
  const blocked = rejectCrossOriginMutation(request) ?? await rejectLargePayload(request, 512 * 1024)
  if (blocked) return blocked
  const actor = await getContractProductActor(request)
  if (!actor) return NextResponse.json({ success: false, error: 'Product sale access required.' }, { status: 403 })
  try {
    const body = await request.json() as Record<string, unknown>
    const action = typeof body.action === 'string' ? body.action : ''
    if (action === 'checklist-email.preview' || action === 'checklist-email.send') {
      const limited = await rateLimit(request, { key: `contract-sale-checklist-email:${actor.id}:${action}`, limit: action === 'checklist-email.send' ? 20 : 120, windowMs: 60 * 60 * 1000 })
      if (limited) return limited
      return NextResponse.json({ success: true, result: await contractSaleChecklistEmail(actor, body) }, { headers: { 'Cache-Control': 'private, no-store' } })
    }
    if (['scope-email.draft', 'scope-email.preview', 'scope-email.send', 'scope-email-template.get', 'scope-email-template.update'].includes(action)) {
      const limited = await rateLimit(request, { key: `contract-sale-scope-email:${actor.id}:${action}`, limit: action === 'scope-email.send' ? 20 : 120, windowMs: 60 * 60 * 1000 })
      if (limited) return limited
      return NextResponse.json({ success: true, result: await (action.startsWith('scope-email-template.') ? manageCleanerScopeEmailTemplate(actor, body) : contractSaleScopeEmail(actor, body)) }, { headers: { 'Cache-Control': 'private, no-store' } })
    }
    if (['followup.history', 'followup.template', 'followup.preview', 'followup.send'].includes(action)) {
      const limited = await rateLimit(request, { key: `contract-sale-followup:${actor.id}:${action}`, limit: action === 'followup.send' ? 20 : 120, windowMs: 60 * 60 * 1000 })
      if (limited) return limited
      return NextResponse.json({ success: true, result: await contractSaleFollowup(actor, body) })
    }
    if (action === 'cleaner.create') return NextResponse.json({ success: true, result: await createCleanerInsideContractSale(actor, body) })
    if (action === 'sale.create') return NextResponse.json({ success: true, result: await createContractSale(actor, body) })
    if (action === 'sale.amend') return NextResponse.json({ success: true, result: await amendContractSalePrice(actor, body) })
    if (action === 'sale.update') return NextResponse.json({ success: true, result: await updateContractSale(actor, body) })
    if (action === 'invoice-template.update') return NextResponse.json({ success: true, result: await updateContractSaleInvoiceTemplate(actor, body) })
    if (action === 'cleaner-profile-template.update') return NextResponse.json({ success: true, result: await updateContractSaleCleanerProfileTemplate(actor, body) })
    if (action === 'handover-template.update') return NextResponse.json({ success: true, result: await updateContractSaleHandoverEmailTemplate(actor, body) })
    if (action === 'inspection-template.update') return NextResponse.json({ success: true, result: await updateContractSaleInspectionTemplate(actor, body) })
    if (action === 'inspection-email.preview') return NextResponse.json({ success: true, result: await previewContractSaleInspectionEmail(actor, body) })
    if (action === 'inspection-confirmations.preview') return NextResponse.json({ success: true, result: await previewContractSaleInspectionConfirmations(actor, body) })
    if (action === 'inspection-availability.send') {
      const limited = await rateLimit(request, { key: `contract-sale-inspection-availability:${actor.id}`, limit: 20, windowMs: 60 * 60 * 1000 })
      if (limited) return limited
      return NextResponse.json({ success: true, result: await sendContractSaleInspectionAvailabilityRequest(actor, body) })
    }
    if (action === 'inspection-checklist.save') return NextResponse.json({ success: true, result: await saveContractSaleChecklist(actor, body) })
    if (action === 'invoice-bank.apply') return NextResponse.json({ success: true, result: await applyContractSaleInvoiceBankDetails(actor, body) })
    if (action === 'invoice-email.preview') return NextResponse.json({ success: true, result: await getContractSaleInvoiceEmailPreview(actor, body) })
    if (action === 'invoice.issue') {
      const limited = await rateLimit(request, { key: `contract-sale-invoice:${actor.id}`, limit: 20, windowMs: 60 * 60 * 1000 })
      if (limited) return limited
      return NextResponse.json({ success: true, result: await issueContractSaleInvoice(actor, body) })
    }
    if (action === 'invoice.resend') {
      const limited = await rateLimit(request, { key: `contract-sale-invoice-resend:${actor.id}`, limit: 20, windowMs: 60 * 60 * 1000 })
      if (limited) return limited
      return NextResponse.json({ success: true, result: await resendContractSaleInvoice(actor, body) })
    }
    if (action === 'payment.record') {
      const limited = await rateLimit(request, { key: `contract-sale-payment:${actor.id}`, limit: 60, windowMs: 60 * 60 * 1000 })
      if (limited) return limited
      return NextResponse.json({ success: true, result: await recordContractSalePayment(actor, body) })
    }
    if (action === 'payment.confirm') return NextResponse.json({ success: true, result: await confirmContractSalePayment(actor, body) })
    if (action === 'payment.reject') return NextResponse.json({ success: true, result: await rejectContractSalePayment(actor, body) })
    if (action === 'inspection.schedule') {
      const limited = await rateLimit(request, { key: `contract-sale-inspection:${actor.id}`, limit: 20, windowMs: 60 * 60 * 1000 })
      if (limited) return limited
      return NextResponse.json({ success: true, result: await scheduleContractSaleInspection(actor, body) })
    }
    if (action === 'inspection.complete') return NextResponse.json({ success: true, result: await completeContractSaleInspection(actor, body) })
    if (action === 'agreement.create') return NextResponse.json({ success: true, result: await createContractSaleAgreement(actor, body) })
    if (action === 'client-service-agreement.create') {
      const limited = await rateLimit(request, { key: `client-service-agreement:${actor.id}`, limit: 60, windowMs: 60 * 60 * 1000 })
      if (limited) return limited
      return NextResponse.json({ success: true, result: await createClientServiceAgreement(actor, body) })
    }
    if (action === 'agreement.send') {
      const limited = await rateLimit(request, { key: `contract-sale-agreement:${actor.id}`, limit: 20, windowMs: 60 * 60 * 1000 })
      if (limited) return limited
      return NextResponse.json({ success: true, result: await sendContractSaleAgreement(actor, body) })
    }
    if (action === 'payment-plan.create') return NextResponse.json({ success: true, result: await createContractSalePaymentPlan(actor, body) })
    if (action === 'handover.complete') return NextResponse.json({ success: true, result: await completeContractSaleHandover(actor, body) })
    if (action === 'sale.cancel') return NextResponse.json({ success: true, result: await cancelContractSale(actor, body) })
    return NextResponse.json({ success: false, error: 'Select a valid product sale action.' }, { status: 400 })
  } catch (error) {
    if (error instanceof ContractProductError) return NextResponse.json({ success: false, error: error.message }, { status: error.status })
    console.error('[api/admin/contract-sales] Operation failed:', error)
    return NextResponse.json({ success: false, error: 'Unable to complete the product sale operation.' }, { status: 500 })
  }
}
