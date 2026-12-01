import { loadDeepCleanReservations } from './deepCleanCalendar'
import { validOneOffWindow } from './oneOffAvailability'
import { getBookingEventWindow, getCityTimeZone, getDateTimeInTimeZone } from '@/lib/calendarInvite'
import { getAdminSupabase } from '@/lib/supabase'
import type { BookingInputs } from '@/lib/types'
import type {
  AvailabilityConfig,
  AvailabilityAssignee,
  OneOffAvailabilityBlock,
  ServiceZone,
  WeeklyAvailabilitySlot,
  Weekday,
} from '@/lib/availability'
import { getAssigneeServiceZones } from '@/lib/availability'
import { bookingBelongsToAvailabilityAssignee } from '@/lib/availabilityLinkage'
import { getPublicHolidayPeriods, type PublicHolidayPeriod } from '@/lib/publicHolidays'

export type AgentCalendarEvent = {
  id: string
  kind: 'booking' | 'sale_inspection' | 'availability' | 'blockout' | 'public_holiday'
  opportunityId?: string
  saleId?: string
  bookingRef?: string
  deepCleanRequestId?: string
  title: string
  startsAt: string
  endsAt: string
  subtitle?: string
  description?: string
  location?: string
  allDay?: boolean
  details?: Array<{ label: string; value: string }>
}

type BookingCalendarRow = {
  opportunity_id?: string | null
  booking_ref: string
  status: string
  inspection_status?: string | null
  assigned_operator_id?: string | null
  created_at?: string | null
  inputs?: BookingInputs
}

type ContractSaleInspectionCalendarRow = {
  id: string
  opportunity_id?: string | null
  sale_id: string
  status: string
  starts_at: string
  duration_minutes: number
  location_snapshot?: string | null
  client_name_snapshot?: string | null
  cleaner_name_snapshot?: string | null
  notes?: string | null
}

const DAY_INDEX: Record<Weekday, number> = {
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
  sunday: 0,
}

function startOfCalendarDay(value: Date) {
  const next = new Date(value)
  next.setUTCHours(0, 0, 0, 0)
  return next
}

function addCalendarDays(value: Date, days: number) {
  const next = new Date(value)
  next.setUTCDate(next.getUTCDate() + days)
  return next
}

function toIso(value: Date) {
  return value.toISOString()
}

