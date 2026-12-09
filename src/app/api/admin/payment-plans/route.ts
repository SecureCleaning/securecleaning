import { NextRequest, NextResponse } from 'next/server'
import { getContractProductActor } from '@/lib/contractProductAuth'
import { getPaymentPlans, paymentPlanStatement } from '@/lib/paymentPlans'
import { ContractProductError } from '@/lib/contractProducts'
import { rejectCrossOriginMutation, rejectLargePayload, rateLimit } from '@/lib/abuseProtection'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }
function failure(error: unknown) {
  if (error instanceof ContractProductError) return NextResponse.json({ error: error.message }, { status: error.status, headers })
  return NextResponse.json({ error: 'Unable to load or send the payment plan statement. Please try again or check delivery history.' }, { status: 500, headers })
}
export async function GET(request: NextRequest) {
  try {
    const actor = await getContractProductActor(request)
    if (!actor) return NextResponse.json({ error: 'Payment plan access required.' }, { status: 403, headers })
    return NextResponse.json(await getPaymentPlans(actor), { headers })
  } catch (error) { return failure(error) }
}
export async function POST(request: NextRequest) {
  const blocked = rejectCrossOriginMutation(request) ?? await rejectLargePayload(request, 16 * 1024)
  if (blocked) return blocked
  try {
    const actor = await getContractProductActor(request)
    if (!actor) return NextResponse.json({ error: 'Payment plan access required.' }, { status: 403, headers })
    let body
    try { body = await request.json() } catch { throw new ContractProductError('Invalid statement request.') }
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ContractProductError('Invalid statement request.')
    const limited = await rateLimit(request, { key: `payment-plan-statement:${actor.id}:${body.action}`, limit: body.action === 'send' ? 20 : 120, windowMs: 60 * 60 * 1000 })
    if (limited) return limited
    return NextResponse.json(await paymentPlanStatement(actor, body), { headers })
  } catch (error) { return failure(error) }
}
