import { isMachineClean, type MachineClean } from './machineClean'
import type { QuoteSectionTitle } from '@/lib/quoteSections'
import { calculateQuote } from '@/lib/quoteEngine'
import type { QuotePricingConfig } from '@/lib/pricing'
import { isBathroomRoomScopeType, sanitizePublicRoomScope } from '@/lib/publicRoomScope'
import type { CleaningFrequency, QuoteInputs, QuoteResult, PremisesType, TimePreference } from '@/lib/types'
import {
  DEFAULT_QUOTE_ROOM_TYPE_CONFIG,
  getDefaultRoomScopeTaskSelections,
  getGlobalMoppingMinutesPerSqm,
  getMoppingRate,
  withSelectedMoppingRate,
  splitRoomMoppingTasks,
  getRoomScopeTaskCadence,
  getRoomScopeTaskDefinitions,
  type RoomScopeTaskDefinition,
  ROOM_TASK_CADENCE_OPTIONS,
  getRoomScopeTaskEffectiveRate,
  getRoomScopeTaskId,
  getRoomScopeTaskGlobalRateCode,
  getRoomScopeTaskMinutesPerSqm,
  getRoomScopeTaskPricingMode,
  getRoomScopeTaskPrice,
  getRoomTaskAmortizationFactor,
  getRoomTypeConfigById,
  isMoppingPricedRoomTask,
  isRoomScopeTaskSelected,
  type QuoteRoomTypeConfig,
  type RoomTypeConfig,
  type RoomMetricFieldConfig,
  type RoomTaskCadence,
} from '@/lib/roomTypeConfig'
import { isFirmQuoteStatus } from '@/lib/finalQuoteWorkflow'
export { getFinalQuoteReadiness, isEditableFirmQuoteStatus, isFirmQuoteStatus } from '@/lib/finalQuoteWorkflow'

export type WorkflowRoomType =
  | (string & {})
  | 'office'
  | 'boardroom'
  | 'reception'
  | 'hallway'
  | 'bathroom'
  | 'female_bathroom'
  | 'male_bathroom'
  | 'accessible_bathroom'
  | 'kitchen'
  | 'breakout'
  | 'stairs'
  | 'storage'
  | 'warehouse'
  | 'medical_room'
  | 'other'

export type WorkflowRoomItem = {
  id: string
  type: WorkflowRoomType
  label: string
  description?: string
  quantity: number
  size: number
  floor: number
  metrics?: Record<string, number | boolean>
  customMetricFields?: RoomMetricFieldConfig[]
  excludedMetricFieldIds?: string[]
  quoteTasks?: RoomScopeTaskDefinition[]
  excludedTaskIds?: string[]
  scopeTaskSelections?: Record<string, boolean>
  scopeTaskCadences?: Record<string, RoomTaskCadence>
  scopeTaskQuantities?: Record<string, number>
  taskDefaultPrices?: Record<string, boolean>
  taskSourceCodes?: Record<string, string>
  fieldSourceIds?: Record<string, string>
  moppingRateCode?: string
  moppingEnabled?: boolean
  moppingMinutesPerSqm?: number
  pricingOverride?: boolean
  pricingAdjustmentPercent?: number
  fixedPricePerVisit?: number
}

export function selectWorkflowRoomMoppingRate(room: WorkflowRoomItem, config: QuoteRoomTypeConfig, code: string): WorkflowRoomItem {
  const rate = getMoppingRate(config, code)
  if (!rate.available) return room
  const type = getRoomTypeConfigById(config, room.type)
  const selections = { ...room.scopeTaskSelections }
  // Explicit standalone tasks replaced by this control stay off when switching sources again.
  type?.scopeTasks.forEach((_, index) => {
    const source = getRoomScopeTaskGlobalRateCode(type, index)
    if (source && [code, room.moppingRateCode, type.moppingRateCode, 'mopping'].includes(source)) {
      selections[getRoomScopeTaskId(type, index)] = false
    }
  })
  const effective = getWorkflowRoomTypeConfig(room, config)
  const separated = effective ? getRoomScopeTaskDefinitions(splitRoomMoppingTasks(config, effective, code)) : []
  const quoteTasks = room.quoteTasks?.flatMap(task => {
    if (!/mop/i.test(task.label)) return [task]
    const replacement = separated.find(candidate => candidate.id === task.id)
    return replacement ? [replacement] : []
  })
  return { ...room, quoteTasks, moppingRateCode: code, moppingMinutesPerSqm: rate.minutesPerSqm, scopeTaskSelections: selections }
}

export function getWorkflowRoomTypeConfig(room: WorkflowRoomItem, config: QuoteRoomTypeConfig) {
  const type = getRoomTypeConfigById(config, room.type)
  if (!type) return type
  const resolved = room.moppingRateCode || type.moppingRateCode
    ? withSelectedMoppingRate(config, type, room.moppingRateCode ?? 'mopping', Boolean(room.moppingEnabled), room.moppingMinutesPerSqm)
    : type
  const tasks = getRoomScopeTaskDefinitions(resolved).map(task =>
    room.quoteTasks?.find(override => override.id === task.id) ?? task)
  tasks.push(...(room.quoteTasks ?? []).filter(task => !tasks.some(existing => existing.id === task.id)))
  const included = tasks.filter(task => !room.excludedTaskIds?.includes(task.id))
  const edited = {
    ...resolved,
    scopeTasks: included.map(task => task.label),
    scopeTaskIds: included.map(task => task.id),
    scopeTaskPrices: included.map(task => task.price),
    scopeTaskMinutesPerSqm: included.map(task => task.minutesPerSqm),
    scopeTaskPricingModes: included.map(task => task.pricingMode),
    scopeTaskDefaults: included.map(task => task.defaultSelected),
    scopeTaskCadences: included.map(task => task.cadence),
    scopeTaskGlobalRateCodes: included.map(task => {
      const index = resolved.scopeTasks.findIndex((_, i) => getRoomScopeTaskId(resolved, i) === task.id)
      return index >= 0 ? getRoomScopeTaskGlobalRateCode(resolved, index) : null
    }),
  }
  return {
    ...edited,
    scopeTaskCadences: edited.scopeTasks.map((_, index) => {
      const override = room.scopeTaskCadences?.[getRoomScopeTaskId(edited, index)]
      return ROOM_TASK_CADENCE_OPTIONS.some(option => option.value === override)
        ? override! : getRoomScopeTaskCadence(edited, index)
    }),
  }
}

export function getWorkflowRoomTaskSelections(room: WorkflowRoomItem) {
  return { ...room.scopeTaskSelections, [`${room.type}-mopping-selected`]: Boolean(room.moppingEnabled) }
}

export const WORKFLOW_ROOM_TYPE_LABELS: Record<WorkflowRoomType, string> = Object.fromEntries(
  DEFAULT_QUOTE_ROOM_TYPE_CONFIG.roomTypes.map((roomType) => [roomType.id, roomType.label])
) as Record<WorkflowRoomType, string>

export type InspectionReport = {
  inspectorName: string
  inspectedAt: string
  siteContact: string
  accessNotes: string
  parkingNotes: string
  alarmNotes: string
  summary: string
  recommendedFrequency: CleaningFrequency
  recommendedStartDate: string
  exclusions: string
  riskNotes: string
  followUpActions: string
}

export type FirmQuoteStatus = 'draft' | 'reviewed' | 'sent' | 'accepted'


export type FirmQuoteDraft = {
  status: FirmQuoteStatus
  revisedInputs: QuoteInputs
  roomItems: WorkflowRoomItem[]
  sectionTitles?: QuoteSectionTitle[]
  moppingMinutesPerSqm: number
  pricingAdjustmentPercent: number
  // Explicitly reviewed snapshot. Missing on legacy drafts: retain their pricing.
  cleaningMultipliers?: CleaningMultiplierSnapshot
  targetPrice: string
  finalPerVisit: string
  scopeSummary: string
  inclusions: string
  exclusions: string
  serviceCommentary: string
  machineClean?: MachineClean
  includeConsumablesCatalogue: boolean
}

