import { writeAuditLog } from '@/lib/auditLog'
import { allNumbersFinite, validPublicQuoteInput } from '@/lib/securityInput'
import { createQuoteCapability, createQuoteBookingHandoffToken } from '@/lib/quoteBookingAccess'
import { recordQuoteSmsRequest, recordRemoteQuoteEmail } from '@/lib/quoteSmsRequest'
import { QUOTE_SMS_NOTICE_VERSION } from '@/lib/quoteSmsNotice'
import { smsAlert } from '@/lib/smsAlerts'
import { escapeHtml } from '@/lib/htmlEscape'
import { NextRequest, NextResponse } from 'next/server'
import { calculateQuote, formatPriceRange, generateQuoteRef } from '@/lib/quoteEngine'
import { getAdminSupabase } from '@/lib/supabase'
import { sendQuoteEmail } from '@/lib/email'
import { QuoteAgentEmailError } from '@/lib/quoteEmailRecipients'
import { getQuotePricingConfig } from '@/lib/pricing'
import { getQuoteRoomTypeConfig } from '@/lib/roomTypeConfig'
import {
  applyFirmQuoteDisplayPrice,
  buildFirmQuotePreview,
  createDefaultFirmQuoteDraft,
  getFirmQuoteDisplayPrice,
} from '@/lib/quoteWorkflow'
import { deriveQuoteAddOnCountsFromRoomScope, isBathroomRoomScopeType, mergeRoomScopeIntoAddOns, sanitizePublicRoomScope, summarizePublicRoomScope } from '@/lib/publicRoomScope'
import type { QuoteInputs } from '@/lib/types'
import { createAdminNotification } from '@/lib/adminNotifications'
import {
  limitString,
  rateLimit,
  rateLimitValue,
  rejectCrossOriginMutation,
  rejectLargePayload,
  validatePublicSubmission,
} from '@/lib/abuseProtection'
import { ClientCrmError, resolvePublicSubmissionClient, syncOnlineQuoteCrmOpportunity } from '@/lib/clientCrmData'

