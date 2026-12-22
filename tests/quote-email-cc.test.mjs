import { escapeHtml } from '../src/lib/htmlEscape.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'test-anon-key'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key'

const quoteTerms = await import('../src/lib/quoteTerms.ts')
const machineClean = await import('../src/lib/machineClean.ts')
const quoteTermsPdf = JSON.parse(readFileSync(new URL('../src/content/quote-service-terms-pdf.json', import.meta.url), 'utf8'))
const crmPolicy = await import('../src/lib/clientCrmPolicy.ts')
const availability = await import('../src/lib/availability.ts')
const { formatPriceRange } = await import('../src/lib/quoteEngine.ts')
const scope = await import('../src/lib/publicRoomScope.ts')
const richEmail = await import('../src/lib/richEmailServer.ts')
const sendPolicy = await import('../src/lib/finalQuoteSendPolicy.ts')

// Execute the production modules with only I/O replaced; no real database or email requests.
function loadTs(path, dependencies, env = {}) {
  const source = readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } })
  const module = { exports: {} }
  vm.runInNewContext(outputText, {
    module, exports: module.exports, console: { warn() {}, error() {} }, URLSearchParams, Buffer,
    process: { env },
    require(name) {
      if (!(name in dependencies)) throw new Error(`Unexpected dependency: ${name}`)
      return dependencies[name]
    },
  }, { filename: path })
  return module.exports
}

const inputs = {
  businessName: 'Sample Office', contactName: 'Sample Client', email: 'client@example.com', phone: '0400000000',
  city: 'melbourne', suburb: 'Richmond', postcode: '3121', premisesType: 'office', floorArea: 100,
  floors: 1, flooringType: 'mixed', frequency: 'weekly', timePreference: 'business_hours',
  addOns: { bathrooms: 0, kitchens: 0, windows: 0, consumables: false, highTouchDisinfection: false, carpetSteam: false },
}
const regionalAgent = { id: 'regional', email: 'regional@example.com', active: true, city: 'melbourne' }
function configFor(agents = [regionalAgent]) {
  return {
    assignees: agents,
    zones: [{ id: 'zone', city: 'melbourne', name: 'Richmond', postcodes: ['3121'], matchTerms: ['Richmond'] }],
    weeklySlots: agents.map((agent) => ({ active: true, assigneeId: agent.id, city: agent.city, zoneIds: ['zone'] })),
  }
}

function recipientFixture(options = {}) {
  const calls = []
  const rows = { quotes: { id: 'quote-id' }, crm_opportunities: null, admin_staff_accounts: null, bookings: null, ...options.rows }
  const config = options.config ?? configFor()
  const db = {
    from(table) {
      const operations = []
      const query = {}
      for (const method of ['select', 'eq', 'neq', 'order', 'limit']) {
        query[method] = (...args) => { operations.push([method, ...args]); return query }
      }
      query.maybeSingle = async () => {
        calls.push({ table, operations })
        return { data: rows[table], error: options.errorTable === table ? new Error('Private database detail') : null }
      }
      return query
    },
  }
  const exports = loadTs('src/lib/quoteEmailRecipients.ts', {
    'server-only': {},
    '@/lib/availability': { ...availability, getAvailabilityConfig: async () => config },
    '@/lib/clientCrmPolicy': crmPolicy,
    '@/lib/clientCrmQuoteAccess': { getCrmOpportunityIdForQuote: async () => options.opportunityId ?? null },
    '@/lib/supabase': { getAdminSupabase: () => db },
  })
  return { ...exports, calls }
}

test('quote CC uses authoritative CRM agent instead of booking or regional agents', async () => {
  const fixture = recipientFixture({ opportunityId: 'opportunity', rows: {
    crm_opportunities: { assigned_staff_id: 'staff' },
    admin_staff_accounts: { active: true, role: 'agent', email: ' AGENT@example.com ' },
    bookings: { inputs: { preferredInspectionAssigneeId: 'regional' } },
  } })
  assert.deepEqual([...await fixture.getQuoteAgentCc('SC-TEST', inputs)], ['agent@example.com'])
  assert.equal(fixture.calls.some((call) => call.table === 'bookings'), false)
  assert.deepEqual(fixture.calls.find((call) => call.table === 'admin_staff_accounts').operations[1], ['eq', 'id', 'staff'])
})

test('inactive assigned agents and unrelated staff roles cannot fall back to another agent', async () => {
  for (const staff of [{ active: false, role: 'agent', email: 'old@example.com' }, { active: true, role: 'manager', email: 'manager@example.com' }, null]) {
    const fixture = recipientFixture({ opportunityId: 'opportunity', rows: {
      crm_opportunities: { assigned_staff_id: 'staff' }, admin_staff_accounts: staff,
    } })
    await assert.rejects(fixture.getQuoteAgentCc('SC-TEST', inputs), /Assign an active agent/)
  }
})

test('missing profile email may use the same agent linked availability email only', async () => {
  const fixture = recipientFixture({ opportunityId: 'opportunity', rows: {
    crm_opportunities: { assigned_staff_id: 'staff' },
    admin_staff_accounts: { active: true, role: 'agent', email: '', availability_assignee_id: 'regional' },
  } })
  assert.deepEqual([...await fixture.getQuoteAgentCc('SC-TEST', inputs)], ['regional@example.com'])
  const missing = recipientFixture({ opportunityId: 'opportunity', rows: {
    crm_opportunities: { assigned_staff_id: 'staff' },
    admin_staff_accounts: { active: true, role: 'agent', email: '' },
  } })
  await assert.rejects(missing.getQuoteAgentCc('SC-TEST', inputs), /valid email address/)
})

test('latest non-cancelled inspection assignment wins over ambiguous regional routing', async () => {
  const fixture = recipientFixture({
    config: configFor([regionalAgent, { ...regionalAgent, id: 'other', email: 'other@example.com' }]),
    rows: { bookings: { inputs: { preferredInspectionAssigneeId: 'other' } } },
  })
  assert.deepEqual([...await fixture.getQuoteAgentCc('SC-TEST', inputs)], ['other@example.com'])
  const operations = fixture.calls.find((call) => call.table === 'bookings').operations
  assert.ok(operations.some((operation) => operation[0] === 'neq' && operation[1] === 'status' && operation[2] === 'cancelled'))
  assert.ok(operations.some((operation) => operation[0] === 'order' && operation[1] === 'created_at' && operation[2].ascending === false))
  assert.ok(operations.some((operation) => operation[0] === 'limit' && operation[1] === 1))
})

