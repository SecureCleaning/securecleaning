import { companyEnabled, localDate, partnerLocation, PartnerError, textField, type PartnerCompany } from './partnerBookingPolicy'

// Verified permanent owner identity; never fall back to a regional sender.
export const PARTNER_INFORMATION_SENDER_ID = '5576f929-8464-49bf-8a41-1341a8b11cd6'
export const PARTNER_INFORMATION_SENDER_EMAIL = 'lyle@securecleaning.com.au'
export const PARTNER_INFORMATION_TEMPLATE = 'Telemarketing - Email Information'
export function partnerInformationDetails(input: Record<string, unknown>, company: PartnerCompany) {
  const location = partnerLocation(input)
  if (!companyEnabled(company) || !company.cities.includes(location.city)) throw new PartnerError('This state is not available for your account.', 403)
  const email = textField(input.email, 'email address', 254).toLowerCase()
  if (!/^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/.test(email)) throw new PartnerError('Enter a valid email address.')
  const phone = textField(input.phone, 'phone number', 40, false)
  if (phone && (!/^[+()\d\s.-]{8,40}$/.test(phone) || phone.replace(/\D/g, '').length < 8)) throw new PartnerError('Enter a valid phone number or leave it blank.')
  const followUpDate = textField(input.followUpDate, 'follow-up date', 10, false)
  if (followUpDate && (!/^\d{4}-\d{2}-\d{2}$/.test(followUpDate) || !Number.isFinite(Date.parse(followUpDate)) || new Date(followUpDate).toISOString().slice(0, 10) !== followUpDate || followUpDate <= localDate(location.city))) throw new PartnerError('Choose a future follow-up date or leave it blank.')
  return { ...location, email, phone, followUpDate,
    businessName: textField(input.businessName, 'business name', 120),
    firstName: textField(input.firstName, 'contact first name', 100),
    notes: textField(input.notes, 'call notes', 1500, false),
  }
}
export function informationRequestKey(input: Record<string, unknown>) {
  if (input.emailConsent !== true) throw new PartnerError('Confirm that the client requested this information by email.')
  const key = textField(input.idempotencyKey, 'submission reference', 36)
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(key)) throw new PartnerError('Refresh the page before submitting.')
  return key
}
