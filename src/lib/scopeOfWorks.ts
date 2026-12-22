import { isMachineClean, machineCleanDescription, machineCleanEligible } from './machineClean'
import type { QuoteSectionTitle } from '@/lib/quoteSections'
import { formatPriceRange } from '@/lib/quoteEngine'
import type { QuoteInputs, QuoteResult } from '@/lib/types'
import type { QuoteCustomerJourney } from '@/lib/quoteCustomerJourney'
import {
  getFirmQuoteDisplayPrice,
  getWorkflowRoomMetricFields,
  getWorkflowRoomTypeConfig,
  getWorkflowRoomTaskSelections,
  getRoomTaskQuantity,
  type FirmQuoteDraft,
  type FirmQuotePreview,
  type WorkflowRoomItem,
  type WorkflowRoomType,
} from '@/lib/quoteWorkflow'
import {
  getEffectiveRoomTaskCadence,
  getRoomScopeTaskDefinitions,
  getRoomTaskCadenceLabel,
  getRoomTypeConfigById,
  type QuoteRoomTypeConfig,
  type RoomScopeTaskSchedule,
} from '@/lib/roomTypeConfig'

export type ClientScopeRoom = {
  id: string
  label: string
  description?: string
  typeLabel: string
  quantity: number
  size?: number
  floor: number
  tasks: RoomScopeTaskSchedule[]
  selectedOptions: string[]
}

export type ClientScopeReport = {
  quoteRef: string
  businessName: string
  contactName: string
  location: string
  premisesLabel: string
  frequencyLabel: string
  timePreferenceLabel: string
  rooms: ClientScopeRoom[]
  sectionTitles?: QuoteSectionTitle[]
  selectedOptions: string[]
  summary: string
  inclusions: string
  exclusions: string
  displayedPrice: string
  priceLabel: string
  validUntil?: string | null
  createdAt?: string | null
  isFirmQuote: boolean
  customerJourney: QuoteCustomerJourney
}

const FALLBACK_TASKS_BY_ROOM_TYPE: Record<WorkflowRoomType, string[]> = {
  office: ['Vacuum carpeted areas', 'Mop hard floors', 'Wipe reachable surfaces', 'Empty bins', 'Clean high-touch points'],
  boardroom: ['Vacuum or mop floors', 'Wipe tables and reachable surfaces', 'Empty bins', 'Clean high-touch points'],
  reception: ['Vacuum or mop entry and waiting areas', 'Wipe reception counters and reachable surfaces', 'Empty bins', 'Clean high-touch points'],
  hallway: ['Vacuum or mop circulation areas', 'Spot clean visible marks', 'Clean high-touch points'],
  bathroom: ['Clean and disinfect toilets, basins and fixtures', 'Wipe mirrors and reachable surfaces', 'Mop floors', 'Empty sanitary and general waste bins'],
  female_bathroom: ['Clean and disinfect toilets, basins and fixtures', 'Wipe mirrors and reachable surfaces', 'Mop floors', 'Empty sanitary and general waste bins'],
  male_bathroom: ['Clean and disinfect toilets, basins and fixtures', 'Wipe mirrors and reachable surfaces', 'Mop floors', 'Empty sanitary and general waste bins'],
  accessible_bathroom: ['Clean and disinfect toilets, basins and fixtures', 'Wipe mirrors and reachable surfaces', 'Mop floors', 'Empty sanitary and general waste bins'],
  kitchen: ['Wipe benches, tables and splashbacks', 'Clean sinks and taps', 'Wipe appliance exteriors', 'Mop floors', 'Empty bins'],
  breakout: ['Vacuum or mop floors', 'Wipe tables, benches and reachable surfaces', 'Clean high-touch points', 'Empty bins'],
  stairs: ['Vacuum or mop steps and landings', 'Wipe reachable rails', 'Spot clean visible marks'],
  storage: ['Vacuum or mop accessible floor areas', 'Wipe reachable surfaces', 'Empty bins where provided'],
  warehouse: ['Sweep or mop accessible hard floors', 'Spot clean visible marks', 'Empty bins where provided'],
  medical_room: ['Vacuum or mop floors', 'Wipe reachable surfaces', 'Clean high-touch points', 'Empty bins where provided'],
  other: ['Vacuum or mop accessible floor areas', 'Wipe reachable surfaces', 'Clean high-touch points', 'Empty bins where provided'],
}

const FREQUENCY_LABELS: Record<string, string> = {
  daily: '5 days per week', '7x_week': '7 days per week',
  '3x_week': '3 times per week',
  '2x_week': '2 times per week',
  weekly: 'Weekly',
  fortnightly: 'Fortnightly',
  monthly: 'Monthly',
  once_off: 'Recurring service',
}