test('inactive or missing inspection agent never falls back to a different regional agent', async () => {
  const fixture = recipientFixture({ rows: { bookings: { inputs: { preferredInspectionAssigneeId: 'missing-agent' } } } })
  await assert.rejects(fixture.getQuoteAgentCc('SC-TEST', inputs), /Assign an active agent/)
})

test('regional fallback requires one active matching agent and ignores untrusted quote CC fields', async () => {
  const config = configFor([regionalAgent, { ...regionalAgent, id: 'inactive', active: false }, { ...regionalAgent, id: 'sydney', city: 'sydney' }])
  config.assignees.push({ ...regionalAgent, id: 'unrelated', email: 'unrelated@example.com' })
  const fixture = recipientFixture({ config })
  assert.deepEqual([...await fixture.getQuoteAgentCc('SC-TEST', { ...inputs, cc: 'attacker@example.com', preferredInspectionAssigneeId: 'sydney' })], ['regional@example.com'])
  await assert.rejects(fixture.getQuoteAgentCc('SC-TEST', { ...inputs, suburb: 'Unknown', postcode: '3999' }), /Assign an active agent/)
  const ambiguous = recipientFixture({ config: configFor([regionalAgent, { ...regionalAgent, id: 'second' }]) })
  await assert.rejects(ambiguous.getQuoteAgentCc('SC-TEST', inputs), /More than one agent/)
})

test('CC normalizes email and omits duplicates of To without excluding an agent using the admin address', async () => {
  const fixture = recipientFixture({ config: configFor([{ ...regionalAgent, email: ' INFO@securecleaning.com.au ' }]) })
  assert.deepEqual([...await fixture.getQuoteAgentCc('SC-TEST', inputs)], ['info@securecleaning.com.au'])
  assert.deepEqual([...await fixture.getQuoteAgentCc('SC-TEST', inputs, 'INFO@securecleaning.com.au')], [])
  for (const email of ['', 'invalid', 'a@example.com,b@example.com', 'a@example.com\r\nBcc:b@example.com']) {
    const invalid = recipientFixture({ config: configFor([{ ...regionalAgent, email }]) })
    await assert.rejects(invalid.getQuoteAgentCc('SC-TEST', inputs), /valid email address/)
  }
})

test('recipient lookup failure is actionable and does not expose database detail', async () => {
  const fixture = recipientFixture({ errorTable: 'quotes' })
  await assert.rejects(fixture.getQuoteAgentCc('SC-TEST', inputs), (error) => {
    assert.ok(error instanceof fixture.QuoteAgentEmailError)
    assert.match(error.message, /Could not confirm/)
    assert.doesNotMatch(error.message, /Private database detail/)
    return true
  })
})

function emailFixture(options = {}) {
  const payloads = []
  const lookups = []
  const capabilities = []
  const exports = loadTs('src/lib/email.ts', {
    './machineClean': machineClean,
    './quoteTerms': quoteTerms, '@/content/quote-service-terms-pdf.json': { default: quoteTermsPdf },
    './emailFailureAlerts': { reportEmailFailure: async () => {} },
    './emailRecipientPolicy': { checkEmailRecipientPolicy: async () => 'allowed' },
    './inspectionSms': { bookingSmsSnapshot: () => ({}), recordInspectionEmailSms: async () => {} },
    '@/lib/htmlEscape': { escapeHtml },
    '@/lib/richEmailServer': richEmail,
    './quoteEngine': { formatPriceRange }, './calendarInvite': { buildBookingInviteIcs: () => 'synthetic-calendar' },
    './siteUrl': { getSiteUrl: () => 'https://example.com' }, './publicRoomScope': scope,
    './availability': {
      getAvailabilityConfig: async () => {
        if (options.availabilityError) throw options.availabilityError
        return { assignees: options.assignees ?? [{ id: 'agent', email: 'agent@example.com' }] }
      },
      getAvailabilityAssignee: (config, id) => config.assignees.find(agent => agent.id === id),
    }, './quoteBookingAccess': { createQuoteBookingHandoffToken: async () => 'sample-token', createQuoteCapability: async () => { capabilities.push('issued'); return 'document-token' } },
    './quoteEmailRecipients': { getQuoteEmailRouting: async (...args) => {
      lookups.push(args)
      if (options.lookupError) throw options.lookupError
      return { cc: options.cc ?? ['agent@example.com'], replyTo: 'agent@example.com' }
    } },
    resend: { Resend: class { emails = { send: async (payload) => {
      payloads.push(payload)
      if (options.providerThrow) throw options.providerThrow
      return options.providerResult ?? { data: { id: 'provider-id' } }
    } } } },
  }, { RESEND_API_KEY: 'local-placeholder', FROM_EMAIL: 'quotes@example.com', ADMIN_EMAIL: 'admin@example.com' })
  return { ...exports, payloads, lookups, capabilities }
}

test('initial and standard resend quote send one exact client email with agent CC, no separate internal copy', async () => {
  const fixture = emailFixture()
  for (let send = 0; send < 2; send++) {
    await fixture.sendQuoteEmail('SC-TEST', inputs, { totalLow: 100, totalHigh: 120 })
    assert.equal(fixture.payloads.length, send + 1)
    const payload = fixture.payloads[send]
    assert.equal(payload.to, inputs.email)
    assert.deepEqual([...payload.cc], ['agent@example.com'])
    assert.match(payload.html, /View Quote Online/)
    assert.match(payload.html, /View Scope of Works/)
    assert.doesNotMatch(payload.subject + payload.html, /Quote Copy|Internal Quote Copy/)
  }
  assert.equal(fixture.payloads[0].html, fixture.payloads[1].html)
})

