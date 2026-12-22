import quoteTermsPdf from '@/content/quote-service-terms-pdf.json' with { type: 'json' }
import { QUOTE_TERMS_PATH, quoteValidityLabel } from './quoteTerms'
import { escapeHtml } from '@/lib/htmlEscape'
import { sanitizeRichEmailHtml } from '@/lib/richEmailServer'
import type { QuoteInputs, QuoteResult, BookingInputs } from './types'
import { formatPriceRange } from './quoteEngine'
import { buildBookingInviteIcs } from './calendarInvite'
import { getSiteUrl } from './siteUrl'
import { isBathroomRoomScopeType, sanitizePublicRoomScope, summarizePublicRoomScope } from './publicRoomScope'
import type { FirmQuoteDisplayPrice } from './quoteWorkflow'
import { machineCleanDescription, type MachineClean } from './machineClean'
import { getAvailabilityAssignee, getAvailabilityConfig } from './availability'
import { createQuoteCapability, createQuoteBookingHandoffToken } from './quoteBookingAccess'
import { getQuoteEmailRouting } from './quoteEmailRecipients'
import { reportEmailFailure } from './emailFailureAlerts'
import { checkEmailRecipientPolicy } from './emailRecipientPolicy'
import { bookingSmsSnapshot, recordInspectionEmailSms } from './inspectionSms'

/**
 * Email helper module using Resend.
 * Resend is imported lazily to avoid build errors if RESEND_API_KEY is not set.
 */

function getResend() {
  if (!process.env.RESEND_API_KEY) {
    console.warn('[email] RESEND_API_KEY not set — emails will not be sent.')
    return null
  }

  try {
    const { Resend } = require('resend')
    return new Resend(process.env.RESEND_API_KEY)
  } catch (error) {
    console.error('[email] Failed to load resend package:', error)
    return null
  }
}

const FROM_EMAIL = process.env.FROM_EMAIL ?? 'quotes@securecleaning.com.au'
const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'info@securecleaning.com.au'
const SITE_URL = getSiteUrl()

function quoteTermsEmailHtml(validUntil?: string | null) {
  return `<p><strong>${escapeHtml(quoteValidityLabel(validUntil))}</strong></p><p>Please review the <a href="${SITE_URL}${QUOTE_TERMS_PATH}">Quote &amp; Service Terms</a> with your quote and Scope of Works. A PDF copy is attached when this email is sent. Ongoing service has no fixed minimum term and 30 days' notice; a fixed-term contract is available on request.</p>`
}

async function getSelectedInspectionAssigneeEmail(inputs: BookingInputs): Promise<string | null> {
  if (!inputs.preferredInspectionAssigneeId) return null

  try {
    const config = await getAvailabilityConfig()
    const assignee = getAvailabilityAssignee(config, inputs.preferredInspectionAssigneeId)
    const email = assignee?.email?.trim().toLowerCase() ?? ''
    return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) ? email : null
  } catch (error) {
    console.error('[email] Failed to resolve inspection assignee email:', error)
    return null
  }
}


function startsWithGreeting(value: string): boolean {
  return /^(?:hi|hello|dear|good\s+(?:morning|afternoon|evening))\b/i.test(value.trim())
}

// ─── Quote Email ──────────────────────────────────────────────────────────────

function toProviderPayload(payload: Record<string, unknown>) {
  // The installed Resend SDK forwards API field names unchanged.
  const { replyTo, ...providerPayload } = payload
  if (replyTo !== undefined && providerPayload.reply_to === undefined) {
    providerPayload.reply_to = replyTo
  }
  return providerPayload
}