function dateStringInTimeZone(value: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(value)
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

function localDateTimeToIso(date: Date, time: string, timeZone: string) {
  const dateString = [date.getUTCFullYear(), String(date.getUTCMonth() + 1).padStart(2, '0'), String(date.getUTCDate()).padStart(2, '0')].join('-')
  return getDateTimeInTimeZone(dateString, time, timeZone).toISOString()
}

function formatZoneNames(zoneIds: string[], zones: ServiceZone[]) {
  const zoneMap = new Map(zones.map((zone) => [zone.id, zone.name]))
  return zoneIds
    .map((zoneId) => zoneMap.get(zoneId))
    .filter(Boolean)
    .join(', ')
}

function getNextDateForWeekday(rangeStart: Date, weekday: Weekday) {
  const targetDay = DAY_INDEX[weekday]
  const current = startOfCalendarDay(rangeStart)
  const diff = (targetDay - current.getUTCDay() + 7) % 7
  return addCalendarDays(current, diff)
}

function buildAvailabilityEvents(
  slots: WeeklyAvailabilitySlot[],
  zones: ServiceZone[],
  city: AvailabilityAssignee['city'],
  rangeStart: Date,
  rangeEnd: Date
): AgentCalendarEvent[] {
  const events: AgentCalendarEvent[] = []
  const timeZone = getCityTimeZone(city)

  for (const slot of slots) {
    if (slot.date !== undefined && !validOneOffWindow(slot)) continue
    let occurrence = slot.date ? new Date(`${slot.date}T00:00:00Z`) : getNextDateForWeekday(rangeStart, slot.day)
    if (occurrence < startOfCalendarDay(rangeStart)) continue

    while (occurrence <= rangeEnd) {
      const startsAt = localDateTimeToIso(occurrence, slot.startTime, timeZone)
      const endsAt = localDateTimeToIso(occurrence, slot.endTime, timeZone)

      events.push({
        id: slot.date ? `one-off-availability-${slot.id}` : `availability-${slot.id}-${startsAt}`,
        kind: 'availability',
        title: slot.label || 'Available inspection window',
        startsAt,
        endsAt,
        subtitle: formatZoneNames(slot.zoneIds, zones) || 'No zones assigned',
        description: slot.notes || (slot.date ? 'One-off inspection availability window.' : 'Recurring inspection availability window.'),
      })

      if (slot.date) break
      occurrence = addCalendarDays(occurrence, 7)
    }
  }

  return events
}

function buildBlockEvents(
  blocks: OneOffAvailabilityBlock[],
  rangeStart: Date,
  rangeEnd: Date
): AgentCalendarEvent[] {
  return blocks
    .filter((block) => {
      if (!block.active || !block.startsAt || !block.endsAt) return false
      const startsAt = new Date(block.startsAt)
      const endsAt = new Date(block.endsAt)
      if (Number.isNaN(startsAt.getTime()) || Number.isNaN(endsAt.getTime())) return false
      return endsAt >= rangeStart && startsAt <= rangeEnd
    })
    .map((block) => ({
      id: `blockout-${block.id}`,
      kind: 'blockout',
      title: block.label || 'Unavailable',
      startsAt: block.startsAt,
      endsAt: block.endsAt,
      description: 'Manual block-out added by the agent or admin.',
    }))
}

export function buildPublicHolidayEvents(holidays: PublicHolidayPeriod[]): AgentCalendarEvent[] {
  return holidays.map((holiday) => ({
    id: `public-holiday-${holiday.id}`,
    kind: 'public_holiday',
    title: holiday.name,
    startsAt: holiday.startsAt,
    endsAt: holiday.endsAt,
    allDay: holiday.allDay,
    subtitle: `${holiday.stateCode} public holiday`,
    description: `Standard inspection availability is blocked for ${holiday.name}.`,
  }))
}

export function excludePublicHolidaysFromAvailability(
  events: AgentCalendarEvent[],
  holidays: PublicHolidayPeriod[],
): AgentCalendarEvent[] {
  return events.flatMap((event) => {
    if (event.kind !== 'availability') return [event]
    const originalStart = new Date(event.startsAt).getTime()
    const originalEnd = new Date(event.endsAt).getTime()
    let segments = [{ start: originalStart, end: originalEnd }]
    for (const holiday of holidays) {
      const holidayStart = new Date(holiday.startsAt).getTime()
      const holidayEnd = new Date(holiday.endsAt).getTime()
      segments = segments.flatMap((segment) => {
        if (holidayEnd <= segment.start || holidayStart >= segment.end) return [segment]
        return [
          ...(holidayStart > segment.start ? [{ start: segment.start, end: holidayStart }] : []),
          ...(holidayEnd < segment.end ? [{ start: holidayEnd, end: segment.end }] : []),
        ]
      })
    }
    return segments.filter((segment) => segment.end > segment.start).map((segment, index) => ({
      ...event,
      id: segment.start === originalStart && segment.end === originalEnd
        ? event.id
        : `${event.id}-holiday-segment-${index + 1}`,
      startsAt: new Date(segment.start).toISOString(),
      endsAt: new Date(segment.end).toISOString(),
    }))
  })
}

function bookingInspectionLabel(booking: BookingCalendarRow): string {
  // Booking status tracks the wider job; a confirmed inspection can still
  // belong to a pending booking. Match the appointment's confirmation source.
  if (booking.inspection_status === 'cancelled' || booking.status === 'cancelled') return 'Cancelled inspection'
  if (booking.inspection_status === 'completed') return 'Completed inspection'
  const source = booking.inputs?.inspectionBookingSource
  if (source === 'partner_request') return 'Awaiting approval'
  if (source === 'partner' || source === 'crm_manual') return 'Confirmed inspection'
  return booking.status === 'pending' ? 'Awaiting confirmation' : booking.status.replace(/_/g, ' ')
}

export function buildBookingEvents(
  bookings: BookingCalendarRow[],
  rangeStart: Date,
  rangeEnd: Date
): AgentCalendarEvent[] {
  return bookings
    .map((booking) => {
      const inputs = booking.inputs
      if (!inputs?.preferredStartDate) return null

      const { start, end } = getBookingEventWindow(inputs)
      if (end < rangeStart || start > rangeEnd) return null
      const location = [inputs.address, inputs.suburb, inputs.postcode].filter(Boolean).join(', ')
      const details = [
        inputs.suburb ? { label: 'Suburb', value: inputs.suburb } : null,
        inputs.businessName ? { label: 'Company', value: inputs.businessName } : null,
        inputs.contactName ? { label: 'Contact', value: inputs.contactName } : null,
        location ? { label: 'Address', value: location } : null,
        inputs.email ? { label: 'Email', value: inputs.email } : null,
        inputs.phone ? { label: 'Phone', value: inputs.phone } : null,
        inputs.notes ? { label: 'Notes', value: inputs.notes } : null,
      ].filter(Boolean) as Array<{ label: string; value: string }>

      return {
        id: `booking-${booking.booking_ref}`,
        kind: 'booking' as const,
        bookingRef: booking.booking_ref,
        opportunityId: booking.opportunity_id || undefined,
        title: inputs.suburb || inputs.businessName || 'Inspection appointment',
        startsAt: toIso(start),
        endsAt: toIso(end),
        subtitle: bookingInspectionLabel(booking),
        description: details.map((item) => `${item.label}: ${item.value}`).join('\n'),
        location,
        details,
      }
    })
    .filter(Boolean) as AgentCalendarEvent[]
}

export function buildContractSaleInspectionEvents(
  inspections: ContractSaleInspectionCalendarRow[],
  rangeStart: Date,
  rangeEnd: Date,
): AgentCalendarEvent[] {
  return inspections.flatMap((inspection) => {
    const startsAt = new Date(inspection.starts_at)
    const durationMinutes = Number(inspection.duration_minutes)
    if (Number.isNaN(startsAt.getTime()) || !Number.isFinite(durationMinutes) || durationMinutes <= 0) return []
    const endsAt = new Date(startsAt.getTime() + durationMinutes * 60_000)
    if (endsAt < rangeStart || startsAt > rangeEnd) return []
    const clientName = String(inspection.client_name_snapshot ?? '').trim()
    const cleanerName = String(inspection.cleaner_name_snapshot ?? '').trim()
    const location = String(inspection.location_snapshot ?? '').trim()
    const notes = String(inspection.notes ?? '').trim()
    const details = [
      clientName ? { label: 'Client', value: clientName } : null,
      cleanerName ? { label: 'Cleaner', value: cleanerName } : null,
      location ? { label: 'Location', value: location } : null,
      notes ? { label: 'Notes', value: notes } : null,
    ].filter(Boolean) as Array<{ label: string; value: string }>

    return [{
      id: `sale-inspection-${inspection.id}`,
      kind: 'sale_inspection' as const,
      saleId: inspection.sale_id,
      opportunityId: inspection.opportunity_id || undefined,
      title: clientName || 'Product sale inspection',
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
      subtitle: inspection.status.replace(/_/g, ' '),
      description: details.map((item) => `${item.label}: ${item.value}`).join('\n'),
      location,
      details,
    }]
  })
}

export async function getAgentBookingsForCalendar(config: AvailabilityConfig, assignee: AvailabilityAssignee) {
  const db = getAdminSupabase()
  const { data, error } = await db
    .from('bookings')
    .select('booking_ref, opportunity_id, status, inspection_status, created_at, inputs, assigned_operator_id')
    .in('status', ['pending', 'confirmed', 'in_progress'])
    .order('created_at', { ascending: false })
    .limit(200)

  if (error) {
    console.error('[availabilityCalendar] bookings load failed:', error)
    return []
  }

  const serviceZones = getAssigneeServiceZones(config, assignee.id)
  return (data ?? []).filter((booking) => (
    bookingBelongsToAvailabilityAssignee(booking, assignee, serviceZones)
  )) as BookingCalendarRow[]
}

async function getAgentContractSaleInspectionsForCalendar(assignee: AvailabilityAssignee) {
  const db = getAdminSupabase()
  const { data: staffRows, error: staffError } = await db
    .from('admin_staff_accounts')
    .select('id')
    .eq('availability_assignee_id', assignee.id)
    .eq('active', true)
    .limit(10)

  if (staffError) {
    console.error('[availabilityCalendar] inspection staff linkage load failed:', staffError)
    return []
  }
  const staffIds = (staffRows ?? []).map((staff) => String(staff.id)).filter(Boolean)
  if (!staffIds.length) return []

  const { data, error } = await db
    .from('contract_sale_inspections')
    .select('id, sale_id, status, starts_at, duration_minutes, location_snapshot, client_name_snapshot, cleaner_name_snapshot, notes')
    .in('scheduled_by_staff_id', staffIds)
    .in('status', ['scheduled', 'completed'])
    .order('starts_at', { ascending: true })
    .limit(200)

  if (error) {
    console.error('[availabilityCalendar] product sale inspections load failed:', error)
    return []
  }
  const inspections = (data ?? []) as ContractSaleInspectionCalendarRow[]
  const saleIds = [...new Set(inspections.map((inspection) => inspection.sale_id))]
  if (!saleIds.length) return inspections
  const { data: sales, error: salesError } = await db.from('contract_product_sales')
    .select('id, opportunity_id').in('id', saleIds)
  if (salesError) {
    console.error('[availabilityCalendar] inspection client links load failed:', salesError)
    return inspections
  }
  const opportunities = new Map((sales ?? []).map((sale) => [sale.id, sale.opportunity_id]))
  return inspections.map((inspection) => ({ ...inspection, opportunity_id: opportunities.get(inspection.sale_id) }))
}

export async function getAgentCalendarEvents(
  config: AvailabilityConfig,
  assignee: AvailabilityAssignee,
  options?: { daysBehind?: number; daysAhead?: number; includeAvailability?: boolean; anchorDate?: Date }
) {
  const daysBehind = options?.daysBehind ?? 42
  const daysAhead = options?.daysAhead ?? 28
  const includeAvailability = options?.includeAvailability ?? true
  const range = getAgentCalendarDateRange(options?.anchorDate ?? new Date(), assignee.city, daysBehind, daysAhead)
  const weeklySlots = config.weeklySlots.filter((slot) => slot.assigneeId === assignee.id && slot.active)
  const oneOffBlocks = config.oneOffBlocks.filter((block) => block.assigneeId === assignee.id && block.active)
  const zones = config.zones.filter((zone) => zone.city === assignee.city)
  const [bookings, saleInspections, publicHolidays, deepCleans] = await Promise.all([
    getAgentBookingsForCalendar(config, assignee),
    getAgentContractSaleInspectionsForCalendar(assignee),
    getPublicHolidayPeriods(assignee.city, range.start, range.end),
    loadDeepCleanReservations(range.start, range.end, assignee.id),
  ])
  const availabilityEvents = includeAvailability
    ? excludePublicHolidaysFromAvailability(
        buildAvailabilityEvents(weeklySlots, zones, assignee.city, range.calendarStart, range.calendarEnd),
        publicHolidays,
      )
    : []

  const events = [
    ...deepCleans.map((r): AgentCalendarEvent => ({
      id: 'deep-clean-' + r.id, deepCleanRequestId: r.id, kind: 'booking', title: 'Commercial Deep Cleans inspection',
      startsAt: r.start.toISOString(), endsAt: r.end.toISOString(),
      description: 'Manage this appointment in the Commercial Deep Cleans staff queue.',
    })),
    ...buildBookingEvents(bookings, range.start, range.end),
    ...buildContractSaleInspectionEvents(saleInspections, range.start, range.end),
    ...buildBlockEvents(oneOffBlocks, range.start, range.end),
    ...buildPublicHolidayEvents(publicHolidays),
    ...availabilityEvents,
  ]

  return events.sort((a, b) => a.startsAt.localeCompare(b.startsAt))
}

export function getAgentCalendarDateRange(
  now: Date,
  city: AvailabilityAssignee['city'],
  daysBehind: number,
  daysAhead: number,
) {
  const timeZone = getCityTimeZone(city)
  const today = dateStringInTimeZone(now, timeZone)
  const todayAsCalendarDate = new Date(`${today}T00:00:00Z`)
  const calendarStart = addCalendarDays(todayAsCalendarDate, -Math.max(0, daysBehind))
  const calendarEnd = addCalendarDays(todayAsCalendarDate, Math.max(0, daysAhead))
  const startDate = calendarStart.toISOString().slice(0, 10)
  const endExclusiveDate = addCalendarDays(calendarEnd, 1).toISOString().slice(0, 10)

  return {
    start: getDateTimeInTimeZone(startDate, '00:00', timeZone),
    end: getDateTimeInTimeZone(endExclusiveDate, '00:00', timeZone),
    calendarStart,
    calendarEnd,
  }
}