export async function POST(request: NextRequest) {
  try {
    const blocked =
      rejectCrossOriginMutation(request) ??
      await rejectLargePayload(request, 64 * 1024) ??
      await rateLimit(request, { key: 'quote:minute', limit: 3, windowMs: 60 * 1000 }) ??
      await rateLimit(request, { key: 'quote:hour', limit: 8, windowMs: 60 * 60 * 1000 }) ??
      await rateLimit(request, { key: 'quote:day', limit: 20, windowMs: 24 * 60 * 60 * 1000 })

    if (blocked) return blocked

    const body = await request.json().catch(() => null)
    if (!validPublicQuoteInput(body)) return NextResponse.json({ success: false, error: 'Invalid quote fields or quantities.' }, { status: 400 })
    const bodyRecord = body as Record<string, unknown>
    const invalidSubmission = validatePublicSubmission(bodyRecord, {
      requireAcceptableUse: true,
      minElapsedMs: 3000,
    })
    if (invalidSubmission) return invalidSubmission

    if (
      limitString(bodyRecord.businessName, 120) ||
      limitString(bodyRecord.contactName, 120) ||
      limitString(bodyRecord.email, 254) ||
      limitString(bodyRecord.phone, 40) ||
      limitString(bodyRecord.suburb, 80) ||
      limitString(bodyRecord.postcode, 12) ||
      limitString(bodyRecord.notes, 1500)
    ) {
      return NextResponse.json({ success: false, error: 'One or more fields are too long.' }, { status: 400 })
    }

    if (bodyRecord.smsQuoteEmailOnly !== undefined && typeof bodyRecord.smsQuoteEmailOnly !== 'boolean') {
      return NextResponse.json({ success: false, error: 'Choose a valid quote contact preference.' }, { status: 400 })
    }

    const untrustedInputs = body as QuoteInputs
    const { latitude: _browserLatitude, longitude: _browserLongitude, ...rawInputs } = untrustedInputs
    const identityLimit =
      await rateLimitValue(rawInputs.email, { key: 'quote:email:day', limit: 3, windowMs: 24 * 60 * 60 * 1000 }) ??
      await rateLimitValue(rawInputs.phone, { key: 'quote:phone:day', limit: 3, windowMs: 24 * 60 * 60 * 1000 }) ??
      await rateLimitValue(rawInputs.businessName, { key: 'quote:business:day', limit: 5, windowMs: 24 * 60 * 60 * 1000 })
    if (identityLimit) return identityLimit

    const roomScope = sanitizePublicRoomScope(rawInputs.roomScope ?? [])
    if (roomScope.length > 40) {
      return NextResponse.json({ success: false, error: 'Too many room entries.' }, { status: 400 })
    }

    const derivedCounts = deriveQuoteAddOnCountsFromRoomScope(roomScope)
    const inputs: QuoteInputs = {
      ...rawInputs,
      roomScope,
      meetingRooms: derivedCounts.meetingRooms,
      addOns: mergeRoomScopeIntoAddOns(roomScope, rawInputs.addOns),
    }
    const businessLabel = inputs.businessName?.trim() || `${inputs.contactName?.trim() || 'Customer'} enquiry`

    if (inputs.frequency === 'once_off' || inputs.isSpringClean) {
      return NextResponse.json(
        { success: false, error: 'Secure Cleaning provides recurring cleaning services only.' },
        { status: 400 }
      )
    }

    if (
      !inputs.email ||
      !inputs.city ||
      !inputs.suburb?.trim() ||
      !inputs.postcode?.trim() ||
      !inputs.premisesType ||
      !inputs.floorArea
    ) {
      return NextResponse.json(
        { success: false, error: 'Missing required fields.' },
        { status: 400 }
      )
    }

    if (!['melbourne', 'sydney', 'brisbane'].includes(inputs.city)) {
      return NextResponse.json(
        { success: false, error: 'City must be melbourne or sydney.' },
        { status: 400 }
      )
    }

    if (inputs.floorArea <= 0) {
      return NextResponse.json(
        { success: false, error: 'Floor area must be greater than 0 sqm.' },
        { status: 400 }
      )
    }

    if (!/^\d{4}$/.test(inputs.postcode)) {
      return NextResponse.json(
        { success: false, error: 'Postcode must be a valid 4-digit Australian postcode.' },
        { status: 400 }
      )
    }

    const pricingConfig = await getQuotePricingConfig()
    const result = calculateQuote(inputs, pricingConfig)
    const roomTypeConfig = await getQuoteRoomTypeConfig()
    const initialFirmQuoteDraft = createDefaultFirmQuoteDraft(inputs, roomTypeConfig)
    const initialPricingPreview = buildFirmQuotePreview(initialFirmQuoteDraft, pricingConfig, roomTypeConfig)
    const displayPrice = getFirmQuoteDisplayPrice(initialFirmQuoteDraft, initialPricingPreview)
    const customerResult = applyFirmQuoteDisplayPrice(result, displayPrice)
    if (![result, initialPricingPreview, customerResult].every(allNumbersFinite)) {
      return NextResponse.json({ success: false, error: 'Quote exceeds supported pricing limits. Please contact Secure Cleaning.' }, { status: 400 })
    }
    const quoteRef = generateQuoteRef()

    const db = getAdminSupabase()

    let clientId: string | null = null
    try {
      clientId = (await resolvePublicSubmissionClient({
        businessName: businessLabel,
        contactName: inputs.contactName,
        email: inputs.email,
        phone: inputs.phone,
        city: inputs.city,
      })).id
    } catch (clientError) {
      console.error('[quote] Client resolution failed:', clientError)
      if (clientError instanceof ClientCrmError) {
        return NextResponse.json({ success: false, error: clientError.message }, { status: clientError.status })
      }
    }

    const validUntil = new Date()
    validUntil.setDate(validUntil.getDate() + 30)

    const { data: quoteData, error: quoteError } = await db.from('quotes').insert({
      quote_ref: quoteRef,
      client_id: clientId ?? null,
      inputs: inputs,
      result: result,
      status: 'pending',
      valid_until: validUntil.toISOString(),
    }).select('id').single()

    if (quoteError) {
      console.error('[quote] Supabase insert error:', quoteError)
    } else if (quoteData?.id) {
      try {
        await syncOnlineQuoteCrmOpportunity({
          quoteId: quoteData.id,
          clientId: clientId ?? null,
          businessName: businessLabel,
          contactName: inputs.contactName,
          email: inputs.email,
          phone: inputs.phone,
          address: inputs.address,
          suburb: inputs.suburb,
          postcode: inputs.postcode,
          city: inputs.city,
        })
      } catch (crmError) {
        console.error('[quote] Non-critical CRM opportunity sync failed:', crmError)
      }
    }

    // Old clients can still request an email, but cannot silently acquire SMS permission.
    if (quoteData?.id && bodyRecord.smsQuoteNoticeVersion === QUOTE_SMS_NOTICE_VERSION) {
      try {
        await recordQuoteSmsRequest({ quoteRef, phone: inputs.phone, source: 'online_request', actorId: 'online_customer', allowed: bodyRecord.smsQuoteEmailOnly !== true })
      } catch {
        console.error('[quote] SMS request record failed; email will continue without new SMS permission.')
        await smsAlert('quote_sms_permission_record_failed').catch(() => undefined)
      }
    }

    let emailSent = false
    let emailError: string | null = null

    try {
      const providerMessageId = await sendQuoteEmail(quoteRef, inputs, result, displayPrice, validUntil.toISOString())
      emailSent = true
      await writeAuditLog('quote', quoteRef, 'remote_quote_email_sent', { providerMessageId })
      if (quoteData?.id) {
        try {
          await recordRemoteQuoteEmail({ quoteRef, phone: inputs.phone, email: inputs.email, providerMessageId })
        } catch {
          // Never turn an accepted email into a retry because its SMS could not be queued.
          console.error('[quote] Email accepted but SMS queue recording failed.')
          await smsAlert('remote_quote_sms_queue_failed').catch(() => undefined)
        }
      }
    } catch (err) {
      console.error('[quote] Email send failed:', err)
      emailError = err instanceof QuoteAgentEmailError
        ? 'Your quote is ready online, but we could not email it. Please contact Secure Cleaning for assistance.'
        : err instanceof Error ? err.message : 'Unable to send quote email.'
    }

    const cityLabel = inputs.city === 'brisbane' ? 'Queensland' : inputs.city === 'melbourne' ? 'Melbourne' : 'Sydney'
    const selectedRooms = sanitizePublicRoomScope(inputs.roomScope)
    const bathroomSummary = summarizePublicRoomScope(selectedRooms.filter((room) => isBathroomRoomScopeType(room.type)))
    const roomScopeSummary = summarizePublicRoomScope(selectedRooms.filter((room) => !isBathroomRoomScopeType(room.type) && room.type !== 'kitchen'))
    const adminSubject = `[New Quote] ${quoteRef} — ${businessLabel} (${cityLabel})`
    const adminMessage = `${businessLabel} in ${inputs.suburb} ${inputs.postcode} (${inputs.city}) requested a quote. ${formatPriceRange(displayPrice.low, displayPrice.high)} per visit.`
    const adminHtml = `
      <div style="font-family: Arial, sans-serif; line-height: 1.5;">
        <p><strong>New quote generated:</strong> ${quoteRef}</p>
        <p>Business: ${escapeHtml(businessLabel)}<br>
        Contact: ${escapeHtml(inputs.contactName)}<br>
        Email: ${escapeHtml(inputs.email)}<br>
        Phone: ${escapeHtml(inputs.phone)}<br>
        City: ${cityLabel}<br>
        Locality: ${escapeHtml(inputs.suburb)} ${escapeHtml(inputs.postcode)}<br>
        Premises: ${escapeHtml(inputs.premisesType)} — ${escapeHtml(inputs.floorArea)} sqm<br>
        Frequency: ${escapeHtml(inputs.frequency)}<br>
        ${inputs.addOns.bathrooms > 0 ? `Bathrooms / amenities: ${inputs.addOns.bathrooms}<br>` : ''}
        ${bathroomSummary.length > 0 ? `Bathroom areas: ${escapeHtml(bathroomSummary.join(', '))}<br>` : ''}
        ${inputs.addOns.kitchens > 0 ? `Kitchens / kitchenettes: ${inputs.addOns.kitchens}<br>` : ''}
        ${roomScopeSummary.length > 0 ? `Other scoped areas: ${escapeHtml(roomScopeSummary.join(', '))}<br>` : ''}
        Estimate: ${formatPriceRange(displayPrice.low, displayPrice.high)} per visit</p>
      </div>
    `

    await createAdminNotification('new_quote', adminSubject, adminMessage, adminHtml)

    return NextResponse.json({
      success: true,
      quoteRef,
      result: customerResult,
      validUntil: validUntil.toISOString(),
      bookingHandoffToken: await createQuoteBookingHandoffToken(quoteRef),
      documentAccessToken: await createQuoteCapability(quoteRef, 'document'),
      emailSent,
      emailError,
    })
  } catch (error) {
    console.error('[api/quote] Unhandled error:', error)
    return NextResponse.json(
      { success: false, error: 'An unexpected error occurred. Please try again.' },
      { status: 500 }
    )
  }
}
