import { NextRequest, NextResponse } from 'next/server'
import { authorizeCleanerAdminRequest } from '@/lib/cleanerAdminAuth'
import { rejectCrossOriginMutation, rejectLargePayload } from '@/lib/abuseProtection'
import { getAdminSupabase } from '@/lib/supabase'

const pageSize = 25
const cleanerIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function reply(body: Record<string, unknown>, status = 200) {
  return NextResponse.json(body, { status, headers: { 'Cache-Control': 'no-store' } })
}

export async function GET(request: NextRequest) {
  const authorization = await authorizeCleanerAdminRequest(request, 'doNotDeal')
  if (!authorization.identity) return reply({ error: authorization.error }, authorization.status)

  const page = Number(request.nextUrl.searchParams.get('page') ?? '1')
  if (!Number.isSafeInteger(page) || page < 1 || page > 100_000) return reply({ error: 'Invalid page.' }, 400)

  try {
    const offset = (page - 1) * pageSize
    const { data, count, error } = await getAdminSupabase().from('cleaner_do_not_deal')
      .select('id, cleaner_id, cleaner_display_name, email_normalized, reason, created_at', { count: 'exact' })
      .order('created_at', { ascending: false }).order('id', { ascending: false })
      .range(offset, offset + pageSize - 1)
    if (error) throw error
    return reply({ entries: data ?? [], pageCount: Math.max(1, Math.ceil((count ?? 0) / pageSize)) })
  } catch {
    return reply({ error: 'Unable to load the Do not deal list. Please try again.' }, 500)
  }
}

export async function POST(request: NextRequest) {
  const authorization = await authorizeCleanerAdminRequest(request, 'doNotDeal')
  if (!authorization.identity) return reply({ error: authorization.error }, authorization.status)
  const blocked = rejectCrossOriginMutation(request) ?? await rejectLargePayload(request, 8 * 1024)
  if (blocked) return blocked

  const input = await request.json().catch(() => null)
  const cleanerId = typeof input?.cleanerId === 'string' ? input.cleanerId : ''
  const reason = typeof input?.reason === 'string' ? input.reason.trim() : ''
  if (!cleanerIdPattern.test(cleanerId)) return reply({ error: 'Choose an existing cleaner.' }, 400)
  if (!reason || reason.length > 500) return reply({ error: 'Enter a private reason of up to 500 characters.' }, 400)

  try {
    const { data, error } = await getAdminSupabase().rpc('add_cleaner_do_not_deal', {
      p_cleaner_id: cleanerId,
      p_actor_id: authorization.identity.id,
      p_reason: reason,
    })
    if (error?.code === '42501') return reply({ error: 'Forbidden' }, 403)
    if (error?.code === 'P0002') return reply({ error: 'Cleaner record not found.' }, 404)
    if (error?.code === '23514') return reply({ error: 'Enter a private reason of up to 500 characters.' }, 400)
    if (error || typeof data !== 'boolean') throw error ?? new Error('Unexpected result')
    return reply({ added: data })
  } catch {
    return reply({ error: 'Unable to add this cleaner to the Do not deal list. Please try again.' }, 500)
  }
}
