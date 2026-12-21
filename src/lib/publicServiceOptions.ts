import type { City, PremisesType } from '@/lib/types'

export const publicServiceOptions = [
  { value: 'melbourne', label: 'VIC (Melbourne region)' },
  { value: 'sydney', label: 'NSW (Sydney region)' },
] as const satisfies readonly { value: City; label: string }[]

export const publicPremisesOptions = [
  { value: 'office', label: 'Office / Workplace' },
  { value: 'medical', label: 'Medical / Healthcare' },
  { value: 'childcare', label: 'Childcare Centre' },
  { value: 'retail', label: 'Retail / Showroom' },
  { value: 'gym', label: 'Gym / Fitness Studio' },
  { value: 'function_centre', label: 'Function Centre / Venue' },
  { value: 'sports_facility', label: 'Sports Facility / Recreation Centre' },
  { value: 'other', label: 'Other' },
] as const satisfies readonly { value: PremisesType; label: string }[]
