import type { City, QuoteInputs } from './types'

// Staff-only inclusion on a firm quote. Absence means off. Never a recurring add-on.
export type MachineClean = {
  method: 'scrub' | 'extraction'
  sqm: number
  area?: string
}

export const MACHINE_CLEAN_LIMIT = 100
export const MACHINE_CLEAN_AREA_LENGTH = 80

export function isMachineClean(value: unknown): value is MachineClean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const offer = value as Partial<MachineClean>
  const keys = Object.keys(offer)
  return keys.includes('method') && keys.includes('sqm') &&
    keys.every(key => key === 'method' || key === 'sqm' || key === 'area') &&
    (offer.method === 'scrub' || offer.method === 'extraction') &&
    typeof offer.sqm === 'number' && offer.sqm > 0 && offer.sqm <= MACHINE_CLEAN_LIMIT &&
    Number(offer.sqm.toFixed(2)) === offer.sqm &&
    (offer.area === undefined || (typeof offer.area === 'string' &&
      offer.area.length <= MACHINE_CLEAN_AREA_LENGTH && !/[\u0000-\u001f\u007f]/.test(offer.area)))
}

export function machineCleanEligible(
  inputs: Pick<QuoteInputs, 'city' | 'frequency' | 'isSpringClean'>,
  originalCity: City = inputs.city
) {
  return originalCity === 'melbourne' && inputs.city === 'melbourne' && !inputs.isSpringClean &&
    ['daily', '7x_week', '3x_week', '2x_week', 'weekly', 'fortnightly', 'monthly'].includes(inputs.frequency)
}

export function machineCleanError(value: unknown, inputs: QuoteInputs, originalCity?: City): string | null {
  if (value === undefined) return null
  if (!machineCleanEligible(inputs, originalCity)) return 'The free machine clean is available for regular Melbourne cleaning only. Untick it to continue.'
  if (!isMachineClean(value)) return 'Choose a treatment and enter more than 0 and up to 100 m² with at most two decimal places. Check the area name or untick the offer.'
  return null
}

export function machineCleanDescription(offer: MachineClean) {
  const method = offer.method === 'scrub' ? 'hard-floor machine scrub' : 'carpet extraction'
  const area = offer.area?.trim()
  return 'One ' + method + ' for ' + offer.sqm + ' m²' + (area ? ' (' + area + ')' : ' in one agreed area') +
    '. When you accept this quote, Commercial Deep Cleans will provide this once at the start of regular service. Regular cleaning is charged from the first visit.'
}
