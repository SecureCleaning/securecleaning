'use client'

import Link from 'next/link'
import { useEffect, useMemo, useState } from 'react'
import type { AgentCalendarEvent } from '@/lib/availabilityCalendar'
import { calendarDateKey, calendarFortnight } from '@/lib/availabilityCalendarClient'

function formatDayHeader(value: Date) {
  return value.toLocaleDateString('en-AU', {
    timeZone: 'UTC',
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  })
}

function formatTimeRange(startsAt: string, endsAt: string, timeZone: string) {
  const start = new Date(startsAt)
  const end = new Date(endsAt)
  return `${start.toLocaleTimeString('en-AU', { timeZone, hour: 'numeric', minute: '2-digit' })} – ${end.toLocaleTimeString('en-AU', { timeZone, hour: 'numeric', minute: '2-digit' })}`
}

function formatEventTimeRange(event: AgentCalendarEvent, timeZone: string) {
  return event.allDay ? 'All day' : formatTimeRange(event.startsAt, event.endsAt, timeZone)
}

function eventTone(kind: AgentCalendarEvent['kind']) {
  switch (kind) {
    case 'booking':
    case 'sale_inspection':
      return 'border-blue-200 bg-blue-50 text-blue-950'
    case 'blockout':
      return 'border-red-200 bg-red-50 text-red-950'
    case 'public_holiday':
      return 'border-amber-200 bg-amber-50 text-amber-950'
    default:
      return 'border-emerald-200 bg-emerald-50 text-emerald-950'
  }
}

function eventLabel(kind: AgentCalendarEvent['kind']) {
  switch (kind) {
    case 'booking':
    case 'sale_inspection':
      return 'Appointment'
    case 'blockout':
      return 'Blocked'
    case 'public_holiday':
      return 'Public holiday'
    default:
      return 'Available'
  }
}