test('final/revised quote and scope link preserve client content in a single shared send', async () => {
  const fixture = emailFixture()
  const result = await fixture.sendUpdatedQuoteEmail('SC-TEST', inputs, { low: 150, high: 150, isFirm: true }, {
    subject: 'Your revised quote', messageHtml: '<p><strong>Agreed changes</strong></p>', includeConsumablesCatalogue: true,
    agentCc: ['responsible@example.com'], agentReplyTo: 'responsible@example.com',
  })
  assert.equal(result.id, 'provider-id')
  assert.equal(fixture.payloads.length, 1)
  assert.equal(fixture.lookups.length, 0)
  const payload = fixture.payloads[0]
  assert.equal(payload.to, inputs.email)
  assert.deepEqual([...payload.cc], ['responsible@example.com'])
  assert.equal(payload.subject, 'Your revised quote')
  assert.match(payload.html, /<strong>Agreed changes<\/strong>/)
  assert.match(payload.html, /variant=final/)
  assert.match(payload.html, /View Consumables Pricing/)
  assert.doesNotMatch(payload.html, /Free machine clean|Commercial Deep Cleans/)
  await fixture.sendScopeOfWorksEmail('SC-TEST', inputs, 'final')
  assert.equal(fixture.payloads.length, 2)
  assert.deepEqual([...fixture.payloads[1].cc], ['agent@example.com'])
  assert.match(fixture.payloads[1].html, /variant=final/)
})

test('updated quote email uses either the authored greeting or the automatic greeting once', async () => {
  const authored = emailFixture()
  await authored.sendUpdatedQuoteEmail('SC-TEST', inputs, { low: 150, high: 150 }, {
    message: 'Hi Jim,\n\nHere is your updated quote.',
    messageHtml: '<p>Hi Jim,</p><p>Here is your updated quote.</p>',
  })
  assert.equal((authored.payloads[0].html.match(/<p>Hi Jim,<\/p>/g) ?? []).length, 1)
  assert.doesNotMatch(authored.payloads[0].html, /<p>Hi Sample,<\/p>/)

  const automatic = emailFixture()
  await automatic.sendUpdatedQuoteEmail('SC-TEST', inputs, { low: 150, high: 150 }, {
    message: 'Here is your updated quote.',
    messageHtml: '<p>Here is your updated quote.</p>',
  })
  assert.equal((automatic.payloads[0].html.match(/<p>Hi Sample,<\/p>/g) ?? []).length, 1)
})

test('direct final sends resolve CC and empty deduped CC does not send an empty provider header', async () => {
  const fixture = emailFixture({ cc: [] })
  await fixture.sendUpdatedQuoteEmail('SC-TEST', inputs, { low: 150, high: 150 })
  assert.equal(fixture.lookups.length, 1)
  assert.equal('cc' in fixture.payloads[0], false)
})

test('recipient preflight failure never contacts provider; provider rejection/uncertainty never trigger another send', async () => {
  const missing = emailFixture({ lookupError: new Error('Agent unavailable') })
  await assert.rejects(missing.sendQuoteEmail('SC-TEST', inputs, { totalLow: 100, totalHigh: 120 }), /Agent unavailable/)
  await assert.rejects(missing.sendUpdatedQuoteEmail('SC-TEST', inputs, { low: 100, high: 100 }), /Agent unavailable/)
  await assert.rejects(missing.sendScopeOfWorksEmail('SC-TEST', inputs), /Agent unavailable/)
  assert.equal(missing.payloads.length, 0)
  const rejected = emailFixture({ providerResult: { error: { name: 'validation_error', message: 'Rejected' } } })
  await assert.rejects(rejected.sendUpdatedQuoteEmail('SC-TEST', inputs, { low: 100, high: 100 }), rejected.EmailProviderRejectedError)
  assert.equal(rejected.payloads.length, 1)
  const unknown = emailFixture({ providerThrow: new Error('Timeout') })
  await assert.rejects(unknown.sendUpdatedQuoteEmail('SC-TEST', inputs, { low: 100, high: 100 }), /Timeout/)
  assert.equal(unknown.payloads.length, 1)
})