export async function sendEmailOrThrow(payload: Record<string, unknown>, options?: { idempotencyKey: string }) {
  let outcome: 'not_sent' | 'provider_rejected' | 'uncertain' = 'not_sent'
  let code = 'email_service_not_configured'
  try {
    const resend = getResend()
    if (!resend) {
      throw new Error('Email service is not configured. Check RESEND_API_KEY.')
    }

    const decision = await checkEmailRecipientPolicy(payload)
    if (decision !== 'allowed') {
      code = `recipient_check_${decision}`
      throw new EmailProviderRejectedError('The email could not be sent.', undefined, 'not_sent')
    }

    // Resend 3.x forwards request options to fetch without an idempotencyKey adapter.
    // Clone its transport headers so authorization is preserved and no key enters email content.
    const requestHeaders = options ? new Headers(resend.headers) : undefined
    if (requestHeaders) requestHeaders.set('Idempotency-Key', options!.idempotencyKey)
    outcome = 'uncertain'
    code = 'provider_outcome_uncertain'
    const response = await resend.emails.send(toProviderPayload(payload), requestHeaders ? { headers: requestHeaders } : undefined)
    if (response?.error) {
      // Resend uses application_error for network failures and unreadable responses.
      // The provider may already have accepted the email; callers must reconcile it.
      if (response.error.name === 'application_error' || response.error.name === 'internal_server_error') {
        throw new Error('Email delivery outcome is uncertain. Check provider activity before retrying.')
      }
      outcome = 'provider_rejected'
      code = response.error.name || 'provider_rejected'
      throw new EmailProviderRejectedError(response.error.message || 'Email send failed', response.error.name)
    }
    const result = response?.data ?? response
    if (!result?.id) throw new Error('Email delivery outcome is uncertain. Check provider activity before retrying.')
    return result
  } catch (error) {
    // A block is deliberate. Do not create a second message when the registry stops a send.
    if (code !== 'recipient_check_blocked') {
      try { await reportEmailFailure({ payload, outcome, code, idempotencyKey: options?.idempotencyKey }) } catch { /* Preserve the original error. */ }
    }
    throw error
  }
}

export class EmailProviderRejectedError extends Error {
  constructor(
    message: string,
    readonly providerErrorName?: string,
    readonly outcome: 'provider_rejected' | 'not_sent' = 'provider_rejected',
  ) { super(message) }
}

export async function sendEmailWithResult(payload: Record<string, unknown>) {
  return sendEmailOrThrow(payload)
}

