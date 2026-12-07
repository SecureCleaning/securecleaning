import { NextRequest } from 'next/server'
import { getPartnerActor } from '@/lib/partnerBookingAuth'
import { previewPartnerInformation, submitPartnerInformation } from '@/lib/partnerInformation'
import { partnerJson, partnerFailure } from '@/lib/partnerBookingHttp'
import { rejectCrossOriginMutation, rejectLargePayload, rateLimitValue } from '@/lib/abuseProtection'

export const maxDuration = 60
export async function POST(request: NextRequest) {
  const blocked = rejectCrossOriginMutation(request) ?? await rejectLargePayload(request, 8000)
  if (blocked) return blocked
  try {
    const actor = await getPartnerActor(request)
    const limited = await rateLimitValue(actor.id, { key: 'partner:information', limit: 10, windowMs: 60000 })
    if (limited) return limited
    const body = await request.json()
    return partnerJson(body.action === 'preview' ? await previewPartnerInformation(actor, body) : await submitPartnerInformation(actor, body))
  } catch (error) { return partnerFailure(error) }
}
