import { getAdminSupabase } from '@/lib/supabase'

/** Only recorded sends count. Draft versions, appointments and acceptance are not delivery evidence. */
export async function hasPreviousQuoteEmail(quoteRef: string): Promise<boolean> {
  const db = getAdminSupabase()
  const results = await Promise.all([
    db.from('quote_send_attempts').select('id').eq('quote_ref', quoteRef).in('status', ['provider_accepted', 'finalized']).limit(1),
    db.from('quote_final_document_versions').select('document_version').eq('quote_ref', quoteRef).not('sent_at', 'is', null).limit(1),
    db.from('quotes').select('id').eq('quote_ref', quoteRef).not('final_quote_sent_at', 'is', null).limit(1),
    db.from('sms_remote_quote_emails').select('quote_ref').eq('quote_ref', quoteRef).limit(1),
    db.from('admin_audit_log').select('id').eq('entity_type', 'quote').eq('entity_ref', quoteRef).eq('action', 'remote_quote_email_sent').limit(1),
  ])
  for (const result of results) if (result.error) throw result.error
  return results.some(result => Boolean(result.data?.length))
}
