import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'fixture'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'fixture'

const machine = await import('../src/lib/machineClean.ts')
const workflow = await import('../src/lib/quoteWorkflow.ts')
const validation = await import('../src/lib/securityInput.ts')
const { buildClientScopeReport } = await import('../src/lib/scopeOfWorks.ts')
const { toPublicQuoteDocument } = await import('../src/lib/publicQuoteDocument.ts')
const { buildCrmQuoteAttachment } = await import('../src/lib/crmQuoteAttachment.ts')
const { refreshQuotePrices } = await import('../src/lib/refreshQuotePrices.ts')
const { DEFAULT_QUOTE_ROOM_TYPE_CONFIG: config } = await import('../src/lib/roomTypeConfig.ts')
const { DEFAULT_QUOTE_PRICING_CONFIG: pricing } = await import('../src/lib/pricing.ts')
const { buildCrmQuoteDraftInputs } = await import('../src/lib/clientCrmQuoteDraft.ts')

const inputs = buildCrmQuoteDraftInputs({
  businessName: 'Example', contactName: 'Sam', email: 'sam@example.invalid', phone: '0400000000',
  city: 'melbourne', suburb: 'Richmond', postcode: '3121', address: 'Example', cleaningFrequency: 'weekly',
})
const offer = { method: 'scrub', sqm: 100, area: 'Reception tiles' }
const standard = { ...workflow.createDefaultFirmQuoteDraft(inputs, config), status: 'reviewed', finalPerVisit: '325' }
const result = workflow.buildFirmQuotePreview(standard, pricing, config)
const dto = (draft, variant) => toPublicQuoteDocument({
  inputs, firmQuoteDraft: draft, quoteRef: 'SC-FIXTURE', result: result.calculated, displayPrice: { isFirm: true }
}, variant)
const allowed = machineClean => validation.validWorkflowInput({ firmQuoteDraft: { machineClean } })

test('the machine clean is opt-in, strictly validated and never an instant quote option', () => {
  assert.equal('machineClean' in standard, false)
  assert.equal(validation.validPublicQuoteInput({ ...inputs, machineClean: offer }), false)
  assert.equal(validation.validWorkflowInput({ firmQuoteDraft: { revisedInputs: { ...inputs, machineClean: offer } } }), false)
  for (const value of [true, null, {}, [], { method: 'scrub' }, { sqm: 22 }, { ...offer, method: 'both' },
    { ...offer, price: 0 }, { ...offer, area: 'a'.repeat(81) }, { ...offer, area: 'a\nb' },
    ...['100', 0, -2, NaN, Infinity, 0.001, 12.345, 100.01].map(sqm => ({ ...offer, sqm }))]) {
    assert.equal(allowed(value), false)
    assert.equal(workflow.parseFirmQuoteDraft({ machineClean: value }, inputs).machineClean, undefined)
  }
  for (const sqm of [0.01, 32.5, 77.77, 100]) assert.equal(allowed({ method: 'extraction', sqm }), true)
})

test('save, refresh prices, review, then remove without changing the regular fee or draft scope', () => {
  for (const choice of [offer, { method: 'extraction', sqm: 72.25 }]) {
    const draft = workflow.parseFirmQuoteDraft(JSON.parse(JSON.stringify({ ...standard, machineClean: choice })), inputs, config)
    assert.deepEqual(draft.machineClean, choice)
    assert.deepEqual(workflow.buildFirmQuotePreview(draft, pricing, config), result)
    assert.deepEqual(refreshQuotePrices(draft, config, true).draft.machineClean, choice)
    assert.equal(workflow.getFinalQuoteReadiness(draft).ready, true)
    assert.deepEqual(dto(draft, 'final').machineClean, choice)
    assert.equal('machineClean' in dto(draft, 'remote_review'), false)
    const removed = workflow.parseFirmQuoteDraft(JSON.parse(JSON.stringify({ ...draft, machineClean: undefined })), inputs)
    assert.equal('machineClean' in dto(removed, 'final'), false)
    assert.equal(removed.finalPerVisit, '325')
    assert.equal(removed.inclusions, '')
    assert.deepEqual(buildClientScopeReport('SC', inputs, result.calculated, removed, config).selectedOptions, [])
  }
})