export type FirmQuotePreview = {
  calculated: QuoteResult
  multiplierLabourBefore: number
  multiplierLabourAfter: number
  cleaningMultiplierBreakdown?: { beforeLow: number; beforeHigh: number; afterLow: number; afterHigh: number; building: number; frequency: number }
  calculatedLow: number
  calculatedHigh: number
  adjustedLow: number
  adjustedHigh: number
  suggestedPrice: number | null
  roomFieldExtraTotal: number
  scheduledTaskExtraTotal: number
  moppingExtraTotal: number
  roomPricingExtraLow: number
  roomPricingExtraHigh: number
}

export type CleaningMultiplierSnapshot = {
  version: 1
  premisesType: PremisesType
  frequency: CleaningFrequency
  building: number
  frequencyFactor: number
}

const validMultiplier = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0.01 && value <= 100

export function parseCleaningMultipliers(value: unknown): CleaningMultiplierSnapshot | undefined {
  if (!value || typeof value !== 'object') return undefined
  const source = value as Partial<CleaningMultiplierSnapshot>
  if (source.version !== 1 || !validMultiplier(source.building) || !validMultiplier(source.frequencyFactor)
    || !['office', 'medical', 'industrial', 'childcare', 'retail', 'gym', 'warehouse', 'function_centre', 'sports_facility', 'other'].includes(source.premisesType ?? '')
    || !['daily', '7x_week', '3x_week', '2x_week', 'weekly', 'fortnightly', 'monthly', 'once_off'].includes(source.frequency ?? '')) return undefined
  return { version: 1, premisesType: source.premisesType!, frequency: source.frequency!, building: source.building, frequencyFactor: source.frequencyFactor }
}

export function reviewCleaningMultipliers(draft: FirmQuoteDraft, config: QuotePricingConfig): FirmQuoteDraft {
  const premisesType = draft.revisedInputs.premisesType
  const frequency = draft.revisedInputs.frequency
  const snapshot = parseCleaningMultipliers({ version: 1, premisesType, frequency,
    building: config.multipliers.premisesType[premisesType], frequencyFactor: config.multipliers.frequency[frequency] })
  if (!snapshot) throw new Error('Building and frequency multipliers must be between 0.01 and 100.')
  return { ...draft, cleaningMultipliers: snapshot }
}

export function getCleaningSubtotalMultiplier(draft: FirmQuoteDraft): number {
  const snapshot = parseCleaningMultipliers(draft.cleaningMultipliers)
  return snapshot ? snapshot.building * snapshot.frequencyFactor : 1
}

// Reviewed quotes apply building/frequency once to the complete service subtotal,
// not once to general labour and again to the subtotal.
function calculateWorkflowBase(draft: FirmQuoteDraft, config: QuotePricingConfig, rooms: QuoteRoomTypeConfig) {
  const inputs = getDetailedPricingInputs(draft, rooms)
  if (!parseCleaningMultipliers(draft.cleaningMultipliers)) return calculateQuote(inputs, config)
  const result = calculateQuote(inputs, { ...config, multipliers: { ...config.multipliers,
    premisesType: { ...config.multipliers.premisesType, [inputs.premisesType]: 1 },
    frequency: { ...config.multipliers.frequency, [inputs.frequency]: 1 },
  } })
  const labour = result.breakdown.baseLabour * result.breakdown.floorsMultiplier * result.breakdown.timeMultiplier * result.breakdown.cityMultiplier
  return { ...result,
    baseLow: labour * (result.isSpringClean ? config.settings.springCleanLow : config.settings.rangeLow),
    baseHigh: labour * (result.isSpringClean ? config.settings.springCleanHigh : config.settings.rangeHigh),
  }
}

export type FirmQuoteDisplayPrice = {
  low: number
  high: number
  isFirm: boolean
}

function safePositiveInteger(value: unknown, fallback: number) {
  const numeric = Number(value)
  return Number.isFinite(numeric) && numeric > 0 ? Math.round(numeric) : fallback
}

function safePositiveNumber(value: unknown, fallback: number) {
  const numeric = Number(value)
  return Number.isFinite(numeric) && numeric >= 0 ? numeric : fallback
}

function getMetricExtra(
  field: { inputType: string; pricePerUnit?: number; includedUnits?: number; cadence?: RoomTaskCadence },
  value: unknown,
  frequency: CleaningFrequency
) {
  const cadenceFactor = getRoomTaskAmortizationFactor(field.cadence ?? 'every_clean', frequency)
  if (field.inputType === 'boolean') {
    return value === true ? (field.pricePerUnit ?? 0) * cadenceFactor : 0
  }

  const numericValue = Number(value ?? 0)
  if (!Number.isFinite(numericValue)) return 0

  const includedUnits = Math.max(0, Number(field.includedUnits ?? 0))
  return Math.max(0, numericValue - includedUnits) * (field.pricePerUnit ?? 0) * cadenceFactor
}

export function isQuoteSpecificMetricField(room: WorkflowRoomItem, field: RoomMetricFieldConfig) {
  return field.id.startsWith('custom_') && (room.customMetricFields ?? []).some((candidate) => candidate.id === field.id)
}

export function getRoomMetricFieldExtra(
  room: WorkflowRoomItem,
  field: RoomMetricFieldConfig,
  frequency: CleaningFrequency
) {
  const pricedField = isQuoteSpecificMetricField(room, field)
    ? { ...field, includedUnits: 0 }
    : field
  const value = room.metrics?.[field.id] ?? field.defaultValue
  return getMetricExtra(pricedField, value, frequency) * Math.max(0, room.quantity)
}

function createRoomId(prefix: string, index: number) {
  return `${prefix}-${index + 1}`
}

function buildDefaultMetrics(roomTypeId: WorkflowRoomType, roomTypeConfig: QuoteRoomTypeConfig) {
  const roomType = getRoomTypeConfigById(roomTypeConfig, roomTypeId)
  return Object.fromEntries((roomType?.fields ?? []).map((field) => [field.id, field.defaultValue]))
}

export function getWorkflowRoomMetricFields(room: WorkflowRoomItem, roomTypeConfig: QuoteRoomTypeConfig) {
  const excluded = new Set(room.excludedMetricFieldIds ?? [])
  const defaults = getRoomTypeConfigById(roomTypeConfig, room.type)?.fields ?? []
  const custom = room.customMetricFields ?? []
  const overrides = new Map(custom.map(field => [field.id, field]))
  const defaultIds = new Set(defaults.map(field => field.id))
  // Keep overrides in their original position, including at the visible-field limit.
  const systemFields = defaults.flatMap(field => overrides.has(field.id)
    ? [overrides.get(field.id)!]
    : excluded.has(field.id) ? [] : [field])
  return [...systemFields, ...custom.filter(field => !defaultIds.has(field.id))].slice(0, 30)
}

function sanitizeCustomMetricFields(value: unknown): RoomMetricFieldConfig[] {
  if (!Array.isArray(value)) return []
  return value.slice(0, 20).flatMap((candidate, index) => {
    if (!candidate || typeof candidate !== 'object') return []
    const source = candidate as Partial<RoomMetricFieldConfig>
    const id = typeof source.id === 'string' && source.id.trim() ? source.id.trim().slice(0, 64) : `custom_${index + 1}`
    const inputType = source.inputType === 'boolean' || source.inputType === 'number' ? source.inputType : 'integer'
    return [{
      id,
      label: typeof source.label === 'string' && source.label.trim() ? source.label.trim().slice(0, 200) : `Custom field ${index + 1}`,
      inputType,
      defaultValue: inputType === 'boolean' ? Boolean(source.defaultValue) : safePositiveNumber(source.defaultValue, 0),
      includedUnits: safePositiveNumber(source.includedUnits, 0),
      pricePerUnit: safePositiveNumber(source.pricePerUnit, 0),
      cadence: ['every_clean', 'weekly', 'fortnightly', 'monthly', 'quarterly', 'annually', 'as_needed', 'alternate_days'].includes(String(source.cadence))
        ? source.cadence as RoomTaskCadence
        : 'every_clean',
      helpText: typeof source.helpText === 'string' ? source.helpText.trim().slice(0, 120) : '',
    }]
  })
}

