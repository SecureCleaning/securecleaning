import 'server-only'
import { createHash } from 'node:crypto'
import type { ContractProductActor } from '@/lib/contractProductAuth'
import { getAuthorizedSale } from '@/lib/contractSales'
import { ContractProductError, getContractProductCleanerScope } from '@/lib/contractProducts'
import { getAdminSupabase } from '@/lib/supabase'
import { normalizeInvoiceEmail } from '@/lib/contractSalePolicy'
import { buildCleanerScopePdf } from '@/lib/contractSaleChecklistPdf'
import { cleanerScopeEmailDraft } from '@/lib/cleanerScopeEmailTemplate'
import { loadCleanerScopeEmailTemplate, parseCleanerScopeMessage } from '@/lib/cleanerScopeEmailTemplateServer'
import { richEmailFingerprint } from '@/lib/richEmailServer'
import { deliverCleanerSalePdf } from '@/lib/contractSaleCleanerPdfDelivery'

export async function contractSaleScopeEmail(actor: ContractProductActor, input: Record<string, unknown>) {
  const saleId = typeof input.saleId === 'string' ? input.saleId : ''
  const sale = await getAuthorizedSale(actor, saleId)
  if (sale.status === 'cancelled') throw new ContractProductError('Cannot email the scope for a cancelled sale.', 409)
  const db = getAdminSupabase()
  // Resolve both the recipient and privacy-screened product snapshot on the server, again on send.
  const { data: cleaner, error } = await db.from('cleaners').select('email, contact_name').eq('id', sale.cleaner_id).single()
  if (error) throw error
  const to = normalizeInvoiceEmail(cleaner?.email)
  const replyTo = normalizeInvoiceEmail(actor.email)
  if (!to || !replyTo) throw new ContractProductError('The cleaner and your staff account need valid email addresses.', 409)
  const { productCode, scope } = await getContractProductCleanerScope(actor, String(sale.product_id))
  const hasDraft = ['subject', 'body', 'bodyHtml', 'bodyDocument'].some(key => Object.prototype.hasOwnProperty.call(input, key))
  const defaultDraft = input.action === 'scope-email.draft' || !hasDraft
    ? cleanerScopeEmailDraft(await loadCleanerScopeEmailTemplate(), {
      product_code: productCode, cleaner_first_name: String(cleaner?.contact_name || '').trim().split(/\s+/)[0] || 'there', sender_name: actor.displayName,
    }) : null
  if (input.action === 'scope-email.draft') return { ...defaultDraft, to, replyTo }
  const { subject, text, html } = parseCleanerScopeMessage(defaultDraft ?? input)
  const pdf = buildCleanerScopePdf(productCode, scope)
  if (pdf.length > 2_500_000) throw new ContractProductError('The scope PDF is too large to email. Contact an administrator.', 409)
  const attachment = { filename: `cleaner-scope-${productCode.replace(/[^a-z0-9-]/gi, '')}.pdf`, content: pdf.toString('base64') }
  const from = process.env.FROM_EMAIL ?? 'quotes@securecleaning.com.au'
  const pdfHash = createHash('sha256').update(pdf).digest('hex')
  const fingerprint = richEmailFingerprint({ subject, html, text, context: JSON.stringify([saleId, sale.cleaner_id, sale.product_id, to, replyTo, from, actor.id, attachment.filename, pdfHash]) })
  if (input.action === 'scope-email.preview') return { to, from, replyTo, subject, html, fingerprint, attachment }
  if (input.action !== 'scope-email.send') throw new ContractProductError('Select a valid cleaner scope email action.')
  if (input.fingerprint !== fingerprint) throw new ContractProductError('The scope, recipient or email changed. Preview it again before sending.', 409)
  return deliverCleanerSalePdf(actor, {
    kind: 'scope', saleId, productId: String(sale.product_id), requestId: input.requestId,
    to, replyTo, subject, html, from, attachment, pdfHash, fingerprint,
  })
}