function finalRouteFixture(kind, options = {}) {
  const calls = []
  const { QuoteAgentEmailError } = recipientFixture()
  class EmailProviderRejectedError extends Error {}
  const finalDocument = { inputs: options.finalInputs ?? inputs, version: 2, displayPrice: { low: 100, high: 100 }, firmQuoteDraft: { machineClean: options.offer } }
  const quote = { id: 'quote-id', quoteRef: 'SC-TEST', inputs, workflowColumnsAvailable: true, finalDocument, firmQuoteDraft: { status: options.acceptedQuote ? 'accepted' : 'reviewed' }, status: options.acceptedQuote ? 'accepted' : 'pending', hasPreviousQuoteEmail: options.previousEmail === true, sentAt: options.alreadySent ? '2026-11-27' : null }
  const config = { assignees: [{ id: 'regional', name: 'Sample Agent', active: true }] }
  const exports = loadTs(kind === 'admin'
    ? 'src/app/api/admin/quotes/[ref]/send/route.ts'
    : 'src/app/api/availability-agent/[assigneeId]/quotes/[ref]/send/route.ts', {
    'next/server': { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    'node:crypto': { randomUUID: () => 'attempt-id' },
    '@/lib/htmlEscape': { escapeHtml },
    '@/lib/richEmailServer': richEmail,
    '@/lib/adminAuth': { isAuthorizedAdminRequest: () => options.authorized !== false, getAdminSessionIdentityFromRequest: () => ({ id: 'staff', username: 'Staff' }) },
    '@/lib/availabilityAgentAuth': { isAuthorizedAvailabilityAgentRequest: async () => options.authorized !== false },
    '@/lib/availability': { getAvailabilityConfig: async () => config, getAvailabilityAssignee: () => config.assignees[0] },
    '@/lib/clientCrmPolicy': crmPolicy,
    '@/lib/clientCrmQuoteAccess': { canAvailabilityAgentAccessQuote: async () => options.inRegion !== false },
    '@/lib/staffAccounts': { getStaffAccountById: async () => null },
    '@/lib/quoteWorkflow': { getFinalQuoteReadiness: () => ({ ready: true }) },
    '@/lib/machineClean': machineClean,
    '@/lib/finalQuoteSendPolicy': sendPolicy,
    '@/lib/quoteSmsRequest': { recordQuoteSmsRequest: async input => { calls.push(['permission', input]); if (options.permissionError) throw new Error('Database unavailable'); return true } },
    '@/lib/quoteEmailRecipients': { QuoteAgentEmailError, getQuoteEmailRouting: async () => {
      calls.push('resolve')
      if (options.noAgent) throw new QuoteAgentEmailError('Assign an active agent with a valid email address before sending this quote.')
      return { cc: ['responsible@example.com'], replyTo: 'responsible@example.com' }
    } },
    '@/lib/email': { EmailProviderRejectedError, buildUpdatedQuoteEmail: async (...args) => { calls.push(['preview', ...args]); return { to: args[3].to, subject: 'Preview', html: '<p>Rendered</p>' } }, sendUpdatedQuoteEmail: async (...args) => {
      await args[3]?.archiveBeforeSend?.({subject:'Exact',html:'Exact'})
      calls.push(['send', ...args])
      if (options.rejected) throw new EmailProviderRejectedError('Rejected')
      if (options.uncertain) throw new Error('Timeout')
      return { id: 'provider-id' }
    } },
    '@/lib/quoteWorkflowData': {
      archiveFinalQuoteEmail: async () => { calls.push('archive'); if (options.archiveError) throw new Error('Archive failed') },
      getQuoteWorkflowByRef: async () => quote,
      createFinalQuoteSendAttempt: async () => { calls.push('claim'); return options.claimed !== false },
      getPublicQuoteWorkflowByRef: async () => ({ ...quote, ...finalDocument, finalDocument: options.replacedAfterClaim ? { ...finalDocument, version: 3 } : finalDocument }),
      recordFinalQuoteProviderAccepted: async (...args) => { calls.push(['accepted', ...args]) },
      completeFinalQuoteSend: async () => { calls.push('complete'); return { sentAt: '2026-09-17' } },
      recordFinalQuoteSendFailure: async (...args) => { calls.push(['failed', ...args]) },
    },
  })
  const request = { json: async () => ({ to: options.recipient ?? inputs.email, previewOnly: options.previewOnly, expectedDocumentVersion: options.version, quoteRequestConfirmed: options.confirmed, cc: 'attacker@example.com', agentCc: ['attacker@example.com'], machineClean: { method: 'extraction', sqm: 32 } }) }
  return { calls, run: () => exports.POST(request, { params: Promise.resolve({ assigneeId: 'regional', ref: 'SC-TEST' }) }) }
}

for (const kind of ['admin', 'agent']) {
  test(`${kind} quote preview and send honour the saved offer only and reject missing or stale versions`, async () => {
    const offer = { method: 'scrub', sqm: 100, area: 'Reception tiles' }
    for (const previewOnly of [true, false]) {
      const action = previewOnly ? 'preview' : 'send'
      for (const saved of [offer, undefined]) {
        const fixture = finalRouteFixture(kind, { offer: saved, previewOnly, version: 2 })
        assert.equal((await fixture.run()).status, 200)
        const options = fixture.calls.find(call => Array.isArray(call) && call[0] === action)[4]
        assert.deepEqual(options.machineClean, saved)
        if (previewOnly) assert.deepEqual(fixture.calls.map(c => Array.isArray(c) ? c[0] : c), ['resolve', 'preview'])
      }
      for (const invalid of [
        { version: undefined }, { version: 1 }, { offer: { ...offer, sqm: 101 } },
        { finalInputs: { ...inputs, city: 'sydney' } }, { finalInputs: { ...inputs, isSpringClean: true } },
      ]) {
        const fixture = finalRouteFixture(kind, { offer, version: 2, previewOnly, confirmed: true, ...invalid })
        assert.equal((await fixture.run()).status, 409)
        assert.deepEqual(fixture.calls, [])
      }
    }
    const changed = finalRouteFixture(kind, { offer, version: 2, replacedAfterClaim: true })
    assert.equal((await changed.run()).status, 500)
    assert.deepEqual(changed.calls.map(c => Array.isArray(c) ? c[0] : c), ['resolve', 'claim', 'failed'])
  })

  test(`${kind} quote send resolves CC before claim and ignores requested CC addresses`, async () => {
    const fixture = finalRouteFixture(kind)
    const response = await fixture.run()
    assert.equal(response.status, 200)
    assert.equal(response.body.status, 'sent')
    assert.deepEqual(fixture.calls.slice(0, 2), ['resolve', 'claim'])
    const sends = fixture.calls.filter(Array.isArray).filter((call) => call[0] === 'send')
    assert.equal(sends.length, 1)
    assert.deepEqual([...sends[0][4].agentCc], ['responsible@example.com'])
    assert.equal(sends[0][4].agentReplyTo, 'responsible@example.com')
    assert.ok(fixture.calls.some((call) => Array.isArray(call) && call[0] === 'accepted' && call[2] === 'provider-id'))
    assert.equal(fixture.calls.at(-1), 'complete')
  })

  test(`${kind} missing-agent failure occurs before claim and remains safely retryable`, async () => {
    const fixture = finalRouteFixture(kind, { noAgent: true })
    const response = await fixture.run()
    assert.equal(response.status, 500)
    assert.match(response.body.error, /Assign an active agent/)
    assert.equal(response.body.reconciliationRequired, false)
    assert.equal(response.body.providerAccepted, false)
    assert.deepEqual(fixture.calls, ['resolve'])
  })

  test(`${kind} provider outcomes keep existing retry and reconciliation protection`, async () => {
    const rejected = finalRouteFixture(kind, { rejected: true })
    const rejection = await rejected.run()
    assert.equal(rejection.status, 502)
    assert.equal(rejection.body.reconciliationRequired, false)
    assert.ok(rejected.calls.some((call) => Array.isArray(call) && call[0] === 'failed' && call[2] === 'provider_rejected'))
    const uncertain = finalRouteFixture(kind, { uncertain: true })
    const unresolved = await uncertain.run()
    assert.equal(unresolved.status, 409)
    assert.equal(unresolved.body.reconciliationRequired, true)
    assert.equal(uncertain.calls.some((call) => Array.isArray(call) && call[0] === 'failed'), false)
    assert.equal(uncertain.calls.filter((call) => Array.isArray(call) && call[0] === 'send').length, 1)
    const duplicate = finalRouteFixture(kind, { claimed: false })
    assert.equal((await duplicate.run()).status, 409)
    assert.deepEqual(duplicate.calls, ['resolve', 'claim'])
  })

  test(`${kind} unauthorized request cannot resolve recipients or send a quote`, async () => {
    const fixture = finalRouteFixture(kind, { authorized: false })
    assert.equal((await fixture.run()).status, 401)
    assert.deepEqual(fixture.calls, [])
  })
}

test('out-of-region agent cannot resolve recipients or send a quote', async () => {
  const fixture = finalRouteFixture('agent', { inRegion: false })
  assert.equal((await fixture.run()).status, 403)
  assert.deepEqual(fixture.calls, [])
})

async function publicQuoteFixture(options = {}) {
  const engine = await import('../src/lib/quoteEngine.ts')
  const workflow = await import('../src/lib/quoteWorkflow.ts')
  const { DEFAULT_QUOTE_PRICING_CONFIG } = await import('../src/lib/pricing.ts')
  const { DEFAULT_QUOTE_ROOM_TYPE_CONFIG } = await import('../src/lib/roomTypeConfig.ts')
  const { QuoteAgentEmailError } = recipientFixture()
  const calls = []
  class ClientCrmError extends Error {}
  const { POST } = loadTs('src/app/api/quote/route.ts', {
    '@/lib/auditLog': { writeAuditLog: async () => {} },
    '@/lib/securityInput': await import('../src/lib/securityInput.ts'),
    '@/lib/quoteSmsNotice': { QUOTE_SMS_NOTICE_VERSION: '2026-10-06' },
    '@/lib/quoteSmsRequest': {
      recordQuoteSmsRequest: async input => { calls.push(['permission', input]); if(options.permissionError) throw new Error('Unavailable'); return true },
      recordRemoteQuoteEmail: async input => { calls.push(['queue', input]); if(options.queueError) throw new Error('Unavailable'); return true },
    },
    '@/lib/smsAlerts': { smsAlert: async code => calls.push(['alert', code]) },
    '@/lib/htmlEscape': { escapeHtml },
    '@/lib/quoteBookingAccess': { createQuoteBookingHandoffToken: async () => 'booking-token', createQuoteCapability: async () => 'document-token' },
    'next/server': { NextResponse: { json: (body, init = {}) => ({ body, status: init.status ?? 200 }) } },
    '@/lib/quoteEngine': { ...engine, generateQuoteRef: () => 'SC-TEST' },
    '@/lib/quoteWorkflow': workflow,
    '@/lib/pricing': { getQuotePricingConfig: async () => DEFAULT_QUOTE_PRICING_CONFIG },
    '@/lib/roomTypeConfig': { getQuoteRoomTypeConfig: async () => DEFAULT_QUOTE_ROOM_TYPE_CONFIG },
    '@/lib/publicRoomScope': scope,
    '@/lib/supabase': { getAdminSupabase: () => ({ from: () => ({ insert: () => {
      calls.push('save quote')
      return { select: () => ({ single: async () => ({ data: options.saveError ? null : { id: 'quote-id' }, error: options.saveError ? new Error('Database failed') : null }) }) }
    } }) }) },
    '@/lib/email': { sendQuoteEmail: async () => {
      if(options.emailError) throw new QuoteAgentEmailError('More than one agent covers this quote. Assign the responsible agent in CRM before sending.')
      calls.push('email accepted'); return 'remote-provider-id'
    } },
    '@/lib/quoteEmailRecipients': { QuoteAgentEmailError },
    '@/lib/adminNotifications': { createAdminNotification: async () => { calls.push('notify admin') } },
    '@/lib/clientCrmData': {
      ClientCrmError, resolvePublicSubmissionClient: async () => ({ id: 'client-id' }), syncOnlineQuoteCrmOpportunity: async () => {},
    },
    '@/lib/abuseProtection': Object.fromEntries([
      'limitString', 'rateLimit', 'rateLimitValue', 'rejectCrossOriginMutation', 'rejectLargePayload', 'validatePublicSubmission',
    ].map((name) => [name, () => null])),
  })
  return { calls, run: body => POST({ json: async () => ({ ...inputs, ...body }) }) }
}

test('public quote remains available online and preserves admin notification when agent setup prevents email', async () => {
  const {calls, run} = await publicQuoteFixture({ emailError: true })
  const response = await run({})
  assert.equal(response.status, 200)
  assert.equal(response.body.success, true)
  assert.equal(response.body.quoteRef, 'SC-TEST')
  assert.equal(response.body.emailSent, false)
  assert.ok(response.body.result)
  assert.match(response.body.emailError, /quote is ready online/)
  assert.doesNotMatch(response.body.emailError, /agent|CRM|assigned/i)
  assert.deepEqual(calls, ['save quote', 'notify admin'])
})


test('public quote, scope and booking email text cannot inject HTML into captured messages', async () => {
  const fixture = emailFixture()
  const injected = { ...inputs, contactName: '<img src=x>', businessName: '<b>spoof</b>', address: '<iframe>x</iframe>',
    suburb: '<script>bad</script>', phone: '<svg>phone</svg>', postcode: '2000', preferredStartDate: '2026-10-04',
    preferredInspectionSlotLabel: '<a href="https://evil.test">click</a>', preferredInspectionAssigneeId: undefined,
  }
  await fixture.sendQuoteEmail('SC-TEST', injected, { totalLow: 100, totalHigh: 120 })
  await fixture.sendScopeOfWorksEmail('SC-TEST', injected)
  await fixture.sendBookingConfirmationEmail('BK-TEST', injected)
  assert.equal(fixture.payloads.length, 4)
  for (const email of fixture.payloads) {
    assert.doesNotMatch(email.html, /<img src=x>|<b>spoof|<iframe>|<script>|<svg>|href="https:\/\/evil.test"/)
    assert.match(email.html, /&lt;img/)
  }
})

for (const kind of ['admin', 'agent']) {
  test(`${kind} records a confirmed quote request before the email send, without inventing express consent`, async () => {
    const f = finalRouteFixture(kind, {confirmed:true})
    assert.equal((await f.run()).status,200)
    const index=f.calls.findIndex(c => c[0]==='permission')
    assert.ok(index >= 0 && index < f.calls.indexOf('claim'))
    assert.equal(f.calls[index][1].source,'agent_request')
    assert.equal(f.calls[index][1].quoteRef,'SC-TEST')
    assert.equal(f.calls[index][1].phone,inputs.phone)
    assert.equal(f.calls[index][1].actorId,kind==='admin'?'staff':'regional')
    const legacy=finalRouteFixture(kind)
    await legacy.run()
    assert.equal(legacy.calls.some(c => c[0]==='permission'),false)
    const unauth=finalRouteFixture(kind,{confirmed:true,authorized:false})
    assert.equal((await unauth.run()).status,401)
    assert.equal(unauth.calls.length,0)
  })
  test(`${kind} fails safely before email if a requested permission record cannot be saved`, async () => {
    const f=finalRouteFixture(kind,{confirmed:true,permissionError:true})
    assert.equal((await f.run()).body.providerAccepted,false)
    assert.equal(f.calls.some(c => c==='claim'||c[0]==='send'),false)
  })
}
test('out-of-region agents cannot record a quote request',async()=>{
  const f=finalRouteFixture('agent',{confirmed:true,inRegion:false})
  assert.equal((await f.run()).status,403)
  assert.equal(f.calls.length,0)
})
test('online request permission precedes email; only provider acceptance can queue its SMS',async()=>{
  const f=await publicQuoteFixture()
  const response=await f.run({smsQuoteNoticeVersion:'2026-10-06'})
  assert.equal(response.body.emailSent,true)
  const permission=f.calls.find(c=>c[0]==='permission'), queued=f.calls.find(c=>c[0]==='queue')
  assert.equal(permission[1].allowed,true)
  assert.equal(permission[1].source,'online_request')
  assert.equal(permission[1].actorId,'online_customer')
  assert.equal(queued[1].providerMessageId,'remote-provider-id')
  assert.ok(f.calls.indexOf(permission)<f.calls.indexOf('email accepted'))
  assert.ok(f.calls.indexOf(queued)>f.calls.indexOf('email accepted'))
  const failed=await publicQuoteFixture({emailError:true})
  assert.equal((await failed.run({smsQuoteNoticeVersion:'2026-10-06'})).body.emailSent,false)
  assert.equal(failed.calls.some(c=>c[0]==='queue'),false)
})
test('online email-only preference is recorded and old forms cannot silently acquire permission',async()=>{
  const f=await publicQuoteFixture()
  await f.run({smsQuoteNoticeVersion:'2026-10-06',smsQuoteEmailOnly:true})
  assert.equal(f.calls.find(c=>c[0]==='permission')[1].allowed,false)
  const legacy=await publicQuoteFixture()
  await legacy.run({smsQuoteNoticeVersion:'old'})
  assert.equal(legacy.calls.some(c=>c[0]==='permission'),false)
  const invalid=await publicQuoteFixture()
  assert.equal((await invalid.run({smsQuoteEmailOnly:'false'})).status,400)
  assert.equal(invalid.calls.length,0)
})
test('SMS persistence failure does not repeat or misreport a successful online email',async()=>{
  for(const failure of ['permissionError','queueError']) {
    const f=await publicQuoteFixture({[failure]:true})
    const response=await f.run({smsQuoteNoticeVersion:'2026-10-06'})
    assert.equal(response.body.emailSent,true)
    assert.equal(response.body.emailError,null)
    assert.equal(f.calls.filter(c=>c==='email accepted').length,1)
    assert.ok(f.calls.some(c=>c[0]==='alert'))
  }
  const failedSave=await publicQuoteFixture({saveError:true})
  await failedSave.run({smsQuoteNoticeVersion:'2026-10-06'})
  assert.equal(failedSave.calls.some(c=>['permission','queue'].includes(c[0])),false)
})
test('quote email returns the accepted provider ID and includes SMS terms for remote and final quotes',async()=>{
  const f=emailFixture()
  assert.equal(await f.sendQuoteEmail('SC-TEST',inputs,{totalLow:100,totalHigh:120}),'provider-id')
  await f.sendUpdatedQuoteEmail('SC-TEST',inputs,{low:100,high:120})
  for(const payload of f.payloads) {
    assert.match(payload.html,/Reply STOP/)
    assert.match(payload.html,/https:\/\/example.com\/terms/)
    assert.match(payload.html,/unrelated marketing/)
  }
})


test('final quote preview shares the sent renderer without issuing access or sending', async () => {
 const f=emailFixture()
 const options={agentCc:['agent@example.com'],subject:'Preview test',message:'Hello client',messageHtml:'<p>Hello <strong>client</strong></p>',includeConsumablesCatalogue:true}
 const preview=await f.buildUpdatedQuoteEmail('SC-TEST',inputs,{low:140,high:140},options)
 assert.equal(f.capabilities.length,0);assert.equal(f.payloads.length,0)
 assert.match(preview.html,/<strong>client<\/strong>/);assert.match(preview.html,/View Consumables Pricing/)
 await f.sendUpdatedQuoteEmail('SC-TEST',inputs,{low:140,high:140},options)
 assert.equal(f.capabilities.length,1);assert.equal(f.payloads.length,1)
 assert.equal(f.payloads[0].html.replaceAll('&access=document-token',''),preview.html)
 assert.equal(f.payloads[0].subject,preview.subject)
})
test('reviewed machine clean appears once in preview, archive and provider email independently of the rich message', async () => {
  for (const offer of [
    { method: 'scrub', sqm: 100, area: 'Tiles & foyer <sample>' },
    { method: 'extraction', sqm: 42.25, area: 'Boardroom carpet' },
  ]) {
    const f = emailFixture()
    let archived
    const options = {
      machineClean: offer, messageHtml: '<p>Custom <strong>wording</strong></p>',
      includeConsumablesCatalogue: true, archiveBeforeSend: async payload => { archived = payload.html },
    }
    const price = { low: 140, high: 140 }
    const preview = await f.buildUpdatedQuoteEmail('SC-TEST', inputs, price, options)
    assert.equal(f.capabilities.length, 0)
    assert.equal(f.payloads.length, 0)
    assert.equal(archived, undefined)
    assert.equal(preview.html.split('Free machine clean · $0.00').length, 2)
    assert.ok(preview.html.includes(escapeHtml(machineClean.machineCleanDescription(offer))))
    assert.ok(preview.html.includes(escapeHtml(offer.area)))
    assert.ok(preview.html.includes(String(offer.sqm)))
    assert.match(preview.html, /Commercial Deep Cleans/)
    assert.match(preview.html, /Custom <strong>wording<\/strong>/)
    assert.match(preview.html, /View Consumables Pricing/)
    assert.match(preview.html, /\$140/)
    assert.doesNotMatch(preview.html, /Tiles & foyer|<sample>/)
    await f.sendUpdatedQuoteEmail('SC-TEST', inputs, price, options)
    assert.equal(f.payloads.length, 1)
    assert.equal(archived, f.payloads[0].html)
    assert.equal(archived.replaceAll('&access=document-token', ''), preview.html)
  }
})
for (const kind of ['admin','agent']) {
 test(`${kind} preview does not record consent, claim a send or contact provider`, async () => {
  const f=finalRouteFixture(kind,{previewOnly:true,confirmed:true});const response=await f.run()
  assert.equal(response.status,200);assert.equal(response.body.preview.to,inputs.email)
  assert.equal(f.calls.find(c=>Array.isArray(c)&&c[0]==='preview')[4].agentReplyTo,'responsible@example.com')
  assert.deepEqual(f.calls.map(c=>Array.isArray(c)?c[0]:c),['resolve','preview'])
 })
 test(`${kind} preview retains authentication and recipient protection`, async () => {
  for(const options of [{authorized:false},{recipient:'other@example.com'},...(kind==='agent'?[{inRegion:false}]:[])]) {
   const f=finalRouteFixture(kind,{previewOnly:true,...options});assert.ok((await f.run()).status>=400)
   assert.ok(!f.calls.some(c=>Array.isArray(c)&&c[0]==='preview'))
  }
 })
}


test('partner booking notes are escaped and sent only to admin and the selected agent',async()=>{
 const fixture=emailFixture()
 await fixture.sendBookingConfirmationEmail('BK-FIXTURE',{...inputs,preferredStartDate:'2026-11-09',inspectionBookingSource:'partner',preferredInspectionAssigneeId:'agent',notes:'Private <script> note\nSecond line'})
 assert.equal(fixture.payloads.length,2)
 const [client,staff]=fixture.payloads
 assert.equal(client.to,inputs.email)
 assert.equal(client.reply_to,'agent@example.com')
 assert.doesNotMatch(client.html,/Private|Second line|Internal appointment notes/)
 assert.deepEqual([...staff.to],['admin@example.com','agent@example.com'])
 assert.match(staff.html,/Private &lt;script&gt; note<br>Second line/)
 assert.doesNotMatch(staff.html,/<script>/)
})

test('booking client reply-to follows the exact assigned agent, not the state priority or another agent', async () => {
  const assignees = [
    { id: 'nsw-first', email: 'first@example.test', city: 'sydney', bookingPriority: 1 },
    { id: 'nsw-second', email: ' SECOND@example.test ', city: 'sydney', bookingPriority: 100 },
    { id: 'vic', email: 'vic@example.test', city: 'melbourne', bookingPriority: 1 },
  ]
  for (const agent of assignees) {
    for (const source of ['partner', 'crm_manual', undefined]) {
      const fixture = emailFixture({ assignees })
      await fixture.sendBookingConfirmationEmail('BK-REPLY', {
        ...inputs, city: agent.city, inspectionBookingSource: source, preferredInspectionAssigneeId: agent.id,
      })
      const [client, staff] = fixture.payloads
      assert.equal(client.reply_to, agent.email.trim().toLowerCase())
      assert.equal(client.to, inputs.email)
      assert.equal(client.from, 'quotes@example.com')
      assert.equal(client.cc, undefined)
      assert.equal(client.attachments.length, 1)
      assert.deepEqual([...staff.to], ['admin@example.com', agent.email.trim().toLowerCase()])
    }
  }
})

test('bookings without a usable assigned mailbox retain the admin reply fallback', async () => {
  for (const options of [
    { id: undefined },
    { id: 'missing', assignees: [] },
    { id: 'agent', assignees: [{ id: 'agent', email: 'invalid' }] },
    { id: 'agent', assignees: [{ id: 'agent', email: '<bad@example.test>' }] },
    { id: 'agent', availabilityError: new Error('Synthetic config outage') },
  ]) {
    const fixture = emailFixture(options)
    await fixture.sendBookingConfirmationEmail('BK-FALLBACK', { ...inputs, preferredInspectionAssigneeId: options.id })
    assert.equal(fixture.payloads[0].reply_to, 'admin@example.com')
    assert.deepEqual([...fixture.payloads[1].to], ['admin@example.com'])
  }
})

test('linked owner and manager quote assignments use their email and require an active matching regional profile', async () => {
 for (const role of ['owner','manager']) {
  const rows={crm_opportunities:{assigned_staff_id:'staff'},admin_staff_accounts:{active:true,role,email:'owner@example.com',availability_assignee_id:'regional'}}
  const good=recipientFixture({opportunityId:'opportunity',rows})
  assert.deepEqual([...await good.getQuoteAgentCc('SC-TEST',inputs)],['owner@example.com'])
  for(const profile of [[],[{...regionalAgent,active:false}],[{...regionalAgent,city:'sydney'}]]) {
   const bad=recipientFixture({opportunityId:'opportunity',rows,config:configFor(profile)})
   await assert.rejects(()=>bad.getQuoteAgentCc('SC-TEST',inputs),/Assign an active agent/)
  }
 }
})

test('quote routing retains reply address when assigned staff is also recipient', async () => {
 const fixture=recipientFixture()
 const routing=await fixture.getQuoteEmailRouting('SC-TEST',inputs,'regional@example.com')
 assert.deepEqual([...routing.cc],[])
 assert.equal(routing.replyTo,'regional@example.com')
})
test('quote previews and sends use assigned reply address and first-name greeting', async () => {
 const fixture=emailFixture()
 const recipient={...inputs,contactName:'  Rhonda Neligan  '}
 const preview=await fixture.buildUpdatedQuoteEmail('SC-TEST',recipient,{low:200,high:200})
 assert.equal(preview.replyTo,'agent@example.com')
 assert.match(preview.html,/Hi Rhonda,/)
 assert.doesNotMatch(preview.html,/Hi Rhonda Neligan/)
 await fixture.sendUpdatedQuoteEmail('SC-TEST',recipient,{low:200,high:200})
 assert.equal(fixture.payloads[0].reply_to,preview.replyTo)
 await fixture.sendQuoteEmail('SC-TEST',recipient,{totalLow:200,totalHigh:200})
 await fixture.sendScopeOfWorksEmail('SC-TEST',recipient,'final')
 for(const email of fixture.payloads) {
  assert.equal(email.reply_to,'agent@example.com')
  assert.match(email.html,/Hi Rhonda,/)
 }
})

test('quote terms PDF matches the download and accompanies previews, final sends, initial quotes and scope resends', async () => {
  const fixture = emailFixture()
  const validUntil = '2026-12-16T01:00:00.000Z'
  const pdf = readFileSync(new URL('../public/documents/' + quoteTermsPdf.filename, import.meta.url))
  const preview = await fixture.buildUpdatedQuoteEmail('SC-TEST', inputs, { low: 200, high: 200 }, { validUntil })
  assert.match(preview.html, /16 December 2026/)
  assert.match(preview.html, /quote-terms\/2026-11-16/)
  assert.deepEqual(Buffer.from(preview.attachments[0].content, 'base64'), pdf)
  assert.equal(fixture.payloads.length, 0)
  assert.equal(fixture.capabilities.length, 0)
  let archived
  await fixture.sendUpdatedQuoteEmail('SC-TEST', inputs, { low: 200, high: 200 }, { validUntil, archiveBeforeSend: async payload => { archived = payload } })
  await fixture.sendQuoteEmail('SC-TEST', inputs, { totalLow: 200, totalHigh: 200 }, undefined, validUntil)
  await fixture.sendScopeOfWorksEmail('SC-TEST', inputs, 'final', validUntil)
  for (const payload of fixture.payloads) {
    assert.equal(payload.attachments.length, 1)
    assert.deepEqual(Buffer.from(payload.attachments[0].content, 'base64'), pdf)
    assert.match(payload.html, /16 December 2026/)
    assert.match(payload.html, /Quote &amp; Service Terms/)
  }
  assert.equal(archived.attachments[0].content, fixture.payloads[0].attachments[0].content)
})

test('quote validity displays a saved expiry without renewing it on resend', () => {
  assert.match(quoteTerms.quoteValidityLabel('2020-01-01T00:00:00Z'), /1 January 2020/)
  assert.equal(quoteTerms.quoteValidityLabel(null), 'Valid for 30 days from the quote issue date.')
  assert.equal(quoteTerms.quoteValidityLabel('bad'), quoteTerms.quoteValidityLabel(null))
})

for (const kind of ['admin', 'agent']) {
  test(`${kind} accepted revision preview is read-only and version-bound`, async () => {
    const fixture = finalRouteFixture(kind, { acceptedQuote: true, version: 2, previewOnly: true })
    assert.equal((await fixture.run()).status, 200)
    assert.equal(fixture.calls.includes('claim'), false)
    assert.equal(fixture.calls.some(c => Array.isArray(c) && ['send', 'permission'].includes(c[0])), false)
  })
  test(`${kind} accepted revision send keeps accepted status`, async () => {
    const fixture = finalRouteFixture(kind, { acceptedQuote: true, version: 2 })
    assert.equal((await fixture.run()).body.status, 'accepted')
    assert.equal(fixture.calls.includes('complete'), true)
  })
  test(`${kind} accepted revision rejects stale/missing versions, already sent and unresolved deliveries`, async () => {
    for (const options of [{ version: 1 }, {}, { version: 2, alreadySent: true }, { version: 2, claimed: false }]) {
      const fixture = finalRouteFixture(kind, { acceptedQuote: true, ...options })
      assert.equal((await fixture.run()).status, 409)
      assert.equal(fixture.calls.some(c => Array.isArray(c) && c[0] === 'send'), false)
    }
  })
}

for (const isUpdate of [false, true]) {
  test(`quote email uses consistent ${isUpdate ? 'updated' : 'first'} wording`, async () => {
    const fixture = emailFixture()
    await fixture.sendUpdatedQuoteEmail('SC-TEST', inputs, {low: 100, high: 100}, {isUpdate})
    const payload = fixture.payloads[0]
    if (isUpdate) {
      assert.match(payload.subject, /Your updated Secure Cleaning quote/)
      assert.match(payload.html, /Updated Quote/)
      assert.match(payload.html, /Updated price per visit/)
      assert.match(payload.html, /View Updated Quote/)
    } else {
      assert.equal(payload.subject, 'Your Secure Cleaning quote — SC-TEST')
      assert.doesNotMatch(payload.html, /updated/i)
      assert.match(payload.html, /Your Quote/)
      assert.match(payload.html, /Price per visit/)
      assert.match(payload.html, /View Quote/)
    }
  })
}
for (const kind of ['admin', 'agent']) {
  test(`${kind} preview and send use server-recorded previous delivery`, async () => {
    for (const previousEmail of [false,true]) for (const previewOnly of [false,true]) {
      const fixture = finalRouteFixture(kind, { previousEmail, previewOnly })
      assert.equal((await fixture.run()).status,200)
      const call=fixture.calls.find(c=>Array.isArray(c)&&c[0]===(previewOnly?'preview':'send'))
      assert.equal(call[4].isUpdate, previousEmail)
    }
  })
}
test('quote delivery history requires actual send evidence and fails closed on lookup errors', async () => {
  const tables=['quote_send_attempts','quote_final_document_versions','quotes','sms_remote_quote_emails','admin_audit_log']
  for (const evidence of [null,...tables]) {
    const queried=[]
    const {hasPreviousQuoteEmail}=loadTs('src/lib/quoteEmailHistory.ts', {
      '@/lib/supabase':{getAdminSupabase:()=>({from:table=>{
        const query={ select:()=>query,eq:()=>query,in:(_key,values)=>{assert.deepEqual([...values],['provider_accepted','finalized']);return query},not:()=>query,limit:()=>{queried.push(table);return Promise.resolve({data:table===evidence?[{id:1}]:[],error:null})} }
        return query
      }})}
    })
    assert.equal(await hasPreviousQuoteEmail('SC-TEST'),evidence!==null)
    assert.deepEqual(queried,tables)
  }
  const {hasPreviousQuoteEmail}=loadTs('src/lib/quoteEmailHistory.ts', {
    '@/lib/supabase':{getAdminSupabase:()=>({from:()=>{ const q={select:()=>q,eq:()=>q,in:()=>q,not:()=>q,limit:async()=>({data:null,error:new Error('Unavailable')})};return q }})}
  })
  await assert.rejects(hasPreviousQuoteEmail('SC-TEST'),/Unavailable/)
})
