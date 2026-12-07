import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'test-anon-key'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-key'
const { getCrmAgentRegion } = await import('../src/lib/clientCrmAssignment.ts')
const { crmPostcodeMatchesRegion } = await import('../src/lib/clientCrmLocation.ts')
const { getAustralianLocalitySuggestions } = await import('../src/lib/australianLocalities.ts')
const { createManualCrmOpportunity, syncBookingCrmOpportunity, syncOnlineQuoteCrmOpportunity, updateCrmProfile } = await import('../src/lib/clientCrmData.ts')
const assignees = [{ id: 'nsw', city: 'sydney', active: true }, { id: 'vic', city: 'melbourne', active: true }, { id: 'disabled', city: 'sydney', active: false }]
const actor = { id: 'agent-id', role: 'agent', availabilityAssigneeId: 'nsw' }
const draft = { businessName: '', firstName: 'Example', email: 'example@example.com', postcode: '2000', contactBasis: 'enquiry' }

test('region defaults require an active linked assignee, not a guessed city', () => {
  assert.equal(getCrmAgentRegion('nsw', assignees), 'sydney')
  assert.equal(getCrmAgentRegion('vic', assignees), 'melbourne')
  for (const id of [null, 'missing', 'disabled']) assert.equal(getCrmAgentRegion(id, assignees), null)
})
test('postcode checks reject known other-state entries while permitting catalogue gaps', () => {
  assert.equal(crmPostcodeMatchesRegion('2000', 'sydney'), true)
  assert.equal(crmPostcodeMatchesRegion('2000', 'melbourne'), false)
  assert.equal(crmPostcodeMatchesRegion('3000', 'sydney'), false)
  assert.equal(crmPostcodeMatchesRegion('0000', 'sydney'), true)
})
test('suburb suggestions preserve locality choice and supply real postcode/state pairs', () => {
  const sydney = getAustralianLocalitySuggestions({ query: 'Richmond', state: 'NSW', limit: 10 })
  const melbourne = getAustralianLocalitySuggestions({ query: 'Richmond', state: 'VIC', limit: 10 })
  assert.ok(sydney.some(s => s.suburb === 'Richmond' && s.postcode === '2753'))
  assert.ok(melbourne.some(s => s.suburb === 'Richmond' && s.postcode === '3121'))
  assert.ok(sydney.every(s => s.state === 'NSW'))
})
test('creation accepts absent business names, defaults NSW, preserves named business and blocks invalid regions', async () => {
  const original = global.fetch
  const writes = []
  global.fetch = async (url, options) => {
    const path = new URL(String(url)).pathname
    let response
    if (path.endsWith('/availability_private_config')) response = { content: JSON.stringify({ assignees, weeklySlots: [] }) }
    else if (path.endsWith('/admin_staff_accounts')) response = []
    else if (path.endsWith('/rpc/save_crm_record_with_premises')) { writes.push(JSON.parse(options.body).p_values); response = 'created-id' }
    else throw new Error('Unexpected request: ' + path)
    return new Response(JSON.stringify(response), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  try {
    for (const businessName of ['', '   ', 'Example Business']) {
      await createManualCrmOpportunity(actor, { ...draft, businessName })
      assert.equal(writes.at(-1).p_business_name, businessName.trim())
      assert.equal(writes.at(-1).p_city, 'sydney')
      assert.equal(writes.at(-1).p_assigned_staff_id, actor.id)
    }
    await createManualCrmOpportunity(actor, { ...draft, cleaningFrequency: 'fortnightly', cleaningTimePreference: 'weekend' })
    assert.equal(writes.at(-1).p_cleaning_frequency, 'fortnightly')
    assert.equal(writes.at(-1).p_cleaning_time_preference, 'weekend')
    await createManualCrmOpportunity(actor, draft)
    assert.equal(writes.at(-1).p_cleaning_frequency, null)
    assert.equal(writes.at(-1).p_cleaning_time_preference, 'after_hours')
    const count = writes.length
    for (const input of [ { city: 'melbourne', postcode: '3000' }, { city: 'sydney', postcode: '3000' }, { city: 'invalid' }, { firstName: '' }, { cleaningFrequency: 'invalid' }, { cleaningTimePreference: 'invalid' } ]) {
      await assert.rejects(createManualCrmOpportunity(actor, { ...draft, ...input }))
    }
    await assert.rejects(createManualCrmOpportunity({ ...actor, availabilityAssigneeId: null }, draft))
    assert.equal(writes.length, count)
    await assert.rejects(updateCrmProfile(actor, { email: 'invalid' }), /valid email address or leave it blank/)
  } finally { global.fetch = original }
})

test('the NSW default assigns new CRM intake without extending inspection coverage or overriding explicit agents', async () => {
  const original = global.fetch
  const writes = []
  const renata = { id: '72bddeab-8e0e-4bb2-bee4-c48cafbeede6', display_name: 'Renata Mezedi', role: 'agent', active: true, availability_assignee_id: 'nsw' }
  const otherAgent = { id: 'other-agent', display_name: 'Another Agent', role: 'agent', active: true, availability_assignee_id: 'other-nsw' }
  const otherNswProfile = { id: 'other-nsw', city: 'sydney', active: true }
  const config = {
    assignees: [...assignees, otherNswProfile],
    zones: [{ id: 'central', name: 'City centre', city: 'sydney', postcodes: ['2000'] }],
    weeklySlots: [{ assigneeId: 'other-nsw', city: 'sydney', zoneIds: ['central'], active: true }],
  }
  const manager = { id: 'manager', role: 'manager' }
  const outsideCalendar = { ...draft, businessName: 'Example Business', contactName: 'Example', city: 'sydney', postcode: '2450', suburb: 'Coffs Harbour', clientId: 'client', quoteId: 'quote' }
  global.fetch = async (url, options) => {
    const path = new URL(String(url)).pathname
    let response
    if (path.endsWith('/availability_private_config')) response = { content: JSON.stringify(config) }
    else if (path.endsWith('/admin_staff_accounts')) response = [otherAgent, renata]
    else if (path.endsWith('/rpc/save_crm_record_with_premises')) { writes.push(JSON.parse(options.body).p_values); response = 'created-id' }
    else if (path.endsWith('/rpc/sync_client_crm_opportunity')) { writes.push(JSON.parse(options.body)); response = 'created-id' }
    else throw new Error('Unexpected request: ' + path)
    return new Response(JSON.stringify(response), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  const assertAssignment = (id, method) => {
    assert.equal(writes.at(-1).p_assigned_staff_id, id)
    assert.equal(writes.at(-1).p_assignment_method, method)
  }
  const insideCalendar = { ...outsideCalendar, postcode: '2000', suburb: 'Sydney' }
  try {
    await createManualCrmOpportunity(manager, outsideCalendar)
    assertAssignment(renata.id, 'regional_default')
    await syncOnlineQuoteCrmOpportunity(insideCalendar)
    assertAssignment(renata.id, 'regional_default')
    await syncBookingCrmOpportunity({ ...outsideCalendar, quoteId: null, bookingId: 'booking' })
    assertAssignment(renata.id, 'regional_default')

    await createManualCrmOpportunity(manager, { ...outsideCalendar, assignedStaffId: otherAgent.id })
    assertAssignment(otherAgent.id, 'manual_override')
    await createManualCrmOpportunity({ id: otherAgent.id, role: 'agent', availabilityAssigneeId: otherNswProfile.id }, outsideCalendar)
    assertAssignment(otherAgent.id, 'agent_self')
    await syncBookingCrmOpportunity({ ...insideCalendar, quoteId: null, bookingId: 'booking', availabilityAssigneeId: otherNswProfile.id })
    assertAssignment(otherAgent.id, 'booking_assignee')

    await syncOnlineQuoteCrmOpportunity({ ...outsideCalendar, city: 'melbourne', postcode: '3000', suburb: 'Melbourne' })
    assertAssignment(null, 'unassigned')
    await syncOnlineQuoteCrmOpportunity({ ...outsideCalendar, city: 'brisbane', postcode: '4000', suburb: 'Brisbane' })
    assertAssignment(null, 'unassigned')
    await syncOnlineQuoteCrmOpportunity({ ...outsideCalendar, postcode: '3000', suburb: 'Melbourne' })
    assertAssignment(null, 'unassigned')

    renata.active = false
    await syncOnlineQuoteCrmOpportunity(insideCalendar)
    assertAssignment(otherAgent.id, 'postcode_auto')
    renata.active = true
    for (const profileId of ['disabled', 'vic', 'missing']) {
      renata.availability_assignee_id = profileId
      await syncOnlineQuoteCrmOpportunity(outsideCalendar)
      assertAssignment(null, 'unassigned')
    }
  } finally { global.fetch = original }
})

test('optional-name migration retains the exact profile authorization, concurrency and audit checks', () => {
  const old = readFileSync(new URL('../supabase/client_crm_missing_site_profile_migration.sql', import.meta.url), 'utf8')
  const current = readFileSync(new URL('../supabase/client_crm_optional_business_name_migration.sql', import.meta.url), 'utf8').replace(/^--.*\n/gm, '')
  const expected = old.replace("  IF NULLIF(BTRIM(p_business_name), '') IS NULL\n    OR NULLIF(resolved_contact_name, '') IS NULL", "  IF NULLIF(resolved_contact_name, '') IS NULL").replaceAll('business_name = BTRIM(p_business_name)', "business_name = BTRIM(COALESCE(p_business_name, ''))")
  assert.equal(current, expected)
})

test('profile editing sends blank or named businesses and preserves stale-write and authorization errors', async () => {
  const original = global.fetch
  let failure = null
  const writes = []
  global.fetch = async (url, options) => {
    const path = new URL(String(url)).pathname
    let result
    if (path.endsWith('/crm_opportunities')) result = { id: 'opportunity', assigned_staff_id: actor.id, primary_contact_id: 'contact', site_id: null }
    else if (path.endsWith('/rpc/find_client_crm_contacts_by_email')) result = []
    else if (path.endsWith('/rpc/save_crm_record_with_premises')) {
      writes.push(JSON.parse(options.body).p_values)
      if (failure) return new Response(JSON.stringify({ code: failure, message: 'fixture failure' }), { status: 400, headers: { 'Content-Type': 'application/json' } })
      result = 'opportunity'
    } else throw new Error('Unexpected request: ' + path)
    return new Response(JSON.stringify(result), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  try {
    const owner = { id: 'owner', role: 'owner' }
    const input = { opportunityId: 'opportunity', firstName: 'Example', email: 'example@example.com', expectedOpportunityUpdatedAt: '2026-09-21T00:00:00Z' }
    for (const businessName of ['', '  ', 'Named Business']) {
      await updateCrmProfile(owner, { ...input, businessName })
      assert.equal(writes.at(-1).p_business_name, businessName.trim())
      assert.equal(writes.at(-1).p_expected_opportunity_updated_at, input.expectedOpportunityUpdatedAt)
    }
    await updateCrmProfile(actor, input)
    assert.equal(writes.at(-1).p_actor_id, actor.id)
    assert.equal(writes.at(-1).p_actor_role, 'agent')
    await updateCrmProfile(actor, { ...input, firstName: '', email: '', address: '', postcode: '' })
    assert.equal(writes.at(-1).p_email, '')
    assert.equal(writes.at(-1).p_first_name, '')
    await assert.rejects(updateCrmProfile({ ...actor, id: 'other-agent' }, input), /Opportunity not found/)
    failure = '40001'
    await assert.rejects(updateCrmProfile(owner, input), error => error.status === 409)
    failure = '42501'
    await assert.rejects(updateCrmProfile(owner, input), error => error.status === 403)
  } finally { global.fetch = original }
})