export async function sendQuoteEmail(
  quoteRef: string,
  inputs: QuoteInputs,
  result: QuoteResult,
  displayPrice?: FirmQuoteDisplayPrice,
  validUntil?: string | null,
): Promise<string | null> {
  const cityLabel = inputs.city === 'brisbane' ? 'Queensland' : inputs.city === 'melbourne' ? 'Melbourne' : 'Sydney'
  const businessLabel = inputs.businessName?.trim() || 'your premises'
  const priceRangeFmt = formatPriceRange(displayPrice?.low ?? result.totalLow, displayPrice?.high ?? result.totalHigh)
  const timeLabel =
    inputs.timePreference === 'after_hours'
      ? 'After hours (sometimes cheaper!)'
      : inputs.timePreference === 'weekend'
        ? 'Weekend (sometimes cheaper!)'
        : 'Business hours'
  const roomScopeSummary = summarizePublicRoomScope(
    sanitizePublicRoomScope(inputs.roomScope).filter((room) => !isBathroomRoomScopeType(room.type) && room.type !== 'kitchen')
  )
  const bathroomScopeSummary = summarizePublicRoomScope(
    sanitizePublicRoomScope(inputs.roomScope).filter((room) => isBathroomRoomScopeType(room.type))
  )
  const bookingHandoffToken = await createQuoteBookingHandoffToken(quoteRef)
  const bookingUrl = `${SITE_URL}/booking?${new URLSearchParams({ quoteRef, handoff: bookingHandoffToken }).toString()}`
  const documentAccessToken = await createQuoteCapability(quoteRef, 'document')
  const onlineQuoteUrl = `${SITE_URL}/quote/${quoteRef}?${new URLSearchParams({ access: documentAccessToken, handoff: bookingHandoffToken }).toString()}`
  const scopeUrl = `${SITE_URL}/scope/${quoteRef}?${new URLSearchParams({ access: documentAccessToken, handoff: bookingHandoffToken }).toString()}`
  const { cc: agentCc, replyTo } = await getQuoteEmailRouting(quoteRef, inputs)

  // Email to client
  const providerResult = await sendEmailOrThrow({
    from: FROM_EMAIL,
    to: inputs.email,
    ...(agentCc.length > 0 ? { cc: agentCc } : {}),
    attachments: [{ ...quoteTermsPdf }],
    replyTo,
    subject: `Your Secure Cleaning Quote — ${quoteRef}`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <div style="background: #1a2744; padding: 24px; text-align: center;">
          <h1 style="color: white; margin: 0; font-size: 24px;">Secure Cleaning</h1>
          <p style="color: #22c55e; margin: 4px 0 0;">Professional Commercial Cleaning</p>
        </div>
        <div style="padding: 32px 24px;">
          <p>Hi ${escapeHtml(inputs.contactName.trim().split(/\s+/)[0] || 'there')},</p>
          <p>Thank you for requesting a remote quote from Secure Cleaning. Here's your estimate for <strong>${escapeHtml(businessLabel)}</strong> in ${cityLabel}.</p>
          
          <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 24px; margin: 24px 0;">
            <h2 style="color: #1a2744; margin: 0 0 16px;">Quote Reference: ${quoteRef}</h2>
            <p style="font-size: 28px; color: #1a2744; font-weight: bold; margin: 0;">
              ${priceRangeFmt}
              <span style="font-size: 16px; color: #64748b; font-weight: normal;"> per visit</span>
            </p>
            ${result.carpetSteamSeparate ? '<p style="color: #64748b; font-size: 14px;">* Carpet steam cleaning quoted separately</p>' : ''}
          </div>

          <h3 style="color: #1a2744;">Service Details</h3>
          <ul style="color: #334155; line-height: 1.8;">
            <li>Premises: ${escapeHtml(inputs.premisesType)} (${escapeHtml(inputs.floorArea)} sqm, ${escapeHtml(inputs.floors)} floor${inputs.floors > 1 ? 's' : ''})</li>
            <li>Frequency: ${escapeHtml(inputs.frequency.replace(/_/g, ' '))}</li>
            <li>Time preference: ${timeLabel}</li>
            <li>City: ${cityLabel}</li>
            <li>Locality: ${escapeHtml(inputs.suburb)} ${escapeHtml(inputs.postcode)}</li>
            ${bathroomScopeSummary.length > 0 ? bathroomScopeSummary.map((item) => `<li>${escapeHtml(item)}</li>`).join('') : inputs.addOns.bathrooms > 0 ? `<li>Bathrooms / amenities: ${inputs.addOns.bathrooms}</li>` : ''}
            ${inputs.addOns.kitchens > 0 ? `<li>Kitchens / kitchenettes: ${inputs.addOns.kitchens}</li>` : ''}
            ${roomScopeSummary.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}
            ${inputs.addOns.glassCleaningRequired ? '<li>Glass cleaning requested — estimated separately during site inspection</li>' : ''}
          </ul>

          <p style="margin-top: 32px;">
            Next step: request a site inspection so we can confirm your areas, requirements, and final pricing.
          </p>
          <a href="${bookingUrl}" target="_blank" rel="noopener noreferrer"
             style="display: inline-block; background: #22c55e; color: white; padding: 14px 28px; border-radius: 6px; text-decoration: none; font-weight: bold; margin-right: 12px;">
            Book Site Inspection
          </a>
          <a href="${onlineQuoteUrl}" target="_blank" rel="noopener noreferrer"
             style="display: inline-block; background: #1a2744; color: white; padding: 14px 28px; border-radius: 6px; text-decoration: none; font-weight: bold;">
            View Quote Online
          </a>
          <a href="${scopeUrl}" target="_blank" rel="noopener noreferrer"
             style="display: inline-block; background: #0b5f74; color: white; padding: 14px 28px; border-radius: 6px; text-decoration: none; font-weight: bold; margin-top: 12px;">
            View Scope of Works
          </a>

          ${quoteTermsEmailHtml(validUntil)}
          <p style="color: #64748b; font-size: 13px;">For a requested quote, we may send an SMS to the mobile number you supplied when this email is sent. Reply STOP to opt out, or reply to this email to request email-only contact. This does not subscribe you to unrelated marketing. <a href="${SITE_URL}/terms">Terms of Service</a> | <a href="${SITE_URL}/privacy">Privacy Policy</a>.</p>
          <p style="color: #64748b; font-size: 13px; margin-top: 32px;">
            This remote quote is valid for 30 days. Prices exclude GST. Final pricing is confirmed after a site inspection.
          </p>
          ${inputs.addOns.glassCleaningRequired ? '<p style="color: #64748b; font-size: 13px; margin-top: 12px;">Glass cleaning is not included in this remote estimate. We can estimate the cost during your inspection.</p>' : ''}
        </div>
        <div style="background: #f1f5f9; padding: 16px; text-align: center; color: #64748b; font-size: 12px;">
          Secure Cleaning | Melbourne & Sydney
        </div>
      </div>
    `,
  })
  return typeof providerResult?.id === 'string' ? providerResult.id : null
}

export async function sendScopeOfWorksEmail(
  quoteRef: string,
  inputs: QuoteInputs,
  variant: 'remote_review' | 'final' = 'remote_review',
  validUntil?: string | null,
): Promise<void> {
  const documentAccessToken = await createQuoteCapability(quoteRef, 'document', variant)
  const scopeUrl = `${SITE_URL}/scope/${quoteRef}?${new URLSearchParams({
    ...(variant === 'final' ? { variant: 'final' } : {}),
    access: documentAccessToken,
  }).toString()}`
  const businessLabel = inputs.businessName?.trim() || 'your premises'
  const frequencyLabel = inputs.frequency.replace(/_/g, ' ').replace(/^./, (character) => character.toUpperCase())

  const { cc: agentCc, replyTo } = await getQuoteEmailRouting(quoteRef, inputs)

  await sendEmailOrThrow({
    from: FROM_EMAIL,
    to: inputs.email,
    ...(agentCc.length > 0 ? { cc: agentCc } : {}),
    attachments: [{ ...quoteTermsPdf }],
    replyTo,
    subject: `Your Secure Cleaning Scope of Works - ${quoteRef}`,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; color: #1f2937;">
        <div style="background: #0b5f74; padding: 24px; text-align: center;">
          <h1 style="color: white; margin: 0; font-size: 24px;">Secure Cleaning</h1>
          <p style="color: #bbf7d0; margin: 4px 0 0;">Client Scope of Works</p>
        </div>
        <div style="padding: 32px 24px;">
          <p>Hi ${escapeHtml(inputs.contactName.trim().split(/\s+/)[0] || 'there')},</p>
          <p>Your client scope of works for <strong>${escapeHtml(businessLabel)}</strong> is ready to view online.</p>
          ${quoteTermsEmailHtml(validUntil)}
          <p><strong>Service frequency:</strong> ${escapeHtml(frequencyLabel)}</p>
          <p>The report lists the planned areas, regular tasks, and options selected for your ${variant === 'final' ? 'final quote' : 'remote quotation'}. Any agreed changes can be reflected in the same online report.</p>
          <p style="margin: 28px 0; text-align: center;">
            <a href="${scopeUrl}" target="_blank" rel="noopener noreferrer" style="display: inline-block; background: #22c55e; color: white; padding: 14px 28px; border-radius: 6px; text-decoration: none; font-weight: bold;">View Scope of Works</a>
          </p>
          <p style="color: #64748b; font-size: 13px;">Reference: ${quoteRef}<br>This link is provided by Secure Cleaning and should be used as the current version of the report.</p>
        </div>
        <div style="background: #f1f5f9; padding: 16px; text-align: center; color: #64748b; font-size: 12px;">
          <a href="${SITE_URL}" style="color: #0b5f74;">securecleaning.com.au</a>
        </div>
      </div>
    `,
  })
}

