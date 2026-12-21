import { publicPremisesOptions, publicServiceOptions } from '@/lib/publicServiceOptions'

export const callbackContactOptions = [
  { value: 'phone', label: 'Phone call' },
  { value: 'email', label: 'Email' },
] as const

export const callbackWindowOptions = [
  { value: 'any', label: 'Any time, 8 am to 6 pm' },
  { value: 'morning', label: '8 am to 11 am' },
  { value: 'midday', label: '11 am to 2 pm' },
  { value: 'afternoon', label: '2 pm to 6 pm' },
] as const

export type CallbackRequestInput = {
  requestId: string
  originPage: 'contact' | 'quote'
  city: (typeof publicServiceOptions)[number]['value']
  suburb: string
  postcode: string
  premisesType: (typeof publicPremisesOptions)[number]['value']
  contactName: string
  email: string
  phone: string | null
  preferredContact: (typeof callbackContactOptions)[number]['value']
  callbackWindow: (typeof callbackWindowOptions)[number]['value'] | null
}

const fields = new Set([
  'requestId', 'formStartedAt', 'website', 'originPage', 'city', 'suburb', 'postcode',
  'premisesType', 'contactName', 'email', 'phone', 'preferredContact', 'callbackWindow',
])
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i
const mailbox = /^[a-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[a-z0-9-]+(?:\.[a-z0-9-]+)+$/

function readLine(value: unknown, max: number) {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) return ''
  return value.trim()
}

export function parseCallbackRequest(body: Record<string, unknown>): CallbackRequestInput | null {
  if (Object.keys(body).some(key => !fields.has(key))) return null
  if (!Number.isFinite(body.formStartedAt) || (body.website !== undefined && typeof body.website !== 'string')) return null
  const requestId = readLine(body.requestId, 36).toLowerCase()
  const suburb = readLine(body.suburb, 80)
  const postcode = readLine(body.postcode, 4)
  const contactName = readLine(body.contactName, 120)
  const email = readLine(body.email, 254).toLowerCase()
  const city = publicServiceOptions.find(option => option.value === body.city)?.value
  const premisesType = publicPremisesOptions.find(option => option.value === body.premisesType)?.value
  const preferredContact = callbackContactOptions.find(option => option.value === body.preferredContact)?.value
  const originPage = body.originPage
  if (!uuid.test(requestId) || !suburb || !/^\d{4}$/.test(postcode) || !contactName || !mailbox.test(email)
    || !city || !premisesType || !preferredContact || (originPage !== 'contact' && originPage !== 'quote')) return null

  let phone: string | null = null
  let callbackWindow: CallbackRequestInput['callbackWindow'] = null
  if (preferredContact === 'phone') {
    const contactNumber = readLine(body.phone, 40)
    phone = contactNumber.replace(/[ ().-]/g, '').replace(/^(?:\+61|0061|61)(?=\d{9}$)/, '0')
    callbackWindow = callbackWindowOptions.find(option => option.value === body.callbackWindow)?.value ?? null
    if (!/^\+?\d{8,15}$/.test(phone) || !callbackWindow) return null
  }
  return { requestId, originPage, city, suburb, postcode, premisesType, contactName, email, phone, preferredContact, callbackWindow }
}
