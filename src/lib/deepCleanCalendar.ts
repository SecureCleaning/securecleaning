import { getAdminSupabase } from './supabase'

/** Only the occupied time is shared across brands. Request details stay in Deep Cleans. */
export async function loadDeepCleanReservations(from: Date, until: Date, assigneeId?: string) {
  const db = getAdminSupabase()
  // Anticipate travel on either side of the requested range.
  const padding = 50 * 60_000
  let query = db.from('deep_clean_inspection_times').select('request_id,assignee_id,starts_at,ends_at')
    .gt('ends_at', new Date(from.getTime() - padding).toISOString())
    .lt('starts_at', new Date(until.getTime() + padding).toISOString())
  if (assigneeId) query = query.eq('assignee_id', assigneeId)
  const rows: { id: string; assigneeId: string; start: Date; end: Date }[] = []
  // The hosted Data API may cap a single page at 1,000 rows.
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await query.order('request_id').range(offset, offset + 499)
    if (error || !data) throw new Error('Shared inspection times are unavailable.')
    for (const row of data) {
      rows.push({ id: row.request_id, assigneeId: row.assignee_id, start: new Date(row.starts_at), end: new Date(row.ends_at) })
    }
    if (data.length < 500) return rows
  }
}