function buildPublicBathroomMetrics(scopeType: string, metrics: Record<string, number | boolean>) {
  if (scopeType === 'female_bathroom') {
    return { ...metrics, toilets: 1, basins: 1, urinals: 0, disabled_toilet: 0 }
  }

  if (scopeType === 'male_bathroom') {
    return { ...metrics, toilets: 1, basins: 1, urinals: 1, disabled_toilet: 0 }
  }

  if (scopeType === 'accessible_bathroom') {
    return { ...metrics, toilets: 1, basins: 1, urinals: 0, disabled_toilet: 1 }
  }

  return metrics
}

export function createRoomItem(
  type: WorkflowRoomType,
  roomTypeConfig: QuoteRoomTypeConfig = DEFAULT_QUOTE_ROOM_TYPE_CONFIG
): WorkflowRoomItem {
  const roomType = getRoomTypeConfigById(roomTypeConfig, type)
  return {
    id: `room-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    type,
    label: roomType?.defaultLabel ?? roomType?.label ?? WORKFLOW_ROOM_TYPE_LABELS[type],
    description: '',
    quantity: 1,
    size: roomType?.defaultSize ?? (type === 'bathroom' || type === 'kitchen' ? 0 : 20),
    floor: 1,
    metrics: buildDefaultMetrics(type, roomTypeConfig),
    customMetricFields: [],
    excludedMetricFieldIds: [],
    scopeTaskSelections: roomType ? getDefaultRoomScopeTaskSelections(roomType) : {},
    moppingRateCode: roomType?.moppingRateCode,
    moppingEnabled: roomType?.defaultMopping ?? false,
    moppingMinutesPerSqm: getMoppingRate(roomTypeConfig, roomType?.moppingRateCode, roomType?.moppingMinutesPerSqm).minutesPerSqm,
    pricingOverride: false,
    pricingAdjustmentPercent: roomType?.pricingAdjustmentPercent ?? 0,
    fixedPricePerVisit: roomType?.fixedPricePerVisit ?? 0,
  }
}

function createSeedRoomItems(inputs: QuoteInputs, roomTypeConfig: QuoteRoomTypeConfig = DEFAULT_QUOTE_ROOM_TYPE_CONFIG): WorkflowRoomItem[] {
  const rooms: WorkflowRoomItem[] = []
  const roomScope = sanitizePublicRoomScope(inputs.roomScope ?? [])

  // When the client supplies a room breakdown, those selected rooms replace the generic main area.
  // The client floor area remains the single pricing total and is allocated across these rooms below.
  if (roomScope.length > 0) {
    const roomTypeMap: Record<string, WorkflowRoomType> = {
      bathroom: 'bathroom',
      female_bathroom: 'female_bathroom',
      male_bathroom: 'male_bathroom',
      accessible_bathroom: 'accessible_bathroom',
      kitchen: 'kitchen',
      meeting_room: 'boardroom',
      reception: 'reception',
      hallway: 'hallway',
      breakout: 'breakout',
      stairs: 'stairs',
      warehouse: 'warehouse',
      other: 'other',
    }

    roomScope.forEach((room, index) => {
      const mappedType = roomTypeMap[room.type] ?? 'other'
      const roomType = getRoomTypeConfigById(roomTypeConfig, mappedType)
      const metrics = buildDefaultMetrics(mappedType, roomTypeConfig)
      rooms.push({
        id: createRoomId('room', rooms.length + index),
        type: mappedType,
        label: room.label,
        description: '',
        quantity: room.quantity,
        size: roomType?.defaultSize ?? 0,
        floor: 1,
        metrics: isBathroomRoomScopeType(room.type)
          ? buildPublicBathroomMetrics(room.type, metrics)
          : metrics,
        scopeTaskSelections: roomType ? getDefaultRoomScopeTaskSelections(roomType) : {},
        moppingRateCode: roomType?.moppingRateCode,
        moppingEnabled: room.moppingRequired ?? roomType?.defaultMopping ?? false,
        moppingMinutesPerSqm: getMoppingRate(roomTypeConfig, roomType?.moppingRateCode, roomType?.moppingMinutesPerSqm).minutesPerSqm,
        pricingOverride: false,
        pricingAdjustmentPercent: roomType?.pricingAdjustmentPercent ?? 0,
        fixedPricePerVisit: roomType?.fixedPricePerVisit ?? 0,
      })
    })

    return rooms
  }

  const mainType = inputs.premisesType === 'medical' ? 'medical_room' : inputs.premisesType === 'warehouse' ? 'warehouse' : 'office'
  const mainRoomType = getRoomTypeConfigById(roomTypeConfig, mainType)
  const mainAreaLabel = inputs.businessName?.trim() ? `${inputs.businessName.trim()} main area` : 'Main area'
  rooms.push({
    id: createRoomId('room', 0),
    type: mainType,
    label: mainAreaLabel,
    description: '',
    quantity: 1,
    size: inputs.floorArea,
    floor: 1,
    metrics: buildDefaultMetrics(mainType, roomTypeConfig),
    scopeTaskSelections: mainRoomType ? getDefaultRoomScopeTaskSelections(mainRoomType) : {},
    moppingRateCode: mainRoomType?.moppingRateCode,
    moppingEnabled: mainRoomType?.defaultMopping ?? false,
    moppingMinutesPerSqm: getGlobalMoppingMinutesPerSqm(roomTypeConfig),
    pricingOverride: false,
    pricingAdjustmentPercent: mainRoomType?.pricingAdjustmentPercent ?? 0,
    fixedPricePerVisit: mainRoomType?.fixedPricePerVisit ?? 0,
  })

  let offset = rooms.length

  if ((inputs.addOns.bathrooms ?? 0) > 0) {
    rooms.push({
      id: createRoomId('room', offset++),
      type: 'bathroom',
      label: 'Bathrooms / amenities',
      description: '',
      quantity: inputs.addOns.bathrooms,
      size: 0,
      floor: 1,
      metrics: buildDefaultMetrics('bathroom', roomTypeConfig),
      scopeTaskSelections: getDefaultRoomScopeTaskSelections(getRoomTypeConfigById(roomTypeConfig, 'bathroom')!),
      moppingRateCode: getRoomTypeConfigById(roomTypeConfig, 'bathroom')?.moppingRateCode,
      moppingEnabled: getRoomTypeConfigById(roomTypeConfig, 'bathroom')?.defaultMopping ?? false,
      moppingMinutesPerSqm: getGlobalMoppingMinutesPerSqm(roomTypeConfig),
      pricingOverride: false,
      pricingAdjustmentPercent: getRoomTypeConfigById(roomTypeConfig, 'bathroom')?.pricingAdjustmentPercent ?? 0,
      fixedPricePerVisit: getRoomTypeConfigById(roomTypeConfig, 'bathroom')?.fixedPricePerVisit ?? 0,
    })
  }

  if ((inputs.addOns.kitchens ?? 0) > 0) {
    rooms.push({
      id: createRoomId('room', offset++),
      type: 'kitchen',
      label: 'Kitchen / kitchenette',
      description: '',
      quantity: inputs.addOns.kitchens,
      size: 0,
      floor: 1,
      metrics: buildDefaultMetrics('kitchen', roomTypeConfig),
      scopeTaskSelections: getDefaultRoomScopeTaskSelections(getRoomTypeConfigById(roomTypeConfig, 'kitchen')!),
      moppingRateCode: getRoomTypeConfigById(roomTypeConfig, 'kitchen')?.moppingRateCode,
      moppingEnabled: getRoomTypeConfigById(roomTypeConfig, 'kitchen')?.defaultMopping ?? false,
      moppingMinutesPerSqm: getGlobalMoppingMinutesPerSqm(roomTypeConfig),
      pricingOverride: false,
      pricingAdjustmentPercent: getRoomTypeConfigById(roomTypeConfig, 'kitchen')?.pricingAdjustmentPercent ?? 0,
      fixedPricePerVisit: getRoomTypeConfigById(roomTypeConfig, 'kitchen')?.fixedPricePerVisit ?? 0,
    })
  }

  return rooms.map((room) => {
    const type = getRoomTypeConfigById(roomTypeConfig, room.type)
    return { ...room, moppingRateCode: type?.moppingRateCode, moppingMinutesPerSqm: getMoppingRate(roomTypeConfig, type?.moppingRateCode, type?.moppingMinutesPerSqm).minutesPerSqm }
  })
}

function sanitizeSourceLinks(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value).filter(([id, code]) => id.length <= 128 && !['__proto__', 'constructor', 'prototype'].includes(id) && typeof code === 'string' && code.length <= 128).slice(0, 100))
}

function mergeRoomItems(candidate: unknown, inputs: QuoteInputs, roomTypeConfig: QuoteRoomTypeConfig = DEFAULT_QUOTE_ROOM_TYPE_CONFIG): WorkflowRoomItem[] {
  if (!Array.isArray(candidate) || candidate.length === 0) {
    return createSeedRoomItems(inputs, roomTypeConfig)
  }

  const rooms = candidate
    .filter((item) => item && typeof item === 'object')
    .map((item, index) => {
      const source = item as Partial<WorkflowRoomItem>
      const type = typeof source.type === 'string' && Boolean(getRoomTypeConfigById(roomTypeConfig, source.type))
        ? (source.type as WorkflowRoomType)
        : 'other'

      const metrics = {
        ...buildDefaultMetrics(type, roomTypeConfig),
        ...(source.metrics && typeof source.metrics === 'object' ? source.metrics as Record<string, number | boolean> : {}),
      }
      // A generic bathroom is not a male bathroom. Use the dedicated male type
      // when a urinal should be included in the room schedule.
      if (type === 'bathroom') metrics.urinals = 0
      const quoteTasks = Array.isArray(source.quoteTasks) ? source.quoteTasks.filter(task =>
        task && typeof task.id === 'string' && task.id.length <= 128 && typeof task.label === 'string' && task.label.trim() && task.label.length <= 200 &&
        ['fixed', 'area'].includes(task.pricingMode) && typeof task.defaultSelected === 'boolean' &&
        Number.isFinite(task.price) && task.price >= 0 && task.price <= 1000000 &&
        Number.isFinite(task.minutesPerSqm) && task.minutesPerSqm >= 0 && task.minutesPerSqm <= 1000 &&
        ROOM_TASK_CADENCE_OPTIONS.some(option => option.value === task.cadence)
      ).slice(0, 100) : []
      const excludedTaskIds = Array.isArray(source.excludedTaskIds) ? source.excludedTaskIds.filter(id => typeof id === 'string' && id.length <= 128).slice(0, 100) : []
      const roomType = getWorkflowRoomTypeConfig({ ...source, type, quoteTasks, excludedTaskIds } as WorkflowRoomItem, roomTypeConfig)
      const sourceSelections = source.scopeTaskSelections && typeof source.scopeTaskSelections === 'object'
        ? source.scopeTaskSelections
        : {}
      const scopeTaskSelections = roomType
        ? Object.fromEntries(roomType.scopeTasks.map((_, taskIndex) => {
            const taskId = getRoomScopeTaskId(roomType, taskIndex)
            const saved = sourceSelections[taskId]
            const legacyMoppingSelection = !source.moppingRateCode && !roomType.moppingRateCode && isMoppingPricedRoomTask(roomType.scopeTasks[taskIndex] ?? '', getRoomScopeTaskGlobalRateCode(roomType, taskIndex))
              ? (typeof source.moppingEnabled === 'boolean' ? source.moppingEnabled : roomType.defaultMopping)
              : isRoomScopeTaskSelected(roomType, taskIndex)
            return [taskId, typeof saved === 'boolean' ? saved : legacyMoppingSelection]
          }))
        : {}

      return {
        id: typeof source.id === 'string' && source.id.trim() ? source.id : createRoomId('room', index),
        type,
        label: typeof source.label === 'string' && source.label.trim()
          ? source.label
          : getRoomTypeConfigById(roomTypeConfig, type)?.defaultLabel ?? WORKFLOW_ROOM_TYPE_LABELS[type],
        description: typeof source.description === 'string' ? source.description : '',
        quantity: safePositiveInteger(source.quantity, 1),
        size: safePositiveNumber(source.size, 0),
        floor: safePositiveInteger(source.floor, 1),
        metrics,
        customMetricFields: sanitizeCustomMetricFields(source.customMetricFields),
        excludedMetricFieldIds: Array.isArray(source.excludedMetricFieldIds)
          ? source.excludedMetricFieldIds.filter((id): id is string => typeof id === 'string').map((id) => id.slice(0, 64)).slice(0, 30)
          : [],
        taskDefaultPrices: source.taskDefaultPrices && typeof source.taskDefaultPrices === 'object'
          ? Object.fromEntries(Object.entries(source.taskDefaultPrices).filter(([id, value]) => id.length <= 128 && typeof value === 'boolean' && !['__proto__', 'constructor', 'prototype'].includes(id)).slice(0, 100)) : {},
        taskSourceCodes: sanitizeSourceLinks(source.taskSourceCodes),
        fieldSourceIds: sanitizeSourceLinks(source.fieldSourceIds),
        quoteTasks,
        excludedTaskIds,
        scopeTaskSelections,
        scopeTaskQuantities: source.scopeTaskQuantities && typeof source.scopeTaskQuantities === 'object'
          ? Object.fromEntries(Object.entries(source.scopeTaskQuantities).filter(([id, quantity]) =>
              id.length <= 128 && !['__proto__', 'constructor', 'prototype'].includes(id) &&
              Number.isInteger(quantity) && quantity >= 1 && quantity <= 1000).slice(0, 100))
          : {},
        scopeTaskCadences: source.scopeTaskCadences && typeof source.scopeTaskCadences === 'object'
          ? Object.fromEntries(Object.entries(source.scopeTaskCadences).filter(([id, cadence]) =>
              id.length <= 128 && !['__proto__', 'constructor', 'prototype'].includes(id) &&
              ROOM_TASK_CADENCE_OPTIONS.some(option => option.value === cadence)).slice(0, 100))
          : {},
        moppingRateCode: typeof source.moppingRateCode === 'string' && source.moppingRateCode.trim() ? source.moppingRateCode.trim().slice(0, 64) : undefined,
        moppingEnabled: typeof source.moppingEnabled === 'boolean'
          ? source.moppingEnabled
          : getRoomTypeConfigById(roomTypeConfig, type)?.defaultMopping ?? false,
        moppingMinutesPerSqm: getMoppingRate(roomTypeConfig, typeof source.moppingRateCode === 'string' ? source.moppingRateCode.trim().slice(0, 64) : 'mopping', safePositiveNumber(source.moppingMinutesPerSqm, 0)).minutesPerSqm,
        pricingOverride: source.pricingOverride === true,
        pricingAdjustmentPercent: Number.isFinite(Number(source.pricingAdjustmentPercent))
          ? Number(source.pricingAdjustmentPercent)
          : getRoomTypeConfigById(roomTypeConfig, type)?.pricingAdjustmentPercent ?? 0,
        fixedPricePerVisit: Number.isFinite(Number(source.fixedPricePerVisit))
          ? Math.max(0, Number(source.fixedPricePerVisit))
          : getRoomTypeConfigById(roomTypeConfig, type)?.fixedPricePerVisit ?? 0,
      }
    })

  const roomScope = sanitizePublicRoomScope(inputs.roomScope ?? [])
  const mainType = inputs.premisesType === 'medical' ? 'medical_room' : inputs.premisesType === 'warehouse' ? 'warehouse' : 'office'
  const mainAreaLabel = inputs.businessName?.trim() ? `${inputs.businessName.trim()} main area` : 'Main area'
  const isLegacyGenericMain = roomScope.length > 0 && rooms.length > 1 && rooms[0]?.type === mainType && (rooms[0]?.label === mainAreaLabel || rooms[0]?.label === `${inputs.businessName} main area`)

  return isLegacyGenericMain ? rooms.slice(1) : rooms
}

export function createDefaultInspectionReport(inputs: QuoteInputs): InspectionReport {
  return {
    inspectorName: '',
    inspectedAt: '',
    siteContact: inputs.contactName ?? '',
    accessNotes: '',
    parkingNotes: '',
    alarmNotes: '',
    summary: '',
    recommendedFrequency: inputs.frequency,
    recommendedStartDate: inputs.preferredStartDate ?? '',
    exclusions: '',
    riskNotes: '',
    followUpActions: '',
  }
}

export function createDefaultFirmQuoteDraft(
  inputs: QuoteInputs,
  roomTypeConfig: QuoteRoomTypeConfig = DEFAULT_QUOTE_ROOM_TYPE_CONFIG
): FirmQuoteDraft {
  return {
    status: 'draft',
    revisedInputs: JSON.parse(JSON.stringify(inputs)) as QuoteInputs,
    roomItems: createSeedRoomItems(inputs, roomTypeConfig).map(room => selectWorkflowRoomMoppingRate(room, roomTypeConfig, room.moppingRateCode ?? 'mopping')),
    moppingMinutesPerSqm: getGlobalMoppingMinutesPerSqm(roomTypeConfig),
    pricingAdjustmentPercent: 0,
    targetPrice: '',
    finalPerVisit: '',
    scopeSummary: '',
    inclusions: '',
    exclusions: '',
    serviceCommentary: '',
    includeConsumablesCatalogue: false,
  }
}

export function parseInspectionReport(candidate: unknown, inputs: QuoteInputs): InspectionReport {
  const fallback = createDefaultInspectionReport(inputs)

  if (!candidate || typeof candidate !== 'object') {
    return fallback
  }

  const source = candidate as Partial<InspectionReport>

  return {
    inspectorName: typeof source.inspectorName === 'string' ? source.inspectorName : fallback.inspectorName,
    inspectedAt: typeof source.inspectedAt === 'string' ? source.inspectedAt : fallback.inspectedAt,
    siteContact: typeof source.siteContact === 'string' ? source.siteContact : fallback.siteContact,
    accessNotes: typeof source.accessNotes === 'string' ? source.accessNotes : fallback.accessNotes,
    parkingNotes: typeof source.parkingNotes === 'string' ? source.parkingNotes : fallback.parkingNotes,
    alarmNotes: typeof source.alarmNotes === 'string' ? source.alarmNotes : fallback.alarmNotes,
    summary: typeof source.summary === 'string' ? source.summary : fallback.summary,
    recommendedFrequency:
      typeof source.recommendedFrequency === 'string' ? (source.recommendedFrequency as CleaningFrequency) : fallback.recommendedFrequency,
    recommendedStartDate:
      typeof source.recommendedStartDate === 'string' ? source.recommendedStartDate : fallback.recommendedStartDate,
    exclusions: typeof source.exclusions === 'string' ? source.exclusions : fallback.exclusions,
    riskNotes: typeof source.riskNotes === 'string' ? source.riskNotes : fallback.riskNotes,
    followUpActions: typeof source.followUpActions === 'string' ? source.followUpActions : fallback.followUpActions,
  }
}

function mergeQuoteInputs(base: QuoteInputs, candidate: unknown): QuoteInputs {
  if (!candidate || typeof candidate !== 'object') {
    return JSON.parse(JSON.stringify(base)) as QuoteInputs
  }

  const source = candidate as Partial<QuoteInputs>
  return {
    ...base,
    ...source,
    addOns: {
      ...base.addOns,
      ...(source.addOns ?? {}),
    },
  }
}

export function parseFirmQuoteDraft(
  candidate: unknown,
  inputs: QuoteInputs,
  roomTypeConfig: QuoteRoomTypeConfig = DEFAULT_QUOTE_ROOM_TYPE_CONFIG
): FirmQuoteDraft {
  const fallback = createDefaultFirmQuoteDraft(inputs, roomTypeConfig)

  if (!candidate || typeof candidate !== 'object') {
    return fallback
  }

  const source = candidate as Partial<FirmQuoteDraft>

  return {
    status: isFirmQuoteStatus(source.status) ? source.status : fallback.status,
    revisedInputs: mergeQuoteInputs(inputs, source.revisedInputs),
    roomItems: mergeRoomItems(source.roomItems, inputs, roomTypeConfig),
    sectionTitles: Array.isArray(source.sectionTitles) ? source.sectionTitles.filter(section =>
      section && typeof section.id === 'string' && section.id.startsWith('section-') && section.id.length <= 128 &&
      typeof section.label === 'string' && section.label.length <= 200 &&
      (section.beforeRoomId === null || (typeof section.beforeRoomId === 'string' && section.beforeRoomId.length <= 128))
    ).slice(0, 100) : [],
    moppingMinutesPerSqm: getGlobalMoppingMinutesPerSqm(roomTypeConfig),
    pricingAdjustmentPercent:
      typeof source.pricingAdjustmentPercent === 'number' && Number.isFinite(source.pricingAdjustmentPercent)
        ? source.pricingAdjustmentPercent
        : fallback.pricingAdjustmentPercent,
    targetPrice: typeof source.targetPrice === 'string' ? source.targetPrice : fallback.targetPrice,
    finalPerVisit: typeof source.finalPerVisit === 'string' ? source.finalPerVisit : fallback.finalPerVisit,
    scopeSummary: typeof source.scopeSummary === 'string' ? source.scopeSummary : fallback.scopeSummary,
    inclusions: typeof source.inclusions === 'string' ? source.inclusions : fallback.inclusions,
    exclusions: typeof source.exclusions === 'string' ? source.exclusions : fallback.exclusions,
    serviceCommentary: typeof source.serviceCommentary === 'string' ? source.serviceCommentary : fallback.serviceCommentary,
    includeConsumablesCatalogue: source.includeConsumablesCatalogue === true,
    ...(isMachineClean(source.machineClean) ? { machineClean: {
      method: source.machineClean.method,
      sqm: source.machineClean.sqm,
      ...(source.machineClean.area?.trim() ? { area: source.machineClean.area.trim() } : {}),
    } } : {}),
    ...(parseCleaningMultipliers(source.cleaningMultipliers) ? { cleaningMultipliers: parseCleaningMultipliers(source.cleaningMultipliers) } : {}),
  }
}

function roundCurrency(amount: number) {
  return Math.round(amount * 100) / 100
}

export function hasSelectedPricedAreaTask(
  room: WorkflowRoomItem,
  roomTypeConfig: QuoteRoomTypeConfig = DEFAULT_QUOTE_ROOM_TYPE_CONFIG
) {
  const roomType = getWorkflowRoomTypeConfig(room, roomTypeConfig)
  return roomType?.scopeTasks.some((task, taskIndex) => (
    getRoomScopeTaskPricingMode(roomType, taskIndex) === 'area'
    && getRoomScopeTaskMinutesPerSqm(roomType, taskIndex) > 0
    && isRoomScopeTaskSelected(roomType, taskIndex, getWorkflowRoomTaskSelections(room))
  )) ?? false
}

function getRoomGenericLabourArea(room: WorkflowRoomItem, roomTypeConfig: QuoteRoomTypeConfig) {
  if (hasSelectedPricedAreaTask(room, roomTypeConfig)) return 0
  return Math.max(0, room.size) * Math.max(0, room.quantity)
}

function getRoomGenericLabourAllocations(draft: FirmQuoteDraft, roomTypeConfig: QuoteRoomTypeConfig) {
  return new Map(draft.roomItems.map((room) => [
    room.id,
    getRoomGenericLabourArea(room, roomTypeConfig),
  ]))
}

export function deriveQuoteInputsFromRooms(
  draft: FirmQuoteDraft,
  roomTypeConfig: QuoteRoomTypeConfig = DEFAULT_QUOTE_ROOM_TYPE_CONFIG
) {
  const floorAreaFromRooms = draft.roomItems.reduce(
    (sum, room) => sum + Math.max(0, room.size) * Math.max(0, room.quantity),
    0
  )
  const bathrooms = draft.roomItems
    .filter((room) => room.type === 'bathroom' || room.type === 'female_bathroom' || room.type === 'male_bathroom' || room.type === 'accessible_bathroom')
    .reduce((sum, room) => sum + room.quantity, 0)
  const kitchens = draft.roomItems
    .filter((room) => room.type === 'kitchen' || room.type === 'breakout')
    .reduce((sum, room) => sum + room.quantity, 0)
  const floors = draft.roomItems.reduce((max, room) => Math.max(max, room.floor), 1)

  return {
    ...draft.revisedInputs,
    // The client-entered total is a reference for the later site inspection.
    // Keep the complete area for time estimates and area-based add-ons. The pricing
    // preview separately removes generic labour for explicitly priced floor tasks.
    floorArea: floorAreaFromRooms > 0 ? roundCurrency(floorAreaFromRooms) : 0,
    floors: floors > 0 ? floors : draft.revisedInputs.floors,
    addOns: {
      ...draft.revisedInputs.addOns,
      bathrooms,
      kitchens,
    },
  }
}

function getDetailedPricingInputs(
  draft: FirmQuoteDraft,
  roomTypeConfig: QuoteRoomTypeConfig
) {
  const inputs = deriveQuoteInputsFromRooms(draft, roomTypeConfig)
  return {
    ...inputs,
    addOns: {
      ...inputs.addOns,
      // These broad intake allowances are replaced by the selected room tasks.
      bathrooms: 0,
      kitchens: 0,
    },
  }
}

export function getRoomAreaAllocationTotal(
  draft: FirmQuoteDraft,
  roomTypeConfig: QuoteRoomTypeConfig = DEFAULT_QUOTE_ROOM_TYPE_CONFIG
) {
  return roundCurrency(draft.roomItems.reduce((sum, room) => sum + Math.max(0, room.size) * Math.max(0, room.quantity), 0))
}

export function getRoomAreaAllocations(
  draft: FirmQuoteDraft,
  roomTypeConfig: QuoteRoomTypeConfig = DEFAULT_QUOTE_ROOM_TYPE_CONFIG
) {
  const rawTotal = getRoomAreaAllocationTotal(draft, roomTypeConfig)

  return new Map(draft.roomItems.map((room) => [
    room.id,
    rawTotal > 0
      ? Math.max(0, room.size) * Math.max(0, room.quantity)
      : Math.max(0, room.quantity),
  ]))
}

export function getRoomMetricExtraTotal(draft: FirmQuoteDraft, roomTypeConfig: QuoteRoomTypeConfig) {
  const frequency = draft.revisedInputs?.frequency ?? 'weekly'
  return draft.roomItems.reduce((sum, room) => {
    const fields = getWorkflowRoomMetricFields(room, roomTypeConfig)
    if (!fields.length) return sum

    return sum + fields.reduce(
      (fieldSum, field) => fieldSum + getRoomMetricFieldExtra(room, field, frequency),
      0
    )
  }, 0)
}

/** Per-clean task contribution before any quote-wide percentage adjustment. */
export function getRoomTaskQuantity(room: WorkflowRoomItem, taskId: string) {
  const quantity = room.scopeTaskQuantities?.[taskId]
  return typeof quantity === 'number' && Number.isInteger(quantity) && quantity >= 1 && quantity <= 1000 ? quantity : 1
}

export function getRoomTaskContribution(
  room: WorkflowRoomItem,
  roomType: RoomTypeConfig,
  taskIndex: number,
  frequency: CleaningFrequency,
  hourlyRate: number,
  allocatedArea: number
) {
  if (!isRoomScopeTaskSelected(roomType, taskIndex, getWorkflowRoomTaskSelections(room))) return 0
  const factor = getRoomTaskAmortizationFactor(getRoomScopeTaskCadence(roomType, taskIndex), frequency)
  const rate = getRoomScopeTaskEffectiveRate(roomType, taskIndex, hourlyRate)
  const units = getRoomScopeTaskPricingMode(roomType, taskIndex) === 'area'
    ? getRoomScopeTaskId(roomType, taskIndex) === `${room.type}-mopping-selected`
      ? Math.max(0, room.size) * Math.max(0, room.quantity)
      : allocatedArea
    : Math.max(0, room.quantity)
  return rate * units * factor * getRoomTaskQuantity(room, getRoomScopeTaskId(roomType, taskIndex))
}

/** Separate mopping contribution, or null when legacy combined task pricing cannot be split. */
export function getRoomMoppingContribution(
  room: WorkflowRoomItem,
  draft: FirmQuoteDraft,
  pricingConfig: QuotePricingConfig,
  roomTypeConfig: QuoteRoomTypeConfig
): number | null {
  if (!room.moppingEnabled) return 0
  const roomType = getWorkflowRoomTypeConfig(room, roomTypeConfig)
  if (!roomType || !(room.moppingRateCode || roomType.moppingRateCode)) return null
  const index = roomType.scopeTasks.findIndex((_task, taskIndex) => getRoomScopeTaskId(roomType, taskIndex) === `${room.type}-mopping-selected`)
  if (index < 0) return null
  return getRoomTaskContribution(room, roomType, index, draft.revisedInputs.frequency,
    pricingConfig.settings.hourlyRate, Math.max(0, room.size) * Math.max(0, room.quantity)) *
    (1 + (draft.pricingAdjustmentPercent || 0) / 100) * getCleaningSubtotalMultiplier(draft)
}

export function getRoomScheduledTaskExtraTotal(
  draft: FirmQuoteDraft,
  roomTypeConfig: QuoteRoomTypeConfig,
  hourlyRate = 50
) {
  const frequency = draft.revisedInputs?.frequency ?? 'weekly'
  const roomAreas = getRoomAreaAllocations(draft, roomTypeConfig)
  return roundCurrency(draft.roomItems.reduce((total, room) => {
    const roomType = getWorkflowRoomTypeConfig(room, roomTypeConfig)
    if (!roomType) return total
    const perRoom = roomType.scopeTasks.reduce((taskTotal, _task, taskIndex) =>
      taskTotal + getRoomTaskContribution(room, roomType, taskIndex, frequency, hourlyRate, roomAreas.get(room.id) ?? 0), 0)
    return total + perRoom
  }, 0))
}

export function getRoomMoppingExtraTotal(
  draft: FirmQuoteDraft,
  pricingConfig: QuotePricingConfig,
  roomTypeConfig: QuoteRoomTypeConfig
) {
  const roomAreas = getRoomAreaAllocations(draft, roomTypeConfig)
  return draft.roomItems.reduce((sum, room) => {
    const roomType = getWorkflowRoomTypeConfig(room, roomTypeConfig)
    const roomArea = roomAreas.get(room.id) ?? 0
    if (room.moppingRateCode || roomType?.moppingRateCode) return sum
    if (!room.moppingEnabled || !roomType?.tracksSize || roomArea <= 0 || room.quantity <= 0) {
      return sum
    }
    const usesConfiguredAreaRate = roomType.scopeTasks.some((task, taskIndex) => (
      isMoppingPricedRoomTask(task, getRoomScopeTaskGlobalRateCode(roomType, taskIndex))
      && isRoomScopeTaskSelected(roomType, taskIndex, getWorkflowRoomTaskSelections(room))
      && getRoomScopeTaskMinutesPerSqm(roomType, taskIndex) > 0
    ))
    if (usesConfiguredAreaRate) return sum

    const minutesPerSqm = getGlobalMoppingMinutesPerSqm(roomTypeConfig)
    const roomMinutes = roomArea * minutesPerSqm
    const roomCost = (roomMinutes / 60) * pricingConfig.settings.hourlyRate
    const cadenceFactor = getRoomTaskAmortizationFactor(roomType.moppingCadence ?? 'every_clean', draft.revisedInputs.frequency)
    return sum + roomCost * cadenceFactor
  }, 0)
}

function getRoomPricingRule(room: WorkflowRoomItem, roomTypeConfig: QuoteRoomTypeConfig) {
  const roomType = getWorkflowRoomTypeConfig(room, roomTypeConfig)
  const usesTaskBasedAreaPricing = hasSelectedPricedAreaTask(room, roomTypeConfig)
  return {
    adjustmentPercent: room.pricingOverride
      ? Number.isFinite(Number(room.pricingAdjustmentPercent)) ? Number(room.pricingAdjustmentPercent) : 0
      : roomType?.pricingAdjustmentPercent ?? 0,
    fixedPricePerVisit: room.pricingOverride
      ? Number.isFinite(Number(room.fixedPricePerVisit)) ? Math.max(0, Number(room.fixedPricePerVisit)) : 0
      : usesTaskBasedAreaPricing && roomType?.applyFixedPriceWithAreaTasks !== true
        ? 0
        : roomType?.fixedPricePerVisit ?? 0,
  }
}

export function getRoomPricingExtraTotal(
  draft: FirmQuoteDraft,
  calculated: QuoteResult,
  roomTypeConfig: QuoteRoomTypeConfig
) {
  const roomAreas = getRoomAreaAllocations(draft, roomTypeConfig)
  const genericLabourAreas = getRoomGenericLabourAllocations(draft, roomTypeConfig)
  const totalRoomArea = [...roomAreas.values()].reduce((sum, roomArea) => sum + roomArea, 0)
  const totalRoomQuantity = draft.roomItems.reduce((sum, room) => sum + Math.max(0, room.quantity), 0)

  return draft.roomItems.reduce(
    (totals, room) => {
      const rule = getRoomPricingRule(room, roomTypeConfig)
      const roomArea = genericLabourAreas.get(room.id) ?? 0
      const roomShare = totalRoomArea > 0
        ? roomArea / totalRoomArea
        : totalRoomQuantity > 0 && !hasSelectedPricedAreaTask(room, roomTypeConfig)
          ? Math.max(0, room.quantity) / totalRoomQuantity
          : 0
      const roomFixed = rule.fixedPricePerVisit * Math.max(0, room.quantity)
      const roomPercentLow = calculated.baseLow * roomShare * (rule.adjustmentPercent / 100)
      const roomPercentHigh = calculated.baseHigh * roomShare * (rule.adjustmentPercent / 100)

      return {
        low: totals.low + roomPercentLow + roomFixed,
        high: totals.high + roomPercentHigh + roomFixed,
      }
    },
    { low: 0, high: 0 }
  )
}

export type RoomPricingBreakdown = Record<string, { low: number; high: number }>

export function getRoomPricingBreakdown(
  draft: FirmQuoteDraft,
  pricingConfig: QuotePricingConfig,
  roomTypeConfig: QuoteRoomTypeConfig = DEFAULT_QUOTE_ROOM_TYPE_CONFIG
): RoomPricingBreakdown {
  const calculated = calculateWorkflowBase(draft, pricingConfig, roomTypeConfig)
  const roomAreas = getRoomAreaAllocations(draft, roomTypeConfig)
  const genericLabourAreas = getRoomGenericLabourAllocations(draft, roomTypeConfig)
  const totalRoomArea = [...roomAreas.values()].reduce((sum, roomArea) => sum + roomArea, 0)
  const totalRoomQuantity = draft.roomItems.reduce((sum, room) => sum + Math.max(0, room.quantity), 0)
  const factor = 1 + (draft.pricingAdjustmentPercent || 0) / 100

  return Object.fromEntries(draft.roomItems.map((room) => {
    const roomType = getWorkflowRoomTypeConfig(room, roomTypeConfig)
    const roomArea = roomAreas.get(room.id) ?? 0
    const genericLabourArea = genericLabourAreas.get(room.id) ?? 0
    const roomShare = totalRoomArea > 0
      ? genericLabourArea / totalRoomArea
      : totalRoomQuantity > 0 && !hasSelectedPricedAreaTask(room, roomTypeConfig)
        ? Math.max(0, room.quantity) / totalRoomQuantity
        : 0
    const rule = getRoomPricingRule(room, roomTypeConfig)
    const roomMetricExtra = getWorkflowRoomMetricFields(room, roomTypeConfig).reduce(
      (sum, field) => sum + getRoomMetricFieldExtra(room, field, draft.revisedInputs.frequency),
      0
    )
    const roomScheduledTaskExtra = roomType
      ? roomType.scopeTasks.reduce((sum, _task, taskIndex) => sum + getRoomTaskContribution(
          room, roomType, taskIndex, draft.revisedInputs.frequency, pricingConfig.settings.hourlyRate, roomArea
        ), 0)
      : 0
    const usesConfiguredMoppingAreaRate = roomType?.scopeTasks.some((task, taskIndex) => (
      isMoppingPricedRoomTask(task, getRoomScopeTaskGlobalRateCode(roomType, taskIndex))
      && isRoomScopeTaskSelected(roomType, taskIndex, getWorkflowRoomTaskSelections(room))
      && getRoomScopeTaskMinutesPerSqm(roomType, taskIndex) > 0
    ))
    const roomMoppingExtra = !room.moppingRateCode && !roomType?.moppingRateCode && room.moppingEnabled && roomType?.tracksSize && !usesConfiguredMoppingAreaRate
      ? (roomArea * getGlobalMoppingMinutesPerSqm(roomTypeConfig) / 60) * pricingConfig.settings.hourlyRate *
        getRoomTaskAmortizationFactor(roomType.moppingCadence ?? 'every_clean', draft.revisedInputs.frequency)
      : 0
    const roomAdjustmentLow = calculated.baseLow * roomShare * (rule.adjustmentPercent / 100)
    const roomAdjustmentHigh = calculated.baseHigh * roomShare * (rule.adjustmentPercent / 100)
    const roomFixed = rule.fixedPricePerVisit * Math.max(0, room.quantity)

    return [room.id, {
      // Allocate base labour to rooms; add only charges that belong to this room.
      // Global add-ons and minimum call-out remain in the overall working range.
      low: roundCurrency((calculated.baseLow * roomShare + roomAdjustmentLow + roomFixed + roomMetricExtra + roomScheduledTaskExtra + roomMoppingExtra) * getCleaningSubtotalMultiplier(draft) * factor),
      high: roundCurrency((calculated.baseHigh * roomShare + roomAdjustmentHigh + roomFixed + roomMetricExtra + roomScheduledTaskExtra + roomMoppingExtra) * getCleaningSubtotalMultiplier(draft) * factor),
    }]
  }))
}

export function buildFirmQuotePreview(
  draft: FirmQuoteDraft,
  pricingConfig: QuotePricingConfig,
  roomTypeConfig: QuoteRoomTypeConfig = DEFAULT_QUOTE_ROOM_TYPE_CONFIG
): FirmQuotePreview {
  const calculated = calculateWorkflowBase(draft, pricingConfig, roomTypeConfig)
  const roomFieldExtra = getRoomMetricExtraTotal(draft, roomTypeConfig)
  const scheduledTaskExtra = getRoomScheduledTaskExtraTotal(draft, roomTypeConfig, pricingConfig.settings.hourlyRate)
  const moppingExtra = getRoomMoppingExtraTotal(draft, pricingConfig, roomTypeConfig)
  const roomPricingExtra = getRoomPricingExtraTotal(draft, calculated, roomTypeConfig)
  const factor = 1 + (draft.pricingAdjustmentPercent || 0) / 100
  const rangeLow = calculated.isSpringClean ? pricingConfig.settings.springCleanLow : pricingConfig.settings.rangeLow
  const rangeHigh = calculated.isSpringClean ? pricingConfig.settings.springCleanHigh : pricingConfig.settings.rangeHigh
  const roomAreas = getRoomAreaAllocations(draft, roomTypeConfig)
  const totalRoomArea = [...roomAreas.values()].reduce((sum, area) => sum + area, 0)
  const genericLabourArea = draft.roomItems.reduce(
    (sum, room) => sum + getRoomGenericLabourArea(room, roomTypeConfig),
    0
  )
  const genericLabourFactor = totalRoomArea > 0 ? genericLabourArea / totalRoomArea : 1
  const baseLabourAdjusted = calculated.breakdown.baseLabour *
    calculated.breakdown.premisesMultiplier *
    calculated.breakdown.floorsMultiplier *
    calculated.breakdown.timeMultiplier *
    calculated.breakdown.frequencyMultiplier *
    calculated.breakdown.cityMultiplier *
    genericLabourFactor
  const subtotalLow = roundCurrency(
    (baseLabourAdjusted + calculated.addOnsTotal) * rangeLow + roomFieldExtra + scheduledTaskExtra + moppingExtra + roomPricingExtra.low
  )
  const subtotalHigh = roundCurrency(
    (baseLabourAdjusted + calculated.addOnsTotal) * rangeHigh + roomFieldExtra + scheduledTaskExtra + moppingExtra + roomPricingExtra.high
  )
  const snapshot = parseCleaningMultipliers(draft.cleaningMultipliers)
  const multiplier = getCleaningSubtotalMultiplier(draft)
  const suppliesLow = calculated.breakdown.addOnsDetail.consumablesTotal * rangeLow
  const suppliesHigh = calculated.breakdown.addOnsDetail.consumablesTotal * rangeHigh
  const cleaningLow = subtotalLow - suppliesLow
  const cleaningHigh = subtotalHigh - suppliesHigh
  const rawLow = snapshot ? roundCurrency(cleaningLow * multiplier + suppliesLow) : subtotalLow
  const rawHigh = snapshot ? roundCurrency(cleaningHigh * multiplier + suppliesHigh) : subtotalHigh
  // Assess the complete job against the minimum only after every charge is included.
  const calculatedLow = roundCurrency(rawLow * factor)
  const calculatedHigh = roundCurrency(rawHigh * factor)
  const frequencyAdjustedMinimum = pricingConfig.settings.minimumInvoice * (snapshot?.frequencyFactor ?? calculated.breakdown.frequencyMultiplier)
  const adjustedLow = roundCurrency(Math.max(frequencyAdjustedMinimum, calculatedLow))
  const adjustedHigh = roundCurrency(Math.max(frequencyAdjustedMinimum, calculatedHigh))
  const finalPerVisit = Number(draft.finalPerVisit)
  const targetPrice = Number(draft.targetPrice)

  return {
    multiplierLabourBefore: roundCurrency(calculated.breakdown.baseLabour * genericLabourFactor),
    multiplierLabourAfter: roundCurrency(baseLabourAdjusted * multiplier),
    ...(snapshot ? { cleaningMultiplierBreakdown: { beforeLow: roundCurrency(cleaningLow), beforeHigh: roundCurrency(cleaningHigh), afterLow: roundCurrency(cleaningLow * multiplier), afterHigh: roundCurrency(cleaningHigh * multiplier), building: snapshot.building, frequency: snapshot.frequencyFactor } } : {}),
    calculated: {
      ...calculated,
      addOnsTotal: roundCurrency(calculated.addOnsTotal + roomFieldExtra + scheduledTaskExtra + moppingExtra),
      totalLow: roundCurrency(calculated.totalLow + roomFieldExtra + scheduledTaskExtra + moppingExtra),
      totalHigh: roundCurrency(calculated.totalHigh + roomFieldExtra + scheduledTaskExtra + moppingExtra),
      perVisitLow: roundCurrency(calculated.perVisitLow + roomFieldExtra + scheduledTaskExtra + moppingExtra),
      perVisitHigh: roundCurrency(calculated.perVisitHigh + roomFieldExtra + scheduledTaskExtra + moppingExtra),
      ...(snapshot ? { totalLow: adjustedLow, totalHigh: adjustedHigh, perVisitLow: adjustedLow, perVisitHigh: adjustedHigh,
        addOnsTotal: roundCurrency(calculated.breakdown.addOnsDetail.consumablesTotal + (calculated.addOnsTotal - calculated.breakdown.addOnsDetail.consumablesTotal + roomFieldExtra + scheduledTaskExtra + moppingExtra) * multiplier) } : {}),
    },
    calculatedLow,
    calculatedHigh,
    adjustedLow,
    adjustedHigh,
    roomFieldExtraTotal: roundCurrency(roomFieldExtra * multiplier),
    scheduledTaskExtraTotal: roundCurrency(scheduledTaskExtra * multiplier),
    moppingExtraTotal: roundCurrency(moppingExtra * multiplier),
    roomPricingExtraLow: roundCurrency(roomPricingExtra.low * multiplier),
    roomPricingExtraHigh: roundCurrency(roomPricingExtra.high * multiplier),
    suggestedPrice: Number.isFinite(finalPerVisit) && finalPerVisit > 0
      ? finalPerVisit
      : Number.isFinite(targetPrice) && targetPrice > 0
        ? targetPrice
        : null,
  }
}

export function getFirmQuoteDisplayPrice(
  draft: FirmQuoteDraft,
  pricingPreview: Pick<FirmQuotePreview, 'adjustedLow' | 'adjustedHigh'>
): FirmQuoteDisplayPrice {
  const finalPerVisit = Number(draft.finalPerVisit)
  if (Number.isFinite(finalPerVisit) && finalPerVisit > 0) {
    return { low: finalPerVisit, high: finalPerVisit, isFirm: true }
  }

  const targetPrice = Number(draft.targetPrice)
  if (Number.isFinite(targetPrice) && targetPrice > 0) {
    return { low: targetPrice, high: targetPrice, isFirm: true }
  }

  return {
    low: pricingPreview.adjustedLow,
    high: pricingPreview.adjustedHigh,
    isFirm: false,
  }
}

export function applyFirmQuoteDisplayPrice(result: QuoteResult, price: FirmQuoteDisplayPrice): QuoteResult {
  return {
    ...result,
    perVisitLow: price.low,
    perVisitHigh: price.high,
    totalLow: price.low,
    totalHigh: price.high,
  }
}