const TIME_LABELS: Record<string, string> = {
  business_hours: 'Business hours',
  after_hours: 'After hours',
  weekend: 'Weekend',
}

const PREMISES_LABELS: Record<string, string> = {
  office: 'Office',
  medical: 'Medical / healthcare',
  childcare: 'Childcare centre',
  industrial: 'Industrial',
  retail: 'Retail',
  gym: 'Gym / fitness',
  warehouse: 'Warehouse',
  other: 'Commercial premises',
}

const STANDARD_MOPPING_ROOM_TYPES = new Set<WorkflowRoomType>(['bathroom', 'female_bathroom', 'male_bathroom', 'accessible_bathroom', 'kitchen'])

function labelForRoomType(room: WorkflowRoomItem, roomTypeConfig: QuoteRoomTypeConfig) {
  return getRoomTypeConfigById(roomTypeConfig, room.type)?.label ?? room.type
}

function formatMetricValue(value: number | boolean) {
  return typeof value === 'number' && Number.isInteger(value) ? String(value) : String(value)
}

export function getRoomScopeSelectedOptions(
  room: WorkflowRoomItem,
  roomTypeConfig: QuoteRoomTypeConfig,
  frequency: QuoteInputs['frequency']
) {
  const typeConfig = getWorkflowRoomTypeConfig(room, roomTypeConfig)
  const options: string[] = []

  if (room.moppingEnabled && !room.moppingRateCode && !typeConfig?.moppingRateCode && !STANDARD_MOPPING_ROOM_TYPES.has(room.type)) {
    options.push(`Mopping — ${getRoomTaskCadenceLabel(getEffectiveRoomTaskCadence(typeConfig?.moppingCadence ?? 'every_clean', frequency))}`)
  }

  for (const field of getWorkflowRoomMetricFields(room, roomTypeConfig)) {
    const value = room.metrics?.[field.id] ?? field.defaultValue
    if (field.inputType === 'boolean' && value === true) {
      options.push(field.label)
    } else if (field.inputType !== 'boolean' && Number(value ?? 0) > 0) {
      options.push(`${field.label}: ${formatMetricValue(Number(value))} — ${getRoomTaskCadenceLabel(getEffectiveRoomTaskCadence(field.cadence ?? 'every_clean', frequency))}`)
    }
  }

  return options
}

function getGlobalSelectedOptions(inputs: QuoteInputs, draft: FirmQuoteDraft) {
  const options: string[] = []
  const offer = isMachineClean(draft.machineClean) && machineCleanEligible(inputs) ? draft.machineClean : undefined
  if (offer) options.push('Free machine clean - $0.00. ' + machineCleanDescription(offer))

  if (inputs.addOns.glassCleaningRequired) options.push('Glass cleaning requested - quoted separately')
  if (inputs.addOns.highTouchDisinfection) options.push('High-touch disinfection')
  if (inputs.addOns.carpetSteam) options.push(offer?.method === 'extraction'
    ? 'Additional carpet cleaning is quoted separately'
    : 'Carpet steam cleaning requested - quoted separately')
  if (inputs.addOns.consumables) options.push('Consumables supply')
  return options
}

/** One client-facing row per selected task, including existing extra-field tasks. */
export function getCombinedRoomScopeTasks(room: WorkflowRoomItem, roomTypeConfig: QuoteRoomTypeConfig, frequency: QuoteInputs['frequency']): RoomScopeTaskSchedule[] {
  const typeConfig = getWorkflowRoomTypeConfig(room, roomTypeConfig)
  const tasks: RoomScopeTaskSchedule[] = typeConfig
    ? getRoomScopeTaskDefinitions(typeConfig, getWorkflowRoomTaskSelections(room), true).map(task => ({
        label: getRoomTaskQuantity(room, task.id) > 1 ? `${task.label} (quantity: ${getRoomTaskQuantity(room, task.id)} per room)` : task.label,
        cadence: getEffectiveRoomTaskCadence(task.cadence, frequency),
      }))
    : (FALLBACK_TASKS_BY_ROOM_TYPE[room.type] ?? FALLBACK_TASKS_BY_ROOM_TYPE.other).map(label => ({ label, cadence: 'every_clean' as const }))
  if (room.moppingEnabled && !room.moppingRateCode && !typeConfig?.moppingRateCode && !STANDARD_MOPPING_ROOM_TYPES.has(room.type)) {
    tasks.push({ label: 'Mopping', cadence: getEffectiveRoomTaskCadence(typeConfig?.moppingCadence ?? 'every_clean', frequency) })
  }
  for (const field of getWorkflowRoomMetricFields(room, roomTypeConfig)) {
    const value = room.metrics?.[field.id] ?? field.defaultValue
    if (field.inputType === 'boolean' ? value !== true : !(Number(value) > 0)) continue
    tasks.push({
      label: field.inputType !== 'boolean' && Number(value) !== 1 ? `${field.label} (quantity: ${formatMetricValue(Number(value))} per room)` : field.label,
      cadence: getEffectiveRoomTaskCadence(field.cadence ?? 'every_clean', frequency),
    })
  }
  return tasks
}

