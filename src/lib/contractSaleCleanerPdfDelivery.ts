import 'server-only'
import type { ContractProductActor } from '@/lib/contractProductAuth'
import { ContractProductError } from '@/lib/contractProducts'
import { getAdminSupabase } from '@/lib/supabase'
import { EmailProviderRejectedError, sendEmailOrThrow } from '@/lib/email'
import { writeAuditLogStrict } from '@/lib/auditLog'

export async function lastSentCleanerPdf(saleId: string, fingerprint: string) {
  const { data, error } = await getAdminSupabase().from('contract_sale_followups').select('id,created_at')
    .eq('sale_id', saleId).eq('audience', 'cleaner').eq('fingerprint', fingerprint).eq('status', 'sent')
    .order('created_at', { ascending: false }).limit(1).maybeSingle()
  if (error) throw error
  return data
}

// Called only with server-rendered, fingerprint-checked attachments.
export async function deliverCleanerSalePdf(actor: ContractProductActor, input: {
  saleId: string
  productId: string
  requestId: unknown
  to: string
  replyTo: string
  from: string
  subject: string
  html: string
  text?: string
  attachment: { filename: string; content: string }
  pdfHash: string
  fingerprint: string
} & ({ kind: 'scope' } | { kind: 'checklist'; previousSendId: string | null })) {
  const { saleId, to, replyTo, from, subject, html, attachment, pdfHash, fingerprint } = input
  const db = getAdminSupabase()
  if (typeof input.requestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input.requestId)) throw new ContractProductError('Preview the email again before sending.')
  const { data: existing, error: lookupError } = await db.from('contract_sale_followups').select('status, fingerprint').eq('id', input.requestId).eq('sale_id', saleId).maybeSingle()
  if (lookupError) throw lookupError
  if (existing) {
    if (existing.status === 'sent' && existing.fingerprint === fingerprint) return { sent: true }
    throw new ContractProductError('This send was already attempted. Check Follow Up history before sending again.', 409)
  }
  // Shared unresolved-send index prevents concurrent/uncertain sends to this cleaner audience.
  const { error: claimError } = await db.from('contract_sale_followups').insert({ id: input.requestId, sale_id: saleId, audience: 'cleaner', recipient: to, subject, html, fingerprint, sender_name: actor.displayName, sent_by_staff_id: actor.id, status: 'pending', attachments: [attachment] })
  if (claimError) {
    if (claimError.code === '23505') throw new ContractProductError('An email is already pending or has an uncertain outcome. Check Follow Up history before sending again.', 409)
    throw claimError
  }
  // A separate send could have finished between checking the preview and
  // obtaining the unique pending row. Recheck while we hold that row.
  if (input.kind === 'checklist') {
    try {
      const last = await lastSentCleanerPdf(saleId, fingerprint)
      if ((last?.id ?? null) !== input.previousSendId) {
        throw new ContractProductError('This checklist was just sent. Review Follow Up history before sending another copy.', 409)
      }
    } catch (error) {
      const { error: releaseError } = await db.from('contract_sale_followups').update({ status: 'failed' }).eq('id', input.requestId)
      if (releaseError) throw new ContractProductError('No email sent. Check the pending entry in Follow Up history.', 409)
      throw error
    }
  }
  let status = 'unknown'
  let providerId: string | null = null
  try {
    await writeAuditLogStrict('contract_sale', saleId, `contract_sale.cleaner_${input.kind}_email.requested`, { actorId: actor.id, followupId: input.requestId, productId: input.productId, pdfHash, attachmentName: attachment.filename })
    const result = await sendEmailOrThrow({ from, to, replyTo, subject, html, ...(input.text ? { text: input.text } : {}), attachments: [attachment] }, { idempotencyKey: `cleaner-${input.kind}-${input.requestId}` }) as { id?: string } | null
    providerId = result?.id ?? null
    status = providerId ? 'sent' : 'unknown'
  } catch (sendError) {
    status = sendError instanceof EmailProviderRejectedError ? 'failed' : 'unknown'
  }
  const { error: updateError } = await db.from('contract_sale_followups').update({ status, provider_message_id: providerId }).eq('id', input.requestId)
  if (updateError || status === 'unknown') throw new ContractProductError('Delivery is uncertain. Check provider activity before sending again.', 502)
  if (status === 'failed') throw new ContractProductError('The provider rejected the email. Check the cleaner email address before trying again.', 502)
  return { sent: true }
}