export async function buildUpdatedQuoteEmail(
  quoteRef: string,
  inputs: QuoteInputs,
  displayPrice: FirmQuoteDisplayPrice,
  options?: {
    isUpdate?: boolean
    archiveBeforeSend?: (payload: { from: string; to: string; subject: string; html: string; cc?: string[]; replyTo: string }) => Promise<void>
    // Server-resolved before claiming a final send, so lookup failures remain retryable.
    agentCc?: string[]
    agentReplyTo?: string
    validUntil?: string | null
    to?: string
    subject?: string
    message?: string
    messageHtml?: string
    includeConsumablesCatalogue?: boolean
    machineClean?: MachineClean
  },
  documentAccessToken = '',
) {
  const isUpdate = options?.isUpdate === true
  const businessLabel = inputs.businessName?.trim() || 'your premises'
  const cityLabel = inputs.city === 'brisbane' ? 'Queensland' : inputs.city === 'melbourne' ? 'Melbourne' : 'Sydney'
  const finalQuoteUrl = `${SITE_URL}/quote/${quoteRef}?${new URLSearchParams({ variant: 'final', ...(documentAccessToken ? { access: documentAccessToken } : {}) }).toString()}`
  const scopeUrl = `${SITE_URL}/scope/${quoteRef}?${new URLSearchParams({ variant: 'final', ...(documentAccessToken ? { access: documentAccessToken } : {}) }).toString()}`
  const consumablesUrl = `${SITE_URL}/consumables`
  const priceLabel = formatPriceRange(displayPrice.low, displayPrice.high)
  const roomSummary = summarizePublicRoomScope(sanitizePublicRoomScope(inputs.roomScope))
  const recipient = options?.to?.trim() || inputs.email.trim()
  const industryToken = /<<industry>>|&lt;&lt;industry&gt;&gt;/gi
  const hasIndustry = [options?.subject, options?.message, options?.messageHtml].some(value => /<<industry>>|&lt;&lt;industry&gt;&gt;/i.test(value || ''))
  const industry = hasIndustry ? await (await import('./premisesCatalogServer')).resolveQuoteIndustry(quoteRef) : ''
  const subject = options?.subject?.trim().replace(industryToken, () => industry) || `Your ${isUpdate ? 'updated ' : ''}Secure Cleaning quote — ${quoteRef}`
  const message = options?.message?.trim().replace(industryToken, () => industry) || `Following our review of your requirements, your ${isUpdate ? 'updated ' : ''}quote is ready to view online.`
  const automaticGreetingHtml = startsWithGreeting(message)
    ? ''
    : `<p>Hi ${escapeHtml(inputs.contactName.trim().split(/\s+/)[0] || 'there')},</p>`
  const messageHtml = options?.messageHtml ? sanitizeRichEmailHtml(options.messageHtml.replace(industryToken, () => escapeHtml(industry))) : message
    .split(/\n\s*\n/)
    .map((paragraph) => `<p>${escapeHtml(paragraph).replace(/\n/g, '<br>')}</p>`)
    .join('')

  const routing = options?.agentCc && options.agentReplyTo
    ? { cc: options.agentCc, replyTo: options.agentReplyTo }
    : await getQuoteEmailRouting(quoteRef, inputs, recipient)
  const { cc: agentCc, replyTo } = routing

  return {
    from: FROM_EMAIL,
    to: recipient,
    ...(agentCc.length > 0 ? { cc: agentCc } : {}),
    attachments: [{ ...quoteTermsPdf }],
    replyTo,
    subject,
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 620px; margin: 0 auto; color: #334155;">
        <div style="background: #1a2744; padding: 24px; text-align: center;">
          <h1 style="color: white; margin: 0; font-size: 24px;">Secure Cleaning</h1>
          <p style="color: #22c55e; margin: 4px 0 0;">${isUpdate ? 'Updated Quote' : 'Your Quote'}</p>
        </div>
        <div style="padding: 32px 24px;">
          ${automaticGreetingHtml}
          ${messageHtml}
          <p>Your ${isUpdate ? 'updated ' : ''}quote for <strong>${escapeHtml(businessLabel)}</strong> is ready to view online.</p>

          <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; padding: 22px; margin: 24px 0;">
            <div style="color: #166534; font-size: 12px; font-weight: bold; text-transform: uppercase; letter-spacing: .08em;">${isUpdate ? 'Updated price' : 'Price'} per visit</div>
            <div style="color: #14532d; font-size: 28px; font-weight: bold; margin-top: 6px;">${priceLabel}</div>
            <div style="color: #166534; font-size: 13px; margin-top: 6px;">Prices exclude GST · Quote reference: ${quoteRef}</div>
          </div>

          ${options?.machineClean ? `<div style="border-left: 4px solid #0b5f74; padding: 12px 16px; margin-bottom: 24px; background: #eff7f8;">
            <h3 style="color: #083d4c; margin: 0 0 6px;">Free machine clean · $0.00</h3>
            <p style="margin: 0; line-height: 1.6;">${escapeHtml(machineCleanDescription(options.machineClean))}</p>
          </div>` : ''}<h3 style="color: #1a2744;">Service details</h3>
          <ul style="line-height: 1.8;">
            <li>Premises: ${escapeHtml(inputs.premisesType)}</li>
            <li>Location: ${escapeHtml(inputs.suburb)} ${escapeHtml(inputs.postcode)}, ${cityLabel}</li>
            <li>Frequency: ${escapeHtml(inputs.frequency.replace(/_/g, ' '))}</li>
            ${roomSummary.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}
          </ul>

          <p style="margin-top: 28px;">Please use the links below to review the ${isUpdate ? 'updated ' : ''}quote and the scope of works.</p>
          <p style="margin: 28px 0;">
            <a href="${finalQuoteUrl}" target="_blank" rel="noopener noreferrer" style="display: inline-block; background: #22c55e; color: white; padding: 14px 22px; border-radius: 6px; text-decoration: none; font-weight: bold; margin-right: 8px;">View ${isUpdate ? 'Updated ' : ''}Quote</a>
            <a href="${scopeUrl}" target="_blank" rel="noopener noreferrer" style="display: inline-block; background: #0b5f74; color: white; padding: 14px 22px; border-radius: 6px; text-decoration: none; font-weight: bold; margin-top: 8px;">View Scope of Works</a>
            ${options?.includeConsumablesCatalogue ? `<a href="${consumablesUrl}" target="_blank" rel="noopener noreferrer" style="display: inline-block; background: #d39f2a; color: #172033; padding: 14px 22px; border-radius: 6px; text-decoration: none; font-weight: bold; margin-top: 8px; margin-left: 8px;">View Consumables Pricing</a>` : ''}
          </p>

          ${quoteTermsEmailHtml(options?.validUntil)}
          <p style="color: #64748b; font-size: 13px;">For a requested quote, we may send an SMS to the mobile number you supplied when this email is sent. Reply STOP to opt out, or reply to this email to request email-only contact. This does not subscribe you to unrelated marketing. <a href="${SITE_URL}/terms">Terms of Service</a> | <a href="${SITE_URL}/privacy">Privacy Policy</a>.</p>
          <p style="color: #64748b; font-size: 13px; margin-top: 28px;">This quote is provided for ${escapeHtml(businessLabel)}. If you have any questions or would like to discuss the next step, please reply to this email.</p>
        </div>
        <div style="background: #f1f5f9; padding: 16px; text-align: center; color: #64748b; font-size: 12px;">Secure Cleaning | Melbourne & Sydney</div>
      </div>
    `,
  }
}

export async function sendUpdatedQuoteEmail(
  quoteRef: string,
  inputs: QuoteInputs,
  displayPrice: FirmQuoteDisplayPrice,
  options?: Parameters<typeof buildUpdatedQuoteEmail>[3],
) {
  const token = await createQuoteCapability(quoteRef, 'document', 'final')
  const payload = await buildUpdatedQuoteEmail(quoteRef, inputs, displayPrice, options, token)
  await options?.archiveBeforeSend?.(payload)
  return sendEmailOrThrow(payload)
}

// ─── Booking Email ────────────────────────────────────────────────────────────

export async function sendBookingConfirmationEmail(
  bookingRef: string,
  inputs: BookingInputs
): Promise<void> {
  const cityLabel = inputs.city === 'brisbane' ? 'Queensland' : inputs.city === 'melbourne' ? 'Melbourne' : 'Sydney'
  const businessLabel = inputs.businessName?.trim() || 'Your premises'
  const adminBusinessLabel = inputs.businessName?.trim() || `${inputs.contactName?.trim() || 'Customer'} enquiry`
  const bookingInvite = buildBookingInviteIcs(bookingRef, inputs)
  const staffConfirmed = inputs.inspectionBookingSource === 'crm_manual' || inputs.inspectionBookingSource === 'partner'

  const selectedInspectionWindow = inputs.preferredInspectionSlotLabel
    ? `${inputs.preferredInspectionSlotLabel}`
    : null
  const selectedAssigneeEmail = await getSelectedInspectionAssigneeEmail(inputs)
  const internalRecipients = Array.from(
    new Set([ADMIN_EMAIL, selectedAssigneeEmail].filter((email): email is string => Boolean(email)))
  )

  const clientResult = await sendEmailOrThrow({
    from: FROM_EMAIL,
    to: inputs.email,
    replyTo: selectedAssigneeEmail || ADMIN_EMAIL.trim(),
    subject: `${staffConfirmed ? 'Site Inspection Confirmed' : 'Site Inspection Request Received'} — ${bookingRef}`,
    attachments: [
      {
        filename: `${bookingRef}.ics`,
        content: Buffer.from(bookingInvite, 'utf8').toString('base64'),
        content_type: 'text/calendar',
      },
    ],
    html: `
      <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
        <div style="background: #1a2744; padding: 24px; text-align: center;">
          <h1 style="color: white; margin: 0;">Secure Cleaning</h1>
          <p style="color: #22c55e; margin: 4px 0 0;">${staffConfirmed ? 'Site Inspection Confirmed' : 'Site Inspection Request Received'} ✓</p>
        </div>
        <div style="padding: 32px 24px;">
          <p>Hi ${escapeHtml(inputs.contactName)},</p>
          <p>${staffConfirmed ? 'Your site inspection is confirmed. A member of the Secure Cleaning team will attend your premises at the date and time below.' : "Your site inspection request has been received. We'll be in touch shortly to confirm the inspection details, scope, and next steps."}</p>
          
          <div style="background: #f0fdf4; border: 1px solid #86efac; border-radius: 8px; padding: 24px; margin: 24px 0;">
            <h2 style="color: #1a2744; margin: 0 0 8px;">${staffConfirmed ? 'Appointment details' : 'Inspection Request Reference: ' + escapeHtml(bookingRef)}</h2>
            <p style="color: #334155; margin: 0;">
              ${staffConfirmed ? `Appointment reference: ${escapeHtml(bookingRef)}<br>` : ''}
              ${escapeHtml(businessLabel)}<br>
              ${escapeHtml(inputs.address)}, ${escapeHtml(inputs.suburb)} ${escapeHtml(inputs.postcode)}, ${cityLabel}<br>
              Cleaning frequency: ${escapeHtml(inputs.frequency.replace(/_/g, ' '))}<br>
              ${staffConfirmed ? 'Confirmed inspection date' : 'Preferred inspection date'}: ${escapeHtml(inputs.preferredStartDate)}<br>
              Cleaning time preference: ${escapeHtml(inputs.timePreference.replace(/_/g, ' '))}${selectedInspectionWindow ? `<br>${staffConfirmed ? 'Confirmed inspection time' : 'Provisional inspection time'}: ${escapeHtml(selectedInspectionWindow)}` : ''}
            </p>
          </div>

          <p style="background: #eff6ff; border: 1px solid #bfdbfe; color: #1e3a8a; border-radius: 8px; padding: 14px 16px; margin: 24px 0;">
            ${staffConfirmed
              ? 'Please add the attached invitation to your calendar and ensure someone is available to provide access to the areas to be cleaned.'
              : 'We have selected the earliest available inspection time within the published inspection window. Travel time between inspection appointments is reserved. We will confirm the exact inspection time as soon as possible. The attached calendar invite is provisional until we confirm it.'}
          </p>

          <h3 style="color: #1a2744;">What happens next?</h3>
          <ol style="color: #334155; line-height: 2;">
            ${staffConfirmed ? `
            <li>At the appointment, we will walk through your premises with you and discuss your cleaning requirements.</li>
            <li>After the visit, we will prepare your quote and scope of works and email them to you for review.</li>
            <li>You can review the quote and let us know if you would like to proceed or discuss any changes.</li>
            ` : `
            <li>Our team reviews your inspection request</li>
            <li>A site inspection is arranged</li>
            <li>We confirm the final scope, requirements, and pricing after inspection</li>
            <li>If you would like to proceed, we schedule commencement around your preferred date</li>
            `}
          </ol>

          <p>${staffConfirmed ? 'Please reply to this email if you need to change the appointment or share access instructions.' : 'Questions? Reply to this email or call us.'}</p>
        </div>
        <div style="background: #f1f5f9; padding: 16px; text-align: center; color: #64748b; font-size: 12px;">
          Secure Cleaning | Melbourne & Sydney
        </div>
      </div>
    `,
  })

  if (staffConfirmed) await recordInspectionEmailSms({ entityType: 'booking', entityRef: bookingRef,
    kind: 'confirmation', phone: inputs.phone, email: inputs.email,
    snapshot: bookingSmsSnapshot(inputs), providerMessageId: (clientResult as { id?: string } | null)?.id })

  // Internal notes belong only in the staff notification, never the customer ICS.
  await sendEmailOrThrow({
    from: FROM_EMAIL,
    to: internalRecipients,
    subject: `[${staffConfirmed ? 'Site Inspection Booked' : 'New Site Inspection Request'}] ${bookingRef} — ${adminBusinessLabel} (${cityLabel})`,
    html: `
      <p><strong>New site inspection request submitted:</strong> ${bookingRef}</p>
      <p>Business: ${escapeHtml(adminBusinessLabel)}<br>
      Contact: ${escapeHtml(inputs.contactName)}<br>
      Email: ${escapeHtml(inputs.email)}<br>
      Phone: ${escapeHtml(inputs.phone)}<br>
      Address: ${escapeHtml(inputs.address)}, ${escapeHtml(inputs.suburb)} ${escapeHtml(inputs.postcode)}, ${cityLabel}<br>
      Cleaning frequency: ${escapeHtml(inputs.frequency)}<br>
      Preferred inspection date: ${escapeHtml(inputs.preferredStartDate)}<br>
      Cleaning time preference: ${escapeHtml(inputs.timePreference)}${selectedInspectionWindow ? `<br>Inspection appointment window: ${escapeHtml(selectedInspectionWindow)}` : ''}${inputs.preferredInspectionAssigneeName ? `<br>Assigned quoter: ${escapeHtml(inputs.preferredInspectionAssigneeName)}` : ''}</p>
      ${inputs.notes?.trim() ? `<p><strong>Internal appointment notes:</strong><br>${escapeHtml(inputs.notes.trim()).replace(/\r?\n/g, '<br>')}</p>` : ''}
    `,
  })
}