function toDateInput(value: string, timeZone: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const parts = new Intl.DateTimeFormat('en-AU', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

function toTimeInput(value: string, timeZone: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  return new Intl.DateTimeFormat('en-AU', {
    timeZone,
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date)
}

export default function AgentCalendarPanel({
  events,
  bookingApiPath,
  assigneeId,
  dashboardDays,
  dashboardWeekOffset = 0,
  timeZone = 'Australia/Melbourne',
}: {
  events: AgentCalendarEvent[]
  assigneeId?: string
  dashboardWeekOffset?: number
  dashboardDays?: Array<{ key: string; label: string; dateLabel: string; isToday: boolean }>
  bookingApiPath?: string
  timeZone?: string
}) {
  const [now, setNow] = useState<Date | null>(null)
  useEffect(() => { setNow(new Date()) }, [])
  const [weekOffset, setWeekOffset] = useState(0)
  const [calendarEvents, setCalendarEvents] = useState(events)
  const [selectedEvent, setSelectedEvent] = useState<AgentCalendarEvent | null>(null)
  const [editingBooking, setEditingBooking] = useState<AgentCalendarEvent | null>(null)
  const [editDate, setEditDate] = useState('')
  const [editTime, setEditTime] = useState('')
  const [actionState, setActionState] = useState<{ type: 'idle' | 'saving' | 'success' | 'warning' | 'error'; message: string }>({ type: 'idle', message: '' })

  useEffect(() => {
    setCalendarEvents(events)
  }, [events])

  const calendarWeeks = useMemo(
    () => now ? calendarFortnight(now, timeZone, weekOffset) : [],
    [now, timeZone, weekOffset]
  )

  const eventsByDay = useMemo(() => {
    const map = new Map<string, AgentCalendarEvent[]>()

    for (const event of calendarEvents) {
      const dayKey = calendarDateKey(new Date(event.startsAt), timeZone)
      const dayEvents = map.get(dayKey) ?? []
      dayEvents.push(event)
      map.set(dayKey, dayEvents)
    }

    for (const dayEvents of map.values()) {
      dayEvents.sort((a, b) => a.startsAt.localeCompare(b.startsAt))
    }

    return map
  }, [calendarEvents, timeZone])

  const upcomingCount = calendarEvents.filter((event) => (
    (event.kind === 'booking' || event.kind === 'sale_inspection') && now !== null && new Date(event.startsAt) >= now
  )).length

  function beginEdit(event: AgentCalendarEvent) {
    setSelectedEvent(null)
    setEditingBooking(event)
    setEditDate(toDateInput(event.startsAt, timeZone))
    setEditTime(toTimeInput(event.startsAt, timeZone))
    setActionState({ type: 'idle', message: '' })
  }

  function closeEdit() {
    if (actionState.type === 'saving') return
    setEditingBooking(null)
    setActionState({ type: 'idle', message: '' })
  }

  function notificationResultMessage(result: { notifications?: Array<{ status?: string }>; unchanged?: boolean }, action: 'updated' | 'cancelled') {
    if (result.unchanged) return { type: 'success' as const, message: `Appointment already ${action}. No new emails were sent.` }
    const statuses = (result.notifications ?? []).map((item) => item.status)
    if (statuses.length === 2 && statuses.every((status) => status === 'sent')) {
      return { type: 'success' as const, message: `Appointment ${action}. Confirmation emails were sent to the client and agent.` }
    }
    return { type: 'warning' as const, message: `Appointment ${action}, but one or more notification emails need review. Do not repeat the calendar change.` }
  }

  async function saveBooking() {
    if (!editingBooking?.bookingRef || !bookingApiPath || !editDate || !editTime) return
    setActionState({ type: 'saving', message: '' })

    try {
      const response = await fetch(`${bookingApiPath}/${encodeURIComponent(editingBooking.bookingRef)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ preferredStartDate: editDate, preferredInspectionStartTime: editTime }),
      })
      const result = await response.json()
      if (!response.ok || !result.success) throw new Error(result.error || 'Unable to update appointment.')

      const startsAt = result.booking?.inspection_scheduled_for
        ? new Date(result.booking.inspection_scheduled_for).toISOString()
        : editingBooking.startsAt
      const endsAt = new Date(new Date(startsAt).getTime() + 10 * 60 * 1000).toISOString()
      setCalendarEvents((current) => current.map((event) => (
        event.bookingRef === editingBooking.bookingRef ? { ...event, startsAt, endsAt } : event
      )))
      setEditingBooking(null)
      setActionState(notificationResultMessage(result, 'updated'))
    } catch (error) {
      setActionState({ type: 'error', message: error instanceof Error ? error.message : 'Unable to update appointment.' })
    }
  }

  async function cancelBooking(event: AgentCalendarEvent) {
    if (!event.bookingRef || !bookingApiPath || !window.confirm(`Cancel appointment ${event.bookingRef}?`)) return
    setActionState({ type: 'saving', message: '' })
    try {
      const response = await fetch(`${bookingApiPath}/${encodeURIComponent(event.bookingRef)}`, { method: 'DELETE' })
      const result = await response.json()
      if (!response.ok || !result.success) throw new Error(result.error || 'Unable to cancel appointment.')
      setCalendarEvents((current) => current.filter((item) => item.bookingRef !== event.bookingRef))
      setSelectedEvent(null)
      setActionState(notificationResultMessage(result, 'cancelled'))
    } catch (error) {
      setActionState({ type: 'error', message: error instanceof Error ? error.message : 'Unable to cancel appointment.' })
    }
  }

  if (!now && !dashboardDays) return <section aria-busy="true" aria-label="Schedule calendar">Loading calendar...</section>

  return (
    <section className="bg-white rounded-2xl border border-gray-100 shadow-sm p-6">
      {actionState.type === 'success' ? <p className="mb-4 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-800" role="status">{actionState.message}</p> : null}
      {actionState.type === 'warning' ? <p className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-900" role="alert">{actionState.message}</p> : null}
      {!dashboardDays ? <>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h2 className="text-xl font-bold" style={{ color: '#1a2744' }}>
            Schedule calendar
          </h2>
          <p className="text-sm text-gray-600">
            Upcoming appointments, recurring availability windows, and block-outs shown across the current and following week.
          </p>
        </div>
        <div className="rounded-full border border-gray-200 bg-gray-50 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-gray-600">
          {upcomingCount} upcoming client visit{upcomingCount === 1 ? '' : 's'}
        </div>
      </div>

      <div className="mt-5 flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => setWeekOffset((current) => current - 1)}
          className="rounded-lg border border-gray-200 bg-white px-4 py-2 text-sm font-semibold text-gray-700 hover:border-gray-300"
        >
          Previous 2 weeks
        </button>
        <button
          type="button"
          onClick={() => setWeekOffset(0)}
          className="rounded-lg border border-gray-200 bg-white px-4 py-2 text-sm font-semibold text-gray-700 hover:border-gray-300"
        >
          This 2 weeks
        </button>
        <button
          type="button"
          onClick={() => setWeekOffset((current) => current + 1)}
          className="rounded-lg border border-gray-200 bg-white px-4 py-2 text-sm font-semibold text-gray-700 hover:border-gray-300"
        >
          Next 2 weeks
        </button>
      </div>

      <div className="mt-6 space-y-5">
        {calendarWeeks.map((weekDays) => (
          <div key={weekDays[0].toISOString()}>
            <div className="mb-2 text-xs font-semibold uppercase tracking-wide text-gray-500">
              Week of {formatDayHeader(weekDays[0])}
            </div>
            <div className="grid gap-3 lg:grid-cols-7">
              {weekDays.map((day) => {
                const dayEvents = eventsByDay.get(day.toISOString().slice(0, 10)) ?? []
                return (
                  <div key={day.toISOString()} className="rounded-xl border border-gray-200 bg-gray-50 p-2">
                    <div className="mb-2">
                      <div className="text-sm font-semibold text-gray-900">{formatDayHeader(day)}</div>
                    </div>
                    <div className="space-y-1.5">
                      {dayEvents.length === 0 ? (
                        <div className="rounded-lg border border-dashed border-gray-300 bg-white px-2 py-2 text-[11px] text-gray-500">
                          No events
                        </div>
                      ) : (
                        dayEvents.map((event) => (
                          <button
                            type="button"
                            key={event.id}
                            onClick={() => setSelectedEvent(event)}
                            title={`${event.title} · ${formatEventTimeRange(event, timeZone)}`}
                            className={`block w-full rounded-lg border px-2 py-2 text-left text-[11px] transition hover:brightness-95 ${eventTone(event.kind)} ${event.kind === 'availability' ? 'border-dashed opacity-80' : ''}`}
                          >
                            <div className="font-semibold uppercase tracking-wide">{eventLabel(event.kind)}</div>
                            <div className="mt-0.5 truncate font-semibold">{event.kind === 'availability' ? formatEventTimeRange(event, timeZone) : `${formatEventTimeRange(event, timeZone)} · ${event.title}`}</div>
                            {event.kind === 'booking' || event.kind === 'sale_inspection' ? <div className="mt-0.5 truncate opacity-80">{event.title}</div> : null}
                          </button>
                        ))
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        ))}
      </div>

      </> : <>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div><h2 className="text-xl font-bold text-[#1a2744]">Seven-day calendar</h2><p className="text-sm text-gray-600">Appointments, availability and block-outs for {dashboardDays[0]?.dateLabel} - {dashboardDays[dashboardDays.length - 1]?.dateLabel}.</p></div>
          <div className="flex flex-wrap items-center gap-3 text-sm font-bold text-green-700">
            {dashboardWeekOffset > 0 ? <><Link scroll={false} href={`/availability/dashboard/${encodeURIComponent(assigneeId || '')}?week=${dashboardWeekOffset - 1}`} aria-label="Previous week">&larr; Previous week</Link><Link scroll={false} href={`/availability/dashboard/${encodeURIComponent(assigneeId || '')}`}>This week</Link></> : null}
            <Link href={`/availability/quoters/${encodeURIComponent(assigneeId || '')}`}>Open full calendar</Link>
            {dashboardWeekOffset < 52 ? <Link scroll={false} href={`/availability/dashboard/${encodeURIComponent(assigneeId || '')}?week=${dashboardWeekOffset + 1}`} aria-label="Next week">Next week &rarr;</Link> : null}
          </div>
        </div>
        <div className="mt-4 overflow-x-auto"><div className="grid min-w-[820px] grid-cols-7 gap-2">
          {dashboardDays.map((day) => {
            const dayEvents = calendarEvents.filter((event) => toDateInput(event.startsAt, timeZone) === day.key).sort((a, b) => a.startsAt.localeCompare(b.startsAt))
            return <article key={day.key} className={`min-h-56 rounded-xl border p-2.5 ${day.isToday ? 'border-green-400 bg-green-50/60' : 'border-gray-200 bg-gray-50/70'}`}>
              <div className="border-b pb-2"><div className="text-xs font-bold text-gray-500">{day.label}</div><div className="text-sm font-bold">{day.dateLabel}</div></div>
              <div className="mt-2 space-y-2">{!dayEvents.length ? <p className="text-xs text-gray-400">No events</p> : null}
                {dayEvents.map((event) => <button key={event.id} type="button" onClick={() => setSelectedEvent(event)} className={`block w-full rounded-lg border p-2 text-left text-xs ${eventTone(event.kind)}`}>
                  <div className="font-bold">{event.allDay ? 'All day' : new Date(event.startsAt).toLocaleTimeString('en-AU', { timeZone, hour: 'numeric', minute: '2-digit' })}</div>
                  <div className="mt-1 font-semibold">{event.title}</div>{event.kind !== 'availability' && event.subtitle ? <div>{event.subtitle}</div> : null}
                </button>)}
              </div>
            </article>
          })}
        </div></div>
      </>}

      {selectedEvent ? (
        <div className="fixed inset-0 z-40 flex items-center justify-center bg-slate-950/40 p-4" role="dialog" aria-modal="true" aria-labelledby="agent-calendar-event-title">
          <div className="max-h-[90vh] overflow-y-auto w-full max-w-lg rounded-2xl border border-gray-200 bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <div className={`text-xs font-semibold uppercase tracking-wide ${selectedEvent.kind === 'booking' || selectedEvent.kind === 'sale_inspection' ? 'text-blue-700' : selectedEvent.kind === 'blockout' ? 'text-red-700' : selectedEvent.kind === 'public_holiday' ? 'text-amber-700' : 'text-emerald-700'}`}>{eventLabel(selectedEvent.kind)}</div>
                <h3 id="agent-calendar-event-title" className="mt-1 text-xl font-bold" style={{ color: '#1a2744' }}>{selectedEvent.title}</h3>
                <p className="mt-1 text-sm font-semibold text-gray-700">{new Date(selectedEvent.startsAt).toLocaleDateString('en-AU', { timeZone, weekday: 'short', day: 'numeric', month: 'short' })} · {formatEventTimeRange(selectedEvent, timeZone)}</p>
              </div>
              <button type="button" onClick={() => setSelectedEvent(null)} className="text-sm font-semibold text-gray-500 hover:text-gray-900">Close</button>
            </div>
            {selectedEvent.deepCleanRequestId ? <a className="mt-4 inline-block font-semibold text-green-800 underline" href={`https://www.commercialdeepcleans.com.au/admin?view=inspections&id=${encodeURIComponent(selectedEvent.deepCleanRequestId)}`}>Open deep-clean inspection</a> : null}
            {selectedEvent.details?.length ? (
              <dl className="mt-5 space-y-3">
                {selectedEvent.details.map((detail) => <div key={`${detail.label}-${detail.value}`}><dt className="text-xs font-semibold uppercase tracking-wide text-gray-500">{detail.label}</dt><dd className="mt-0.5 text-sm text-gray-900">{detail.value}</dd></div>)}
              </dl>
            ) : (
              <div className="mt-5 space-y-3 text-sm text-gray-700">{selectedEvent.subtitle ? <p>{selectedEvent.subtitle}</p> : null}{selectedEvent.description ? <p className="whitespace-pre-line">{selectedEvent.description}</p> : null}{selectedEvent.location ? <p>{selectedEvent.location}</p> : null}</div>
            )}
            {assigneeId && (selectedEvent.opportunityId || selectedEvent.saleId) ? <div className="mt-5 flex flex-wrap gap-2 border-t pt-4">
              {selectedEvent.opportunityId ? <Link className="rounded-lg border px-3 py-2 text-sm font-semibold text-teal-800" href={`/availability/clients/${encodeURIComponent(assigneeId)}?opportunity=${encodeURIComponent(selectedEvent.opportunityId)}`}>Jump to client record</Link> : null}
              {selectedEvent.saleId ? <Link className="rounded-lg border px-3 py-2 text-sm font-semibold text-blue-900" href={`/availability/sales/${encodeURIComponent(assigneeId)}?sale=${encodeURIComponent(selectedEvent.saleId)}&tab=inspection`}>{selectedEvent.subtitle === 'scheduled' ? 'Reschedule inspection' : 'Open product sale'}</Link> : null}
              {selectedEvent.saleId ? <p className="w-full text-sm text-gray-600">Inspection changes are made in Product sales, where you can preview and send updated invitations.</p> : null}
            </div> : null}
            {selectedEvent.kind === 'booking' && selectedEvent.bookingRef && bookingApiPath ? (
              <div className="mt-6 flex flex-wrap justify-end gap-3 border-t border-gray-100 pt-4">
                <button type="button" onClick={() => beginEdit(selectedEvent)} className="rounded-lg border border-blue-300 bg-white px-3 py-2 text-sm font-semibold text-blue-900 hover:bg-blue-50">Edit time</button>
                <button type="button" onClick={() => cancelBooking(selectedEvent)} className="rounded-lg border border-red-300 bg-white px-3 py-2 text-sm font-semibold text-red-800 hover:bg-red-50">Cancel appointment</button>
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      {editingBooking ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4" role="dialog" aria-modal="true" aria-labelledby="edit-agent-booking-title">
          <div className="w-full max-w-md rounded-2xl border border-gray-200 bg-white p-6 shadow-xl">
            <div className="flex items-start justify-between gap-4">
              <div>
                <h3 id="edit-agent-booking-title" className="text-lg font-bold" style={{ color: '#1a2744' }}>Edit inspection appointment</h3>
                <p className="mt-1 text-sm text-gray-600">{editingBooking.bookingRef}</p>
              </div>
              <button type="button" onClick={closeEdit} className="text-sm font-semibold text-gray-500 hover:text-gray-900">Close</button>
            </div>
            <div className="mt-5 grid gap-4 sm:grid-cols-2">
              <label className="space-y-1">
                <span className="text-sm font-medium text-gray-700">Inspection date</span>
                <input type="date" value={editDate} onChange={(event) => setEditDate(event.target.value)} disabled={actionState.type === 'saving'} className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm" />
              </label>
              <label className="space-y-1">
                <span className="text-sm font-medium text-gray-700">Start time</span>
                <input type="time" value={editTime} onChange={(event) => setEditTime(event.target.value)} disabled={actionState.type === 'saving'} className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm" />
                <span className="block text-xs text-gray-500">The appointment is 10 minutes; the rest of the hour protects travel time.</span>
              </label>
            </div>
            {actionState.type === 'error' ? <p className="mt-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{actionState.message}</p> : null}
            <div className="mt-6 flex justify-end gap-3">
              <button type="button" onClick={closeEdit} disabled={actionState.type === 'saving'} className="rounded-lg border border-gray-200 px-4 py-2 text-sm font-semibold text-gray-700 disabled:opacity-50">Keep current time</button>
              <button type="button" onClick={saveBooking} disabled={actionState.type === 'saving' || !editDate || !editTime} className="rounded-lg px-4 py-2 text-sm font-semibold text-white disabled:opacity-50" style={{ backgroundColor: '#22c55e' }}>
                {actionState.type === 'saving' ? 'Saving…' : 'Save appointment'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  )
}
