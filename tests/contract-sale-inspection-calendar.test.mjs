import assert from 'node:assert/strict'
import test from 'node:test'

process.env.NEXT_PUBLIC_SUPABASE_URL ||= 'https://example.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||= 'test-anon-key'

const { buildContractSaleInspectionEvents, buildBookingEvents } = await import('../src/lib/availabilityCalendar.ts')

test('product-sale inspections become agent appointment events with their saved duration and details', () => {
  const events = buildContractSaleInspectionEvents([{
    id: 'inspection-one',
    sale_id: 'sale-one',
    opportunity_id: 'client-opportunity',
    status: 'scheduled',
    starts_at: '2026-10-01T03:00:00.000Z',
    duration_minutes: 30,
    location_snapshot: '7/13 Boundary Rd, Northmead NSW 2152',
    client_name_snapshot: 'Harsha Vardhana',
    cleaner_name_snapshot: 'Niral Patel',
    notes: 'Meet at reception',
  }], new Date('2026-09-30T00:00:00.000Z'), new Date('2026-10-02T00:00:00.000Z'))

  assert.deepEqual(events, [{
    id: 'sale-inspection-inspection-one',
    kind: 'sale_inspection',
    saleId: 'sale-one',
    opportunityId: 'client-opportunity',
    title: 'Harsha Vardhana',
    startsAt: '2026-10-01T03:00:00.000Z',
    endsAt: '2026-10-01T03:30:00.000Z',
    subtitle: 'scheduled',
    description: 'Client: Harsha Vardhana\nCleaner: Niral Patel\nLocation: 7/13 Boundary Rd, Northmead NSW 2152\nNotes: Meet at reception',
    location: '7/13 Boundary Rd, Northmead NSW 2152',
    details: [
      { label: 'Client', value: 'Harsha Vardhana' },
      { label: 'Cleaner', value: 'Niral Patel' },
      { label: 'Location', value: '7/13 Boundary Rd, Northmead NSW 2152' },
      { label: 'Notes', value: 'Meet at reception' },
    ],
  }])
})

test('product-sale inspections outside the requested calendar range are omitted', () => {
  const events = buildContractSaleInspectionEvents([{
    id: 'inspection-old',
    sale_id: 'sale-old',
    status: 'completed',
    starts_at: '2026-08-01T03:00:00.000Z',
    duration_minutes: 30,
  }], new Date('2026-09-30T00:00:00.000Z'), new Date('2026-10-02T00:00:00.000Z'))

  assert.deepEqual(events, [])
})


test('quote appointments retain their canonical client link without guessing for legacy bookings', () => {
  const booking = { booking_ref: 'BK-linked', status: 'pending', opportunity_id: 'client-one', inputs: { preferredStartDate: '2026-10-01', preferredInspectionStartTime: '10:00', city: 'Sydney', suburb: 'Lidcombe' } }
  const start = new Date('2026-09-29T00:00:00Z')
  const end = new Date('2026-10-03T00:00:00Z')
  const [linked] = buildBookingEvents([booking], start, end)
  assert.equal(linked.opportunityId, 'client-one')
  const [legacy] = buildBookingEvents([{ ...booking, opportunity_id: null }], start, end)
  assert.equal(legacy.opportunityId, undefined)
})

test('inspection labels distinguish confirmed appointments from the pending overall job', () => {
  const booking = {
    booking_ref: 'BK-confirmed-partner', status: 'pending', inspection_status: 'scheduled',
    inputs: { preferredStartDate: '2026-12-03', preferredInspectionStartTime: '16:00', preferredInspectionEndTime: '16:10', city: 'sydney', suburb: 'Liverpool' },
  }
  const start = new Date('2026-12-02T00:00:00Z'), end = new Date('2026-12-04T00:00:00Z')
  for (const source of ['partner', 'crm_manual']) {
    const [event] = buildBookingEvents([{ ...booking, inputs: { ...booking.inputs, inspectionBookingSource: source } }], start, end)
    assert.equal(event.subtitle, 'Confirmed inspection')
    assert.equal(event.startsAt, '2026-12-03T05:00:00.000Z')
    assert.equal(event.endsAt, '2026-12-03T05:10:00.000Z')
  }
  const label = (change = {}, inputChange = {}) => buildBookingEvents([{ ...booking, ...change, inputs: { ...booking.inputs, ...inputChange } }], start, end)[0]?.subtitle
  assert.equal(label(), 'Awaiting confirmation', 'a scheduled public hold is not confirmation')
  assert.equal(label({ status: 'confirmed' }), 'confirmed', 'preserve explicit legacy booking states')
  assert.equal(label({ status: 'in_progress' }), 'in progress')
  assert.equal(label({}, { inspectionBookingSource: 'partner_request' }), 'Awaiting approval')
  assert.equal(label({ inspection_status: 'completed' }, { inspectionBookingSource: 'partner' }), 'Completed inspection')
  assert.equal(label({ inspection_status: 'cancelled' }, { inspectionBookingSource: 'partner' }), 'Cancelled inspection')
  assert.equal(label({ status: 'cancelled' }, { inspectionBookingSource: 'crm_manual' }), 'Cancelled inspection')
  assert.equal(buildBookingEvents([{ ...booking, inputs: { ...booking.inputs, preferredStartDate: '', inspectionBookingSource: 'partner_request' } }], start, end).length, 0, 'TBA requests must not acquire a calendar reservation')
})
