import 'server-only'
import { createHash } from 'node:crypto'
import type { PartnerActor } from './partnerBookingAuth'
import type { ClientCrmActor } from './clientCrmAuth'
import { getAdminSupabase } from './supabase'
import { PartnerError, PARTNER_REGIONS } from './partnerBookingPolicy'
import { informationRequestKey, partnerInformationDetails, PARTNER_INFORMATION_TEMPLATE, PARTNER_INFORMATION_SENDER_ID, PARTNER_INFORMATION_SENDER_EMAIL } from './partnerInformationPolicy'
import { loadPartnerConfig } from './partnerBookingAvailability'
import { compareBookingPriority } from './availabilityPriority'
import { listStaffAccounts } from './staffAccounts'
import { applyCrmTemplateTokens, getMissingCrmSignatureFields } from './clientCrmPolicy'
import { getCrmTemplateDocumentsForVersion, loadCrmTemplateDocumentContents } from './clientCrmTemplateDocuments'
import { parseRichEmailContent, sanitizeRichEmailHtml } from './richEmailServer'
import { plainTextToEmailHtml } from './richEmailContent'
import { buildCrmSignature, previewClientCrmEmail, sendClientCrmEmail } from './clientCrmEmail'
import { getCityTimeZone, getDateTimeInTimeZone } from './calendarInvite'

