import 'server-only'
import { createHash } from 'node:crypto'
import type { ContractProductActor } from '@/lib/contractProductAuth'
import { ContractProductError, getContractProductCleanerScope } from '@/lib/contractProducts'
import { getAuthorizedSale, loadSaleContext, parseChecklist } from '@/lib/contractSales'
import { getAdminSupabase } from '@/lib/supabase'
import { normalizeInvoiceEmail } from '@/lib/contractSalePolicy'
import { buildContractSaleChecklistPdf } from '@/lib/contractSaleChecklistPdf'
import { renderContractSaleInspectionEmail } from '@/lib/contractSaleInspectionEmail'
import { deliverCleanerSalePdf, lastSentCleanerPdf } from '@/lib/contractSaleCleanerPdfDelivery'
import { richEmailFingerprint } from '@/lib/richEmailServer'

const allowed = new Set(['action', 'saleId', 'updatedAt', 'includeScope', 'includeSecurity', 'fingerprint', 'requestId', 'resend'])

function mailbox(value: unknown) {
  if (typeof value !== 'string' || value.length > 320 || /[,;<>\r\n]/.test(value)) return ''
  return normalizeInvoiceEmail(value)
}

export async function contractSaleChecklistEmail(actor: ContractProductActor, input: Record<string, unknown>) {
  const { action, saleId, includeScope, includeSecurity, updatedAt, requestId } = input
  if (Object.keys(input).some(key => !allowed.has(key)) || (action !== 'checklist-email.preview' && action !== 'checklist-email.send')
    || typeof saleId !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(saleId)
    || typeof updatedAt !== 'string' || !updatedAt || typeof includeScope !== 'boolean' || typeof includeSecurity !== 'boolean') {
    throw new ContractProductError('Refresh the sale and preview the saved checklist again.')
  }
  const sale = await getAuthorizedSale(actor, saleId)
  if (sale.status === 'cancelled') throw new ContractProductError('A cancelled sale cannot email a checklist.', 409)
  const db = getAdminSupabase()
  const { data: saved, error } = await db.from('contract_sale_site_checklists')
    .select('id,checklist_data,updated_at').eq('sale_id', saleId).maybeSingle()
  if (error) throw error
  if (!saved) throw new ContractProductError('Save the checklist before emailing it.', 409)
  if (saved.updated_at !== updatedAt) throw new ContractProductError('The saved checklist has changed. Refresh the sale and preview it again.', 409)
  const checklist = parseChecklist(saved.checklist_data)
  if (!checklist.siteAddress || !checklist.clientContact || !checklist.cleanerContact) {
    throw new ContractProductError('Save the site, client and cleaner details before emailing the checklist.', 409)
  }

  // The editable contact fields describe the site. They never route delivery.
  const { cleaner, client, product } = await loadSaleContext(sale)
  const to = mailbox(cleaner.email)
  const replyTo = mailbox(actor.email)
  if (!to || !replyTo) throw new ContractProductError('The linked cleaner and your Team Access profile need valid email addresses.', 409)
  if (to === mailbox(client?.email) || to === mailbox(checklist.clientEmail)) {
    throw new ContractProductError('The cleaner and client share this email address. Check their contact details before sending.', 409)
  }
  if (checklist.cleanerEmail && mailbox(checklist.cleanerEmail) !== to) {
    throw new ContractProductError('The checklist email differs from the linked cleaner. Check the cleaner details and save the correct email before sending.', 409)
  }
  const scope = includeScope ? (await getContractProductCleanerScope(actor, String(sale.product_id))).scope : null
  const pdf = buildContractSaleChecklistPdf({
    saleCode: String(sale.sale_code), productCode: String(product.product_code), checklist,
    includeScope, scope, completed: { includeSecurity },
  })
  if (pdf.length > 2_500_000) throw new ContractProductError('The PDF is too large to email. Try sending the checklist without the full scope.', 409)
  const attachment = { filename: `${String(sale.sale_code).replace(/[^a-z0-9-]/gi, '')}-completed-checklist.pdf`, content: pdf.toString('base64') }
  const from = process.env.FROM_EMAIL ?? 'quotes@securecleaning.com.au'
  const site = (checklist.siteName || checklist.clientBusiness || checklist.siteAddress).replace(/\s+/g, ' ').slice(0, 145)
  const { subject, html, bodyText } = renderContractSaleInspectionEmail('checklist', {
    subject: 'Completed site checklist - <<site_name>>',
    bodyText: [
      'Hi <<cleaner_first_name>>,',
      'Attached is the completed site checklist for <<site_name>>.' + (includeScope ? ' The full scope of works follows the checklist in the same PDF.' : ''),
      'Please review the site instructions before your next visit. If anything is unclear or needs updating, reply to this email.',
      ['Kind regards,', actor.displayName, actor.jobTitle, 'Secure Cleaning', actor.phone, replyTo].filter(Boolean).join('\n'),
    ].join('\n\n'),
    bodyHtml: '', bodyDocument: null,
  }, { cleaner_first_name: String(cleaner.contact_name || '').trim().split(/\s+/)[0] || 'there', site_name: site })

  const pdfHash = createHash('sha256').update(pdf).digest('hex')
  // Match identical attachments across staff accounts. Rechecking the last send
  // invalidates another open preview once a colleague has sent the same copy.
  const copyKey = createHash('sha256').update(JSON.stringify(['checklist', saleId, sale.cleaner_id, to, pdfHash])).digest('hex')
  const last = await lastSentCleanerPdf(saleId, copyKey)
  const fingerprint = richEmailFingerprint({
    subject, html, text: bodyText,
    context: JSON.stringify([copyKey, saved.id, updatedAt, actor.id, from, replyTo, attachment.filename, includeSecurity, includeScope, last?.id]),
  })
  if (action === 'checklist-email.preview') {
    return { to, from, replyTo, subject, html, fingerprint, attachment, lastSentAt: last?.created_at ?? null }
  }
  if (input.fingerprint !== fingerprint || (last && input.resend !== true)) {
    throw new ContractProductError('The checklist, recipient or sending history has changed. Preview again before sending.', 409)
  }
  return deliverCleanerSalePdf(actor, {
    kind: 'checklist', saleId, productId: String(sale.product_id), requestId, to, from, replyTo,
    subject, html, text: bodyText, attachment, pdfHash, fingerprint: copyKey, previousSendId: last?.id ?? null,
  })
}