function buildRoomScope(
  room: WorkflowRoomItem,
  roomTypeConfig: QuoteRoomTypeConfig,
  frequency: QuoteInputs['frequency']
): ClientScopeRoom {
  const savedSize = Number(room.size)

  return {
    id: room.id,
    label: room.label,
    description: room.description?.trim() || undefined,
    typeLabel: labelForRoomType(room, roomTypeConfig),
    quantity: room.quantity,
    // Room size is useful client-facing scope information even when that room
    // type is priced by fixtures or fixed tasks rather than by floor area.
    size: Number.isFinite(savedSize) && savedSize > 0
      ? Math.round(savedSize * 10) / 10
      : undefined,
    floor: room.floor,
    tasks: getCombinedRoomScopeTasks(room, roomTypeConfig, frequency),
    selectedOptions: getRoomScopeSelectedOptions(room, roomTypeConfig, frequency),
  }
}

function displayPrice(
  draft: FirmQuoteDraft,
  result: QuoteResult,
  pricingPreview?: Pick<FirmQuotePreview, 'adjustedLow' | 'adjustedHigh'>
) {
  const price = getFirmQuoteDisplayPrice(draft, pricingPreview ?? {
    adjustedLow: result.totalLow,
    adjustedHigh: result.totalHigh,
  })

  return {
    value: formatPriceRange(price.low, price.high),
    label: price.isFirm ? 'Confirmed price per visit' : 'Estimated price per visit',
    isFirm: price.isFirm,
  }
}

export function buildClientScopeReport(
  quoteRef: string,
  inputs: QuoteInputs,
  result: QuoteResult,
  draft: FirmQuoteDraft,
  roomTypeConfig: QuoteRoomTypeConfig,
  validUntil?: string | null,
  createdAt?: string | null,
  pricingPreview?: Pick<FirmQuotePreview, 'adjustedLow' | 'adjustedHigh'>,
  customerJourney: QuoteCustomerJourney = 'online_enquiry'
): ClientScopeReport {
  const price = displayPrice(draft, result, pricingPreview)
  const priceLabel = customerJourney === 'agent_created' && !price.isFirm
    ? 'Quote price per visit'
    : price.label
  const globalOptions = getGlobalSelectedOptions(draft.revisedInputs, draft)

  return {
    quoteRef,
    businessName: draft.revisedInputs.businessName?.trim() || inputs.businessName?.trim() || draft.revisedInputs.contactName?.trim() || inputs.contactName?.trim() || 'Customer premises',
    contactName: draft.revisedInputs.contactName || inputs.contactName,
    location: [draft.revisedInputs.suburb || inputs.suburb, draft.revisedInputs.postcode || inputs.postcode].filter(Boolean).join(' '),
    premisesLabel: PREMISES_LABELS[draft.revisedInputs.premisesType] ?? 'Commercial premises',
    frequencyLabel: FREQUENCY_LABELS[draft.revisedInputs.frequency] ?? draft.revisedInputs.frequency,
    timePreferenceLabel: TIME_LABELS[draft.revisedInputs.timePreference] ?? draft.revisedInputs.timePreference,
    sectionTitles: draft.sectionTitles,
    rooms: draft.roomItems.map((room) => buildRoomScope(room, roomTypeConfig, draft.revisedInputs.frequency)),
    selectedOptions: globalOptions,
    summary: draft.scopeSummary.trim() || 'Regular cleaning of the listed areas, completed to the agreed frequency and service requirements.',
    inclusions: draft.inclusions.trim(),
    exclusions: draft.exclusions.trim() || (customerJourney === 'online_enquiry'
      ? 'Final scope and pricing remain subject to confirmation of site conditions and access requirements.'
      : ''),
    displayedPrice: price.value,
    priceLabel,
    validUntil,
    createdAt,
    isFirmQuote: price.isFirm,
    customerJourney,
  }
}