test('customer scope and the CRM saved-version attachment show the approved clean once', () => {
  const revisedInputs = { ...inputs, addOns: { ...inputs.addOns, carpetSteam: true } }
  const draft = { ...standard, revisedInputs, machineClean: { method: 'extraction', sqm: 89.5, area: 'Meeting room' } }
  const scope = buildClientScopeReport('SC', revisedInputs, result.calculated, draft, config)
  assert.equal(scope.selectedOptions.filter(o => o.includes('$0.00')).length, 1)
  assert.match(scope.selectedOptions[0], /carpet extraction for 89\.5 m² \(Meeting room\)/)
  assert.match(scope.selectedOptions[1], /Additional carpet cleaning/)
  const sent = '2026-12-22T10:00:00Z'
  const pdf = buildCrmQuoteAttachment({ id: 'demo', quote_ref: 'SC', document_version: 1, finalized_at: sent,
    document_snapshot: { version: 1, inputs: revisedInputs, result: result.calculated, firmQuoteDraft: draft, roomTypeConfig: config, reviewedAt: sent } })
  assert.match(pdf.content.toString(), /Free machine clean - \$0.00/)
  assert.match(pdf.content.toString(), /89\.5 m2/)
})

test('Melbourne regular service cannot be inferred from an edited city or a one-off job', () => {
  for (const revisedInputs of [{ ...inputs, city: 'sydney' }, { ...inputs, isSpringClean: true }, { ...inputs, frequency: 'once_off' }]) {
    assert.equal(workflow.getFinalQuoteReadiness({ ...standard, revisedInputs, machineClean: offer }).ready, false)
  }
  assert.equal(machine.machineCleanEligible(inputs, 'brisbane'), false)
})

// Run both actual save routes against an isolated store. No real database or mail calls.
for (const endpoint of ['admin', 'availability-agent/[assigneeId]']) {
  test(endpoint + ' saves the selection, rejects spoofed eligibility and returns the first reviewed version', async () => {
    const writes = []
    const quote = { status: 'pending', inputs, firmQuoteDraft: { ...standard, status: 'draft' }, workflowColumnsAvailable: true }
    const deps = {
      'next/server': { NextResponse: { json: (body, init) => ({ body, status: init?.status ?? 200 }) } },
      '@/lib/abuseProtection': { rejectLargePayload: async () => null },
      '@/lib/adminAuth': { isAuthorizedAdminRequest: async () => true, getAdminSessionIdentityFromRequest: async () => endpoint === 'admin' ? { id: '1', username: 'Editor' } : null },
      '@/lib/availabilityAgentAuth': { isAuthorizedAvailabilityAgentRequest: async () => true },
      '@/lib/clientCrmQuoteAccess': { canAvailabilityAgentAccessQuote: async () => true },
      '@/lib/staffAccounts': {},
      '@/lib/availability': { getAvailabilityConfig: async () => ({}), getAvailabilityAssignee: () => ({ id: '1', name: 'Agent' }) },
      '@/lib/securityInput': validation, '@/lib/machineClean': machine, '@/lib/quoteWorkflow': workflow,
      '@/lib/quoteWorkflowData': {
        getQuoteWorkflowByRef: async () => quote, QuoteWorkflowConflictError: class extends Error {},
        saveQuoteWorkflowByRef: async (_ref, _report, draft) => writes.push(draft),
        reviewQuoteWorkflowByRef: async (_ref, _report, draft) => { writes.push(draft); return { version: 1 } },
      },
      '@/lib/roomTypeConfig': { getQuoteRoomTypeConfig: async () => config },
      '@/lib/pricing': { getQuotePricingConfig: async () => pricing },
    }
    const code = readFileSync(new URL('../src/app/api/' + endpoint + '/quotes/[ref]/workflow/route.ts', import.meta.url), 'utf8')
    const module = { exports: {} }
    vm.runInNewContext(ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText,
      { exports: module.exports, require: name => { assert.ok(deps[name], name); return deps[name] }, console })
    const run = (patch = {}) => module.exports.POST({ json: async () => JSON.parse(JSON.stringify({ firmQuoteDraft: { ...standard, machineClean: offer, ...patch } })) },
      { params: Promise.resolve({ ref: 'SC', assigneeId: '1' }) })
    assert.equal((await run({ machineClean: { ...offer, sqm: 101 } })).status, 400)
    assert.equal((await run({ status: 'draft', revisedInputs: { ...inputs, frequency: 'once_off' } })).status, 400)
    quote.inputs = { ...inputs, city: 'sydney' }
    assert.equal((await run()).status, 400)
    assert.equal(writes.length, 0)
    quote.inputs = inputs
    assert.equal((await run({ status: 'draft' })).status, 200)
    assert.equal((await run()).body.documentVersion, 1)
    assert.deepEqual(writes.map(x => x.machineClean), [offer, offer])
  })
}
