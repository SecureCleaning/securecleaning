import 'server-only'
import { getAdminSupabase } from './supabase'
import { smsLiveEnabled } from './mobileMessage'
import { normalizeSmsMobile, smsSegments, smsTimeZone } from './smsPolicy'

export const OUTREACH_SMS_MESSAGE = "Secure Cleaning: We've emailed you about your cleaning enquiry. Please check your inbox and junk folder. We'll be in touch shortly. Reply STOP to opt out."
export const OUTREACH_SMS_KIND = 'purchased_lead_first_outreach'
export type OutreachSmsSnapshot = {
  kind: typeof OUTREACH_SMS_KIND; mobile: string | null; zone: string | null; message: string
  permissionConfirmed: boolean; actorId: string; liveEnabled: boolean
}
export function outreachSmsReason(input: {
  mobile: string | null; zone: string | null; contactBasis: string; followUp: boolean; active: boolean
  consent: boolean; optedOut: boolean; permissionConfirmed: boolean; enabled: boolean; alreadyNotified: boolean
}) {
  if (!input.enabled) return 'Automatic SMS is currently disabled.'
  if (input.followUp) return 'SMS is only included with initial outreach, not follow-up emails.'
  if (!input.active) return 'This opportunity is closed.'
  if (input.contactBasis !== 'purchased_lead') return 'The contact basis must be Purchased lead.'
  if (!input.mobile) return 'No valid Australian mobile number is saved for this contact.'
  if (!input.zone) return 'Save the service region before sending an SMS.'
  if (input.optedOut) return 'This contact has opted out of SMS or requested email-only contact.'
  if (!input.consent && !input.permissionConfirmed) return 'Confirm that the lead supplied this mobile number and permitted SMS about their cleaning enquiry.'
  if (input.alreadyNotified) return 'An initial outreach SMS has already been queued or sent for this opportunity and mobile.'
  return null
}
export async function prepareOutreachSms(input: {
  opportunityId: string; phone: string; city: string; contactBasis: string; followUp: boolean; active: boolean
  permissionConfirmed: boolean; actorId: string
}) {
  const db = getAdminSupabase(), mobile = normalizeSmsMobile(input.phone), zone = smsTimeZone(input.city)
  const [settings, preference, previous] = await Promise.all([
    db.from('sms_settings').select('auto_enabled,delay_minutes,max_parts').eq('id', true).single(),
    mobile ? db.from('sms_preferences').select('consent,opted_out').eq('mobile', mobile).maybeSingle() : Promise.resolve({ data: null, error: null }),
    mobile ? db.from('sms_jobs').select('id').eq('purpose', OUTREACH_SMS_KIND).eq('entity_ref', input.opportunityId).eq('mobile', mobile)
      .not('status', 'in', '(skipped,cancelled,failed)').limit(1) : Promise.resolve({ data: [], error: null }),
  ])
  for (const result of [settings, preference, previous]) if (result.error) throw result.error
  const snapshot: OutreachSmsSnapshot = { kind: OUTREACH_SMS_KIND, mobile, zone, message: OUTREACH_SMS_MESSAGE,
    permissionConfirmed: input.permissionConfirmed, actorId: input.actorId, liveEnabled: smsLiveEnabled() }
  const reason = outreachSmsReason({ ...input, mobile, zone, consent: preference.data?.consent === true,
    optedOut: preference.data?.opted_out === true || preference.data?.consent === false,
    enabled: snapshot.liveEnabled && settings.data?.auto_enabled === true, alreadyNotified: Boolean(previous.data?.length) })
    || (smsSegments(snapshot.message).segments > Number(settings.data?.max_parts ?? 2) ? 'The SMS exceeds the configured message length limit.' : null)
  return { snapshot, preview: { mobile, message: snapshot.message, willQueue: reason === null,
    status: reason ? `SMS will not be sent: ${reason}` : `SMS will be queued after the email is accepted, with a ${settings.data?.delay_minutes ?? 5}-minute delay and local weekday sending hours (9am-6pm).` } }
}
