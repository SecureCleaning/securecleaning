import 'server-only'
import { getAdminSupabase } from './supabase'

type RecipientDecision = 'allowed' | 'blocked' | 'invalid' | 'unavailable'
const MAILBOX_PATTERN = /^[a-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/

function normalizeRecipient(value: unknown): string | null {
  if (typeof value !== 'string' || /[\r\n]/.test(value)) return null
  const input = value.trim()
  // Each provider value is one mailbox. Accept display names without accepting an address list.
  const namedMailbox = /^(?:"(?:[^"\\]|\\.)*"|[^"\\@<>,;:]*)\s*<([^<>]+)>$/.exec(input)
  const address = (namedMailbox?.[1] ?? input).trim().toLowerCase()
  return address.length <= 320 && MAILBOX_PATTERN.test(address) ? address : null
}

export async function checkEmailRecipientPolicy(payload: Record<string, unknown>): Promise<RecipientDecision> {
  const addresses = new Set<string>()
  for (const field of ['to', 'cc', 'bcc']) {
    const values = payload[field]
    for (const value of Array.isArray(values) ? values : values == null ? [] : [values]) {
      const address = normalizeRecipient(value)
      if (!address) return 'invalid'
      addresses.add(address)
    }
  }
  if (addresses.size === 0) return 'invalid'

  try {
    const result = await getAdminSupabase().from('cleaner_do_not_deal')
      .select('id').in('email_normalized', [...addresses]).limit(1)
    if (result.error || !Array.isArray(result.data)) return 'unavailable'
    return result.data.length > 0 ? 'blocked' : 'allowed'
  } catch {
    return 'unavailable'
  }
}