const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#039;')
async function configuration(actor: PartnerActor, city: string) {
  const db = getAdminSupabase()
  const [source, staff, templates] = await Promise.all([
    loadPartnerConfig(), listStaffAccounts(),
    db.from('crm_email_templates').select('id,name,subject,body,body_html,body_document,current_version,sms_notification')
      .eq('name', PARTNER_INFORMATION_TEMPLATE).eq('status', 'published').eq('visibility', 'shared'),
  ])
  if (templates.error) throw templates.error
  if (templates.data?.length !== 1 || templates.data[0].sms_notification) throw new PartnerError('The information email template needs a Secure Cleaning team check.', 409)
  const template = templates.data[0]
  // Regional ownership stays separate from the permanent owner email identity.
  const assignees = source.config.assignees.filter(a => a.active && a.city === city && actor.company.assignee_ids.includes(a.id)).sort(compareBookingPriority)
  const assignedStaff = assignees.map(a => staff.find(s => s.active && ['owner', 'manager', 'agent'].includes(s.role) && s.availabilityAssigneeId === a.id)).find(Boolean) as ClientCrmActor | undefined
  if (!assignedStaff) throw new PartnerError('The regional enquiry assignment needs a Secure Cleaning team check.', 409)
  const sender = staff.find(s => s.id === PARTNER_INFORMATION_SENDER_ID && s.active && s.role === 'owner'
    && s.email.trim().toLowerCase() === PARTNER_INFORMATION_SENDER_EMAIL) as ClientCrmActor | undefined
  if (!sender || getMissingCrmSignatureFields(sender).length) throw new PartnerError("Lyle's brochure email signature needs a Secure Cleaning team check.", 409)
  const documents = await getCrmTemplateDocumentsForVersion(template.id, template.current_version)
  if (documents.length !== 1) throw new PartnerError('The information template must have its brochure PDF attached. Contact Secure Cleaning.', 409)
  return { db, sender, assignedStaff, template, documents }
}
function informationTokens(details: ReturnType<typeof partnerInformationDetails>, companyName: string) {
  return { first_name: details.firstName, contact_name: details.firstName, name: details.firstName, last_name: '',
    business_name: details.businessName, company: details.businessName, email: details.email, phone: details.phone,
    suburb: details.suburb, postcode: details.postcode, state: PARTNER_REGIONS[details.city], city: details.city.replace(/^./, c => c.toUpperCase()),
    address: '', site_address: '', site_name: '', position_title: '', industry: '', lead_source: companyName, source_provider: companyName }
}
export async function previewPartnerInformation(actor: PartnerActor, input: Record<string, unknown>) {
  const details = partnerInformationDetails(input, actor.company)
  const { sender, template, documents } = await configuration(actor, details.city)
  const tokens = informationTokens(details, actor.company.name)
  const content = parseRichEmailContent({ body: template.body, bodyHtml: template.body_html, bodyDocument: template.body_document })
  return { subject: applyCrmTemplateTokens(template.subject, tokens), to: details.email, from: `${sender.displayName} - Secure Cleaning <${sender.email}>`, replyTo: sender.email, cc: sender.email,
    html: sanitizeRichEmailHtml(applyCrmTemplateTokens(content.html, Object.fromEntries(Object.entries(tokens).map(([k, v]) => [k, escape(v)])))) + plainTextToEmailHtml(buildCrmSignature(sender)),
    attachments: documents.map(d => ({ fileName: d.fileName, sizeBytes: d.sizeBytes })), templateName: template.name }
}
export async function submitPartnerInformation(actor: PartnerActor, input: Record<string, unknown>) {
  const idempotencyKey = informationRequestKey(input)
  const details = partnerInformationDetails(input, actor.company)
  const fingerprint = createHash('sha256').update(JSON.stringify(details)).digest('hex')
  const { db, sender, assignedStaff, template, documents } = await configuration(actor, details.city)
  // Verify the required attachment is readable before saving the enquiry.
  await loadCrmTemplateDocumentContents(documents)
  const reserved = await db.rpc('reserve_partner_information_v2', {
    p_user_id: actor.id, p_session_version: actor.session_version, p_request_id: idempotencyKey,
    p_input_hash: fingerprint, p_inputs: { ...details, emailConsent: true }, p_sender_id: sender.id, p_assigned_staff_id: assignedStaff.id,
  })
  if (reserved.error) {
    if (reserved.error.code === '54000') throw new PartnerError('The hourly enquiry limit has been reached. Please try later.', 429)
    if (['23505', '23514', '42501'].includes(reserved.error.code)) throw new PartnerError('This enquiry needs a Secure Cleaning team review: the contact may already be on file or your access has changed. No email was sent.', 409)
    throw reserved.error
  }
  const record = reserved.data as { id: string; opportunity_id: string; sender_id: string; assigned_staff_id?: string; email_status: string; reused_existing?: boolean }
  if (record.email_status !== 'queued') return { reference: record.id, emailStatus: record.email_status }
  const claim = await db.from('partner_information_requests').update({ email_status: 'sending' })
    .eq('id', record.id).eq('user_id', actor.id).eq('email_status', 'queued').select('id').maybeSingle()
  if (claim.error) throw claim.error
  if (!claim.data) return { reference: record.id, emailStatus: 'sending' }
  let emailStatus = 'review_required'
  try {
    if (record.sender_id !== sender.id || record.assigned_staff_id !== assignedStaff.id) throw new Error('Sender configuration changed')
    const sendInput = { opportunityId: record.opportunity_id, senderStaffId: sender.id, templateId: template.id,
      subject: template.subject, body: template.body, bodyHtml: template.body_html, bodyDocument: template.body_document,
      idempotencyKey: record.id,
      followUpAt: !record.reused_existing && details.followUpDate ? getDateTimeInTimeZone(details.followUpDate, '09:00', getCityTimeZone(details.city)).toISOString() : null,
      followUpNote: 'Follow up on requested brochure / information',
    }
    const requestedInformation = { expectedRecipient: details.email, tokens: informationTokens(details, actor.company.name),
      sourceExplanation: `you requested information during a call with ${actor.company.name}` }
    const preview = await previewClientCrmEmail(sender, sendInput, requestedInformation)
    const result = await sendClientCrmEmail(sender, { ...sendInput, previewFingerprint: preview.previewFingerprint }, requestedInformation)
    if (result.status === 'sent') emailStatus = 'sent'
  } catch {
    // CRM records provider outcomes. Never retry an uncertain delivery automatically.
    emailStatus = 'review_required'
  }
  const completed = await db.from('partner_information_requests').update({ email_status: emailStatus }).eq('id', record.id).eq('email_status', 'sending')
  return { reference: record.id, emailStatus: completed.error ? 'review_required' : emailStatus }
}
