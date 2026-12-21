import 'server-only'
import { createHash } from 'node:crypto'
import { callbackContactOptions, callbackWindowOptions, type CallbackRequestInput } from '@/lib/callbackRequestPolicy'
import { sendEmailOrThrow } from '@/lib/email'
import { publicPremisesOptions, publicServiceOptions } from '@/lib/publicServiceOptions'
import { getSiteUrl } from '@/lib/siteUrl'
import { getAdminSupabase } from '@/lib/supabase'

function leadId(input: CallbackRequestInput) {
  // The same normalized submission produces the same primary key on retry.
  const bytes = createHash('sha256').update(JSON.stringify(['website_callback', input])).digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x80
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

export async function saveCallbackRequest(input: CallbackRequestInput) {
  const id = leadId(input)
  const reference = `CB-${id.replaceAll('-', '').slice(0, 12).toUpperCase()}`
  const page = input.originPage === 'quote' ? 'Quote' : 'Contact'
  const premises = publicPremisesOptions.find(option => option.value === input.premisesType)?.label
  const region = publicServiceOptions.find(option => option.value === input.city)?.label
  const preferredContact = callbackContactOptions.find(option => option.value === input.preferredContact)?.label
  const window = callbackWindowOptions.find(option => option.value === input.callbackWindow)?.label
  const details = [
    `Request reference: ${reference}`,
    `Website entry point: ${page}`,
    `Site type: ${premises}`,
    `Preferred contact: ${preferredContact}`,
    ...(window ? [`Preferred callback window: ${window} (weekdays, site local time)`] : []),
  ]
  const { data, error } = await getAdminSupabase().from('leads').upsert({
    id,
    contact_name: input.contactName,
    email: input.email,
    phone: input.phone,
    city: input.city,
    state: input.city === 'melbourne' ? 'VIC' : 'NSW',
    suburb: input.suburb,
    postcode: input.postcode,
    source: 'website_callback',
    source_provider: 'Secure Cleaning website',
    source_reference: id,
    source_explanation: `Requested contact through the ${page} page of the Secure Cleaning website.`,
    source_obtained_at: new Date().toISOString(),
    contact_basis: 'enquiry',
    follow_up_status: 'new',
    notes: details.join('\n'),
  }, { onConflict: 'id', ignoreDuplicates: true }).select('id')
  if (error) throw error
  return { id, reference, created: data?.[0]?.id === id, details, region }
}

export async function notifyCallbackRequest(input: CallbackRequestInput, lead: Awaited<ReturnType<typeof saveCallbackRequest>>) {
  await sendEmailOrThrow({
    from: process.env.FROM_EMAIL?.trim() || 'quotes@securecleaning.com.au',
    to: process.env.ADMIN_EMAIL?.trim() || 'info@securecleaning.com.au',
    replyTo: input.email,
    subject: `Website contact request ${lead.reference}`,
    text: [
      'A new website contact request is ready for follow-up.',
      '',
      ...lead.details,
      `Name: ${input.contactName}`,
      `Site suburb: ${input.suburb} ${input.postcode}, ${lead.region}`,
      `Email: ${input.email}`,
      ...(input.phone ? [`Phone: ${input.phone}`] : []),
      '',
      `Find the request under Admin Overview > Leads at ${getSiteUrl()}/admin`,
    ].join('\n'),
  }, { idempotencyKey: `website-callback/${lead.id}` })
}
