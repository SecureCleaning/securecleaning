import { after, NextRequest, NextResponse } from 'next/server'
import { rateLimit, rateLimitValue, rejectCrossOriginMutation, rejectLargePayload, validatePublicSubmission } from '@/lib/abuseProtection'
import { parseCallbackRequest } from '@/lib/callbackRequestPolicy'
import { notifyCallbackRequest, saveCallbackRequest } from '@/lib/callbackRequests'
import { crmPostcodeMatchesRegion } from '@/lib/clientCrmLocation'

export async function POST(request: NextRequest) {
  try {
    const blocked = rejectCrossOriginMutation(request)
      ?? await rejectLargePayload(request, 8 * 1024)
      ?? await rateLimit(request, { key: 'website-callback:minute', limit: 5, windowMs: 60_000 })
      ?? await rateLimit(request, { key: 'website-callback:hour', limit: 15, windowMs: 3_600_000 })
    if (blocked) return blocked

    const body = await request.json().catch(() => null)
    const input = body && typeof body === 'object' && !Array.isArray(body) ? parseCallbackRequest(body) : null
    if (!input) {
      return NextResponse.json({ success: false, error: 'Check your site location, contact details and preferred contact option.' }, { status: 400 })
    }
    const invalid = validatePublicSubmission(body, { minElapsedMs: 1000 })
    if (invalid) return invalid
    if (!crmPostcodeMatchesRegion(input.postcode, input.city)) {
      return NextResponse.json({ success: false, error: 'Choose the service area that matches your site postcode.' }, { status: 400 })
    }
    const identityLimit = await rateLimitValue(input.email, { key: 'website-callback:email:day', limit: 5, windowMs: 86_400_000 })
      ?? await rateLimitValue(input.phone, { key: 'website-callback:phone:day', limit: 5, windowMs: 86_400_000 })
    if (identityLimit) return identityLimit

    const lead = await saveCallbackRequest(input)
    if (lead.created) {
      after(async () => {
        try {
          await notifyCallbackRequest(input, lead)
        } catch {
          console.error('[website-callback] Staff email failed for saved request', lead.reference)
        }
      })
    }
    return NextResponse.json({ success: true, reference: lead.reference })
  } catch {
    console.error('[website-callback] Failed to save request.')
    return NextResponse.json({ success: false, error: 'We could not save your request. Please try again or call Secure Cleaning.' }, { status: 503 })
  }
}
