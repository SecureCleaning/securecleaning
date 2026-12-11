import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

process.env.NEXT_PUBLIC_SUPABASE_URL ??= 'https://example.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= 'test-anon-key'
process.env.SUPABASE_SERVICE_ROLE_KEY ??= 'test-service-role-key'

const {
  buildCleanerScopeSnapshot,
  calculateContractProductPricing,
  canActorAccessContractProduct,
  canTransitionContractProduct,
  containsForbiddenCleanerScopeData,
  getContractProductStateForCity,
  getDefaultAnnualVisits,
  isPublishableCleanerScope,
} = await import('../src/lib/contractProductPolicy.ts')
const { cleanerScopeEntries } = await import('../src/lib/cleanerScopeSections.ts')
const { cleanerScopeUserText, containsSourceIdentity } = await import('../src/lib/contractProductScopePrivacy.ts')
const { DEFAULT_QUOTE_ROOM_TYPE_CONFIG } = await import('../src/lib/roomTypeConfig.ts')
const {
  formatContractProductHours,
  formatContractProductStartDate,
  getContractProductStartDateDraft,
  isValidContractProductHours,
  normalizeContractProductHours,
  resolveContractProductStartDate,
} = await import('../src/lib/contractProductListingDetails.ts')

const projectRoot = fileURLToPath(new URL('..', import.meta.url))
const source = (path) => readFileSync(`${projectRoot}/${path}`, 'utf8')

test('cleaner scope privacy scan includes titles in the displayed order', () => {
  const scope = {
    summary: 'Cleaning scope',
    sectionTitles: [{ label: 'Private Client', beforeRoomIndex: 0 }, { label: '10 Private Street', beforeRoomIndex: 1 }],
    rooms: [{ label: 'Pty Ltd', tasks: ['Vacuum'] }],
  }
  const text = cleanerScopeUserText(scope)
  assert.equal(text, 'Cleaning scope Private Client Pty Ltd Vacuum 10 Private Street')
  assert.equal(containsSourceIdentity(text, ['Private Client Pty Ltd'], ''), true)
  assert.equal(containsSourceIdentity(text, ['10 Private St'], ''), true)
})

function finalDocument() {
  return {
    variant: 'final', version: 2, reviewedAt: '2026-08-28T00:00:00.000Z',
    reviewedBy: { kind: 'staff_account', id: 'staff-1', name: 'Agent One' },
    inputs: {
      city: 'melbourne', suburb: 'Richmond', postcode: '3121', address: '10 Private Street',
      businessName: 'Private Client Pty Ltd', contactName: 'Pat Person', email: 'pat@example.com',
      phone: '0400000000', premisesType: 'office', floorArea: 120, floors: 1,
      frequency: 'weekly', timePreference: 'after_hours', preferredStartDate: '2026-09-10',
      addOns: { glassCleaningRequired: false, highTouchDisinfection: true, carpetSteam: false, consumables: false },
    },
    result: { estimatedHours: 3 },
    firmQuoteDraft: {
      status: 'reviewed', revisedInputs: {}, moppingMinutesPerSqm: 0.25, pricingAdjustmentPercent: 0,
      targetPrice: '', finalPerVisit: '', scopeSummary: 'private free text', inclusions: '', exclusions: '', serviceCommentary: '',
      roomItems: [{
        id: 'room-1', type: 'office', label: 'Downstairs meeting room',
        description: 'Clean the presentation wall after each service.', quantity: 2, size: 60, floor: 1,
        metrics: { screens: 2 },
        customMetricFields: [{
          id: 'screens', label: 'Presentation screens', inputType: 'integer', defaultValue: 0,
          includedUnits: 0, pricePerUnit: 1, cadence: 'every_clean',
        }],
      }],
    },
    pricingPreview: {}, displayPrice: { low: 200, high: 200, isFirm: true },
    roomTypeConfig: DEFAULT_QUOTE_ROOM_TYPE_CONFIG,
  }
}

test('contract product financial defaults use expected annual visits and editable 50 percent purchase price', () => {
  assert.equal(getDefaultAnnualVisits('daily'), 260)
  assert.equal(getDefaultAnnualVisits('3x_week'), 156)
  assert.equal(getDefaultAnnualVisits('2x_week'), 104)
  assert.equal(getDefaultAnnualVisits('weekly'), 52)
  assert.equal(getDefaultAnnualVisits('fortnightly'), 26)
  assert.equal(getDefaultAnnualVisits('monthly'), 12)
  assert.equal(getDefaultAnnualVisits('once_off'), 1)
  assert.deepEqual(calculateContractProductPricing(20_000, 52), {
    annualValueExGstCents: 1_040_000,
    suggestedPurchasePriceExGstCents: 520_000,
    gstRate: 0.1,
  })
})

test('monthly quotes create contract products with twelve annual visits', () => {
  const migration = source('supabase/monthly_cleaning_frequency_migration.sql')
  assert.match(migration, /ALTER TYPE public\.cleaning_frequency ADD VALUE IF NOT EXISTS 'monthly'/)
  assert.match(migration, /WHEN 'monthly' THEN 12/)
  assert.match(migration, /close_crm_opportunity_won_and_create_product/)
  assert.match(migration, /REVOKE ALL ON FUNCTION close_crm_opportunity_won_and_create_product/)
  assert.match(migration, /GRANT EXECUTE ON FUNCTION close_crm_opportunity_won_and_create_product/)
})

test('contract product start dates support an explicit TBC workflow', () => {
  assert.deepEqual(getContractProductStartDateDraft('2026-09-15'), {
    startDate: '2026-09-15',
    startDateTbc: false,
  })
  assert.deepEqual(getContractProductStartDateDraft(''), { startDate: '', startDateTbc: true })
  assert.equal(resolveContractProductStartDate('2026-09-15', true), '')
  assert.equal(resolveContractProductStartDate(' 2026-09-15 ', false), '2026-09-15')
  assert.equal(formatContractProductStartDate(''), 'TBC')
  assert.equal(formatContractProductStartDate('2026-09-15'), '2026-09-15')

  const workspace = source('src/components/admin/ContractProductsWorkspace.tsx')
  const products = source('src/lib/contractProducts.ts')
  assert.match(workspace, /checked=\{draft\.startDateTbc\}/)
  assert.match(workspace, /disabled=\{draft\.startDateTbc\}/)
  assert.match(workspace, /productUpdatePayload\(draft\)/)
  assert.match(products, /start_date: startDate \|\| null/)
})

test('estimated hours support cleaner-facing ranges without affecting pricing', () => {
  assert.equal(normalizeContractProductHours('  1.5   -   2 hours  '), '1.5 - 2 hours')
  assert.equal(isValidContractProductHours('1.5 - 2 hours'), true)
  assert.equal(isValidContractProductHours('1.5 to 2 hrs'), true)
  assert.equal(isValidContractProductHours('2'), true)
  assert.equal(isValidContractProductHours('2 - 1 hours'), false)
  assert.equal(isValidContractProductHours('about two hours'), false)
  assert.equal(formatContractProductHours('1.5 - 2'), '1.5 - 2 hours')
  assert.equal(formatContractProductHours('1.5 - 2 hrs'), '1.5 - 2 hrs')
  assert.equal(formatContractProductHours(''), 'TBC')

  const workspace = source('src/components/admin/ContractProductsWorkspace.tsx')
  const products = source('src/lib/contractProducts.ts')
  const migration = source('supabase/contract_product_estimated_hours_text_migration.sql')
  assert.match(workspace, /type="text" inputMode="decimal" maxLength=\{40\}/)
  assert.match(workspace, /placeholder="e\.g\. 1\.5 - 2 hours"/)
  assert.match(products, /estimated_hours_per_visit: estimatedHours \|\| null/)
  assert.doesNotMatch(products, /Number\(input\.estimatedHoursPerVisit\)/)
  assert.match(migration, /ALTER COLUMN estimated_hours_per_visit TYPE TEXT/)
  assert.match(migration, /ELSIF column_type <> 'text'/)
  assert.match(migration, /REGEXP_REPLACE\(estimated_hours_per_visit::TEXT, '\(\\\.\\d\*\?\)0\+\$'/)
  assert.doesNotMatch(migration, /TRIM\(TRAILING '0'/)
})

test('cleaner scope is a privacy-safe immutable projection of the reviewed final quote', () => {
  const scope = buildCleanerScopeSnapshot(finalDocument())
  assert.equal(scope.state, 'VIC')
  assert.equal(scope.suburb, 'Richmond')
  assert.equal(scope.rooms[0].label, 'Downstairs meeting room')
  assert.equal(scope.rooms[0].description, 'Clean the presentation wall after each service.')
  assert.equal(scope.rooms[0].size, 60)
  assert.ok(scope.rooms[0].tasks.length > 0)
  assert.deepEqual(scope.rooms[0].selectedOptions, [])
  assert.ok(scope.rooms[0].tasks.some(task => task.label === 'Bins'))
  assert.ok(scope.rooms[0].tasks.some(task => task.label === 'Presentation screens (quantity: 2 per room)'))
  assert.deepEqual(scope.selectedOptions, ['High-touch disinfection'])
  assert.equal(isPublishableCleanerScope(scope), true)
  const serialized = JSON.stringify(scope)
  for (const privateValue of ['Private Client', 'Private Street', 'pat@example.com', '0400000000', 'private free text']) {
    assert.doesNotMatch(serialized, new RegExp(privateValue, 'i'))
  }
  assert.equal(containsForbiddenCleanerScopeData({ nested: { email: 'test@example.com' } }), true)
  assert.equal(isPublishableCleanerScope({ ...scope, contactName: 'Pat Person' }), false)
})

test('product scope saves headings in quote order without changing the rooms or copying quote IDs', () => {
  const document = finalDocument()
  document.firmQuoteDraft.roomItems.push({
    ...document.firmQuoteDraft.roomItems[0], id: 'room-2', label: 'Upper office', floor: 2,
  })
  const legacy = buildCleanerScopeSnapshot(document)
  document.firmQuoteDraft.sectionTitles = [
    { id: 'end', label: ' End of scope ', beforeRoomId: null },
    { id: 'upper', label: 'Upper Floor', beforeRoomId: 'room-2' },
    { id: 'ground', label: 'Ground Floor', beforeRoomId: 'room-1' },
    { id: 'shared', label: 'Shared Areas', beforeRoomId: 'room-1' },
    { id: 'empty', label: '   ', beforeRoomId: 'room-2' },
    { id: 'orphaned', label: 'Additional Areas', beforeRoomId: 'removed-room' },
  ]
  const sourceBefore = JSON.stringify(document)
  const scope = buildCleanerScopeSnapshot(document)
  assert.deepEqual(scope, {
    ...legacy,
    sectionTitles: [
      { label: 'Ground Floor', beforeRoomIndex: 0 },
      { label: 'Shared Areas', beforeRoomIndex: 0 },
      { label: 'Upper Floor', beforeRoomIndex: 1 },
      { label: 'End of scope', beforeRoomIndex: 2 },
      { label: 'Additional Areas', beforeRoomIndex: 2 },
    ],
  })
  assert.equal(JSON.stringify(document), sourceBefore)
  assert.equal(isPublishableCleanerScope(scope), true)
  assert.deepEqual(cleanerScopeEntries(scope), [
    { kind: 'section', label: 'Ground Floor' },
    { kind: 'section', label: 'Shared Areas' },
    { kind: 'room', room: scope.rooms[0], roomIndex: 0 },
    { kind: 'section', label: 'Upper Floor' },
    { kind: 'room', room: scope.rooms[1], roomIndex: 1 },
    { kind: 'section', label: 'End of scope' },
    { kind: 'section', label: 'Additional Areas' },
  ])
})

test('older product scopes and malformed heading data still render the original room order', () => {
  const legacy = buildCleanerScopeSnapshot(finalDocument())
  assert.equal(Object.hasOwn(legacy, 'sectionTitles'), false)
  const roomsOnly = [{ kind: 'room', room: legacy.rooms[0], roomIndex: 0 }]
  assert.deepEqual(cleanerScopeEntries(legacy), roomsOnly)
  assert.deepEqual(cleanerScopeEntries({ ...legacy, sectionTitles: { label: 'Not an array' } }), roomsOnly)
  assert.deepEqual(cleanerScopeEntries({
    ...legacy,
    sectionTitles: [
      null,
      { label: '', beforeRoomIndex: 0 },
      { label: 'Negative index', beforeRoomIndex: -1 },
      { label: 'Out-of-range index', beforeRoomIndex: 2 },
      { label: 'Fractional index', beforeRoomIndex: 0.5 },
      { label: 'String index', beforeRoomIndex: '0' },
      { label: 3, beforeRoomIndex: 0 },
    ],
  }), roomsOnly)
})

test('monthly winning quotes cap cleaner product tasks to the available visit schedule', () => {
  const document = finalDocument()
  document.inputs.frequency = 'monthly'
  const scope = buildCleanerScopeSnapshot(document)

  assert.equal(scope.frequency, 'monthly')
  assert.ok(scope.rooms[0].tasks.length > 0)
  assert.equal(scope.rooms[0].tasks.every((task) => typeof task === 'string' || task.cadence === 'every_clean'), true)
})

test('contract product scope refresh is authorized, source-bound, audited, and limited to editable products', () => {
  const products = source('src/lib/contractProducts.ts')
  const route = source('src/app/api/admin/contract-products/route.ts')
  const migration = source('supabase/contract_product_scope_refresh_migration.sql')
  assert.match(products, /export async function refreshContractProductScope/)
  assert.match(products, /getAuthorizedProduct\(actor, productId\)/)
  assert.match(products, /\['draft', 'withdrawn'\]\.includes/)
  assert.match(products, /\.eq\('id', String\(current\.source_quote_id\)\)/)
  assert.match(products, /assertCleanerListingExcludesSourcePii/)
  assert.match(products, /rpc\(recalculate \? 'recalculate_contract_product_from_quote' : 'refresh_contract_product_cleaner_scope'/)
  assert.match(route, /product\.refresh-scope/)
  assert.match(route, /contract-product-scope-refresh/)
  assert.match(migration, /SECURITY DEFINER\s+SET search_path = public, pg_temp/)
  assert.match(migration, /product_row\.status NOT IN \('draft', 'withdrawn'\)/)
  assert.match(migration, /product_row\.assigned_staff_id IS DISTINCT FROM p_actor_id/)
  assert.match(migration, /cleaner scope does not match winning quote/)
  assert.match(migration, /contract_product\.scope_refreshed_from_winning_quote/)
  assert.match(migration, /REVOKE ALL ON FUNCTION refresh_contract_product_cleaner_scope[\s\S]+FROM PUBLIC, anon, authenticated/)
  assert.match(migration, /GRANT EXECUTE ON FUNCTION refresh_contract_product_cleaner_scope[\s\S]+TO service_role/)
})

test('cleaner product views render the exact room scope details and remain compatible with older snapshots', () => {
  const admin = source('src/components/admin/ContractProductsWorkspace.tsx')
  const cleaner = source('src/app/jobs/[code]/page.tsx')
  const rooms = source('src/components/products/CleanerScopeRoomGrid.tsx')
  assert.match(admin, /<CleanerScopeRoomGrid scope=\{selected\.cleanerScopeSnapshot\} preview/)
  assert.match(cleaner, /<CleanerScopeRoomGrid scope=\{job\.cleanerScopeSnapshot\}/)
  assert.match(rooms, /cleanerScopeEntries\(scope\)/)
  assert.match(rooms, /room\.description/)
  assert.match(rooms, /room\.size > 0/)
  assert.match(rooms, /room\.selectedOptions\?\.length/)
  assert.match(rooms, /Selected for this area/)
  assert.match(admin, /Refresh from winning quote/)
  assert.match(admin, /product\.refresh-scope/)
  assert.match(admin, /expectedUpdatedAt: selected\.updatedAt/)
})

test('product access and lifecycle keep agents within their assigned records', () => {
  assert.equal(canActorAccessContractProduct('owner', 'owner', null), true)
  assert.equal(canActorAccessContractProduct('manager', 'manager', 'agent-1'), true)
  assert.equal(canActorAccessContractProduct('agent', 'agent-1', 'agent-1'), true)
  assert.equal(canActorAccessContractProduct('agent', 'agent-1', 'agent-2'), false)
  assert.equal(canTransitionContractProduct('draft', 'available'), true)
  assert.equal(canTransitionContractProduct('available', 'sold'), false)
  assert.equal(canTransitionContractProduct('reserved', 'sold'), true)
  assert.equal(canTransitionContractProduct('sold', 'available'), false)
  assert.equal(getContractProductStateForCity('Sydney'), 'NSW')
  assert.equal(getContractProductStateForCity('Adelaide'), null)
})

test('won transition is atomic, evidence-based, idempotent, and cannot be bypassed by the generic CRM update', () => {
  const migration = source('supabase/contract_products_migration.sql')
  const crmData = source('src/lib/clientCrmData.ts')
  const products = source('src/lib/contractProducts.ts')
  assert.match(migration, /CREATE OR REPLACE FUNCTION close_crm_opportunity_won_and_create_product/)
  assert.match(migration, /WHERE opportunity_id = p_opportunity_id;\s+IF existing_product_id IS NOT NULL THEN RETURN existing_product_id;/s)
  assert.match(migration, /crm_opportunity_quotes[\s\S]+quote_id = p_quote_id/)
  assert.match(migration, /final_quote_document IS NULL/)
  assert.match(migration, /acceptance evidence is incomplete/)
  assert.match(migration, /CREATE TRIGGER trg_crm_won_product_link BEFORE UPDATE ON crm_opportunities/)
  assert.match(crmData, /Use Close as won so the winning final quote and contract product are created together/)
  assert.match(products, /cleanerScopeSnapshot\.state !== actor\.productState/)
  assert.match(products, /\.eq\('state', actor\.productState\)/)
  assert.match(migration, /p_actor_role = 'agent' AND source_state IS DISTINCT FROM p_actor_state/)
})

test('agent quote workbench exposes the protected won transition and existing product handoff', () => {
  const page = source('src/app/availability/quotes/[assigneeId]/[ref]/page.tsx')
  const action = source('src/components/availability/AgentQuoteWinAction.tsx')
  const access = source('src/lib/clientCrmQuoteAccess.ts')
  assert.match(page, /getCrmAssignedQuoteOpportunityContext\(assigneeId, quote\.id\)/)
  assert.match(page, /<AgentQuoteWinAction/)
  assert.doesNotMatch(page, /hasFinalDocument=/)
  assert.match(action, /Mark quote as won/)
  assert.match(action, /latest saved quote version/)
  assert.match(action, /action: 'opportunity\.close-won'/)
  assert.match(action, /opportunityId: opportunity\.id/)
  assert.match(action, /quoteId,/)
  assert.match(action, /expectedUpdatedAt: opportunity\.updatedAt/)
  assert.match(action, /acceptanceDate,/)
  assert.match(action, /acceptanceMethod,/)
  assert.match(action, /acceptanceNote: acceptanceNote\.trim\(\)/)
  assert.doesNotMatch(action, /!hasFinalDocument/)
  assert.match(action, /Open contract product/)
  assert.match(access, /\.eq\('availability_assignee_id', assigneeId\)[\s\S]+\.eq\('role', 'agent'\)[\s\S]+\.eq\('active', true\)/)
  assert.match(access, /\.from\('contract_products'\)[\s\S]+\.eq\('opportunity_id', opportunityId\)/)
})

test('won transition accepts the latest saved quote snapshot without weakening authorization or atomicity', () => {
  const migration = source('supabase/contract_product_saved_quote_won_migration.sql')
  const products = source('src/lib/contractProducts.ts')
  const workspace = source('src/components/admin/ClientCrmWorkspace.tsx')
  assert.match(products, /final_quote_document, final_quote_document_version|final_quote_document/)
  assert.match(products, /parseFirmQuoteDraft\(quote\.firm_quote_workflow/)
  assert.match(products, /buildFirmQuotePreview\(firmQuoteDraft/)
  assert.match(products, /sourcePricing:[\s\S]+clientPricePerVisitExGstCents/)
  assert.match(migration, /CREATE OR REPLACE FUNCTION close_crm_opportunity_won_and_create_product/)
  assert.match(migration, /source_kind := 'final'/)
  assert.match(migration, /source_kind := 'saved_workflow'/)
  assert.match(migration, /source_kind := 'original'/)
  assert.match(migration, /quote is not linked to opportunity/)
  assert.match(migration, /opportunity not assigned to agent/)
  assert.match(migration, /cleaner scope does not match saved quote/)
  assert.match(migration, /p_cleaner_scope_snapshot - 'sourcePricing'/)
  assert.match(migration, /WHERE opportunity_id = p_opportunity_id;\s+IF existing_product_id IS NOT NULL THEN RETURN existing_product_id;/s)
  assert.match(migration, /SECURITY DEFINER\s+SET search_path = public, pg_temp/)
  assert.match(migration, /REVOKE ALL ON FUNCTION close_crm_opportunity_won_and_create_product[\s\S]+FROM PUBLIC, anon, authenticated/)
  assert.match(migration, /GRANT EXECUTE ON FUNCTION close_crm_opportunity_won_and_create_product[\s\S]+TO service_role/)
  assert.match(workspace, /Winning saved quote/)
  assert.match(workspace, /selectedLead\.quotes\.map/)
  assert.doesNotMatch(workspace, /selectedLead\.quotes\.filter\(\(quote\) => quote\.hasFinalDocument\)/)
})

test('won transition uses the built-in UUID generator under its restricted search path', () => {
  const migration = source('supabase/contract_product_uuid_generation_fix_migration.sql')
  assert.match(migration, /to_regprocedure\([\s\S]+close_crm_opportunity_won_and_create_product/)
  assert.match(migration, /legacy_call_count = 1[\s\S]+gen_random_uuid\(\)/)
  assert.match(migration, /legacy_call_count = 0[\s\S]+POSITION\('gen_random_uuid\(\)'/)
  assert.match(migration, /ALTER FUNCTION close_crm_opportunity_won_and_create_product[\s\S]+SECURITY DEFINER/)
  assert.match(migration, /SET search_path = public, pg_temp/)
  assert.match(migration, /REVOKE ALL ON FUNCTION close_crm_opportunity_won_and_create_product[\s\S]+FROM PUBLIC, anon, authenticated/)
  assert.match(migration, /GRANT EXECUTE ON FUNCTION close_crm_opportunity_won_and_create_product[\s\S]+TO service_role/)
  assert.doesNotMatch(migration, /CREATE EXTENSION|SET search_path = public, extensions/)
})

test('monthly won transition reapplies built-in UUID generation after the function replacement', () => {
  const migration = source('supabase/contract_product_uuid_generation_post_monthly_fix_migration.sql')
  const readme = source('supabase/README.md')

  assert.match(migration, /to_regprocedure\([\s\S]+close_crm_opportunity_won_and_create_product/)
  assert.match(migration, /WHEN ''monthly'' THEN 12/)
  assert.match(migration, /legacy_call_count = 1[\s\S]+gen_random_uuid\(\)/)
  assert.match(migration, /legacy_call_count = 0[\s\S]+POSITION\('gen_random_uuid\(\)'/)
  assert.match(migration, /SET search_path = public, pg_temp/)
  assert.match(migration, /FROM PUBLIC, anon, authenticated/)
  assert.match(migration, /TO service_role/)
  assert.doesNotMatch(migration, /CREATE EXTENSION|SET search_path = public, extensions/)
  assert.ok(readme.indexOf('monthly_cleaning_frequency_migration.sql')
    < readme.indexOf('contract_product_uuid_generation_post_monthly_fix_migration.sql'))
})

test('winning a quote atomically accepts and locks its source quote', () => {
  const migration = source('supabase/contract_product_won_quote_status_migration.sql')
  const agentAction = source('src/components/availability/AgentQuoteWinAction.tsx')
  const crmWorkspace = source('src/components/admin/ClientCrmWorkspace.tsx')

  assert.match(migration, /CREATE OR REPLACE FUNCTION sync_winning_quote_accepted_status\(\)/)
  assert.match(migration, /SECURITY DEFINER\s+SET search_path = public, pg_temp/)
  assert.match(migration, /AFTER UPDATE OF stage, winning_quote_id ON crm_opportunities/)
  assert.match(migration, /source_quote_id = NEW\.winning_quote_id/)
  assert.match(migration, /status = 'accepted'/)
  assert.match(migration, /follow_up_status = 'won'/)
  assert.match(migration, /'"accepted"'::JSONB/)
  assert.match(migration, /quote\.accepted_from_won_opportunity/)
  assert.match(migration, /JOIN contract_products AS p[\s\S]+p\.source_quote_id = o\.winning_quote_id/)
  assert.match(migration, /quote\.accepted_from_won_opportunity_backfill/)
  assert.match(migration, /REVOKE ALL ON FUNCTION sync_winning_quote_accepted_status\(\)[\s\S]+FROM PUBLIC, anon, authenticated, service_role/)
  assert.match(agentAction, /marks the winning quote as accepted, locks that saved quote version/)
  assert.match(crmWorkspace, /marks and locks the winning quote as accepted/)
})

test('migration is rerunnable and new product data remains service-role only', () => {
  const migration = source('supabase/contract_products_migration.sql')
  for (const pattern of [
    /CREATE SEQUENCE IF NOT EXISTS contract_product_code_seq/,
    /ADD COLUMN IF NOT EXISTS winning_quote_id/,
    /CREATE TABLE IF NOT EXISTS contract_products/,
    /CREATE TABLE IF NOT EXISTS contract_product_versions/,
    /ON CONFLICT \(id\) DO NOTHING/,
    /CREATE OR REPLACE FUNCTION publish_contract_product/,
    /IF NOT EXISTS \(SELECT 1 FROM pg_trigger WHERE tgname = 'trg_contract_products_updated_at'\)/,
  ]) assert.match(migration, pattern)
  assert.match(migration, /ALTER TABLE contract_products ENABLE ROW LEVEL SECURITY/)
  assert.match(migration, /REVOKE ALL ON TABLE contract_products[\s\S]+FROM PUBLIC, anon, authenticated/)
  assert.match(migration, /GRANT ALL ON TABLE contract_products[\s\S]+TO service_role/)
  assert.match(migration, /SECURITY DEFINER\s+SET search_path = public/g)
  assert.match(migration, /REVOKE ALL ON FUNCTION close_crm_opportunity_won_and_create_product[\s\S]+FROM PUBLIC, anon, authenticated/)
  assert.match(migration, /GRANT EXECUTE ON FUNCTION close_crm_opportunity_won_and_create_product[\s\S]+TO service_role/)
})

test('cleaner directory uses a signed token bootstrap, no indexing, server-side access, and tracked interest delivery', () => {
  const access = source('src/lib/cleanerJobsAccess.ts')
  const accessRoute = source('src/app/jobs/access/[token]/route.ts')
  const interestRoute = source('src/app/api/jobs/interest/route.ts')
  const interest = source('src/lib/contractProductInterest.ts')
  const products = source('src/lib/contractProducts.ts')
  const broadcasts = source('src/lib/contractProductBroadcasts.ts')
  const workspace = source('src/components/admin/ContractProductsWorkspace.tsx')
  const robots = source('src/app/robots.ts')
  assert.match(access, /createHmac\('sha256'/)
  assert.match(access, /timingSafeEqual/)
  assert.match(accessRoute, /httpOnly: true/)
  assert.match(accessRoute, /path: '\/'/)
  assert.match(accessRoute, /X-Robots-Tag.*noindex, nofollow, noarchive/)
  assert.match(robots, /'\/jobs\/'/)
  assert.match(products, /export type CleanerJobListing = Pick<ContractProduct/)
  assert.doesNotMatch(products.match(/export type CleanerJobListing[\s\S]+?\n>/)?.[0] ?? '', /sourceQuoteRef|opportunityId|clientPricePerVisit|clientDisplayName/)
  assert.match(products, /clientDisplayName: string/)
  assert.match(products, /crm_organisations'[\s\S]+business_name, legal_name/)
  assert.match(products, /clients'[\s\S]+business_name, contact_name/)
  assert.match(workspace, /product\.clientDisplayName \|\| 'Client not provided'/)
  assert.match(workspace, /Private client/)
  assert.match(workspace, /selected\.clientDisplayName \|\| 'Not provided'/)
  assert.doesNotMatch(products.match(/export async function getAvailableCleanerJobs[\s\S]+?\n}/)?.[0] ?? '', /clientDisplayName/)
  assert.doesNotMatch(broadcasts.match(/return products\.map<BroadcastProduct>[\s\S]+?\n  \}\)\)/)?.[0] ?? '', /clientDisplayName/)
  assert.match(products, /assertCleanerListingExcludesSourcePii/)
  assert.match(products, /Remove client identity, exact address, postcode, email, or phone details before publishing/)
  assert.match(interestRoute, /status: 202/)
  assert.match(interestRoute, /status: 503/)
  assert.match(interest, /accessLink\.state && accessLink\.state !== productRow\.state/)
  assert.match(interest, /\.eq\('email', email\)\.maybeSingle\(\)/)
  assert.doesNotMatch(interest, /\.ilike\('email', email\)/)
  assert.match(interest, /match_status: cleaner \? 'approved_cleaner' : 'unmatched'/)
  assert.match(interest, /audience: 'agent'/)
  assert.match(interest, /No job details or confirmation email were sent to this address/)
  assert.match(interest, /if \(input\.cleaner\)/)
  assert.match(interest, /contract_product_interest_notifications/)
  assert.match(interest, /contract_product_activity/)
  assert.match(interest, /event_type: 'interest_registered'/)
  assert.match(interest, /notification_status: agentNotification\?\.status \?\? 'pending'/)
  assert.match(interest, /providerAccepted \|\| !definitelyRejected \? 'unknown' : 'failed'/)
  const notificationMigration = source('supabase/contract_products_interest_notifications_migration.sql')
  assert.match(notificationMigration, /ALTER COLUMN cleaner_id DROP NOT NULL/)
  assert.match(notificationMigration, /UNIQUE\(interest_id, audience\)/)
  assert.match(notificationMigration, /'unknown'/)
  assert.match(notificationMigration, /ENABLE ROW LEVEL SECURITY/)
  const activityMigration = source('supabase/contract_product_activity_migration.sql')
  assert.match(activityMigration, /CREATE TABLE IF NOT EXISTS contract_product_activity/)
  assert.match(activityMigration, /REVOKE ALL ON TABLE contract_product_activity FROM PUBLIC, anon, authenticated/)
  assert.match(activityMigration, /GRANT ALL ON TABLE contract_product_activity TO service_role/)
  assert.match(activityMigration, /INSERT INTO contract_product_activity[\s\S]+contract_product_interests/)
  assert.match(activityMigration, /sync_contract_product_activity_interest_status/)
  assert.match(products, /contract_product_activity/)
  assert.match(workspace, /Product activity/)
  assert.match(workspace, /These details are not included in public listings or broadcasts/)
  assert.match(workspace, /mailto:\$\{item\.email\}/)
  assert.match(workspace, /tel:\$\{item\.phone\}/)
  assert.match(source('supabase/contract_products_migration.sql'), /verification_status TEXT NOT NULL DEFAULT 'unverified'/)
})

test('broadcasts are state-scoped, suppressed, idempotent, individually addressed, and unsubscribable', () => {
  const broadcasts = source('src/lib/contractProductBroadcasts.ts')
  const migration = source('supabase/contract_products_migration.sql')
  const targetingMigration = source('supabase/contract_product_broadcast_templates_and_targeting_migration.sql')
  const multipleRecipientsMigration = source('supabase/contract_product_broadcast_multiple_recipients_migration.sql')
  const unsubscribe = source('src/app/api/cleaner-email-preferences/unsubscribe/route.ts')
  assert.match(broadcasts, /actor\.role === 'agent' && actor\.productState !== state/)
  assert.match(broadcasts, /crm_email_suppressions/)
  assert.match(broadcasts, /idempotency_key: idempotencyKey/)
  const workspace = source('src/components/admin/ContractProductsWorkspace.tsx')
  assert.match(workspace, /sessionStorage\.setItem\('cleaner-broadcast-request', requestId\)/)
  assert.match(workspace, /if \(!result\.inProgress\)[\s\S]+setBroadcastRequestId\(''\)/)
  assert.match(broadcasts, /to: cleaner\.email/)
  assert.doesNotMatch(broadcasts, /selectedRecipients\.length > 50/)
  assert.match(broadcasts, /create_cleaner_broadcast_campaign_v3/)
  assert.match(broadcasts, /Select an eligible cleaner in this state/)
  assert.match(broadcasts, /type BroadcastRecipientMode = 'state' \| 'single' \| 'multiple'/)
  assert.match(broadcasts, /split\(\/\[,;\\n\]\+\//)
  assert.match(broadcasts, /do not match eligible cleaners in this state/)
  assert.match(broadcasts, /different cleaner selection/)
  assert.match(broadcasts, /List-Unsubscribe-Post/)
  assert.match(broadcasts, /rpc\('claim_cleaner_broadcast_recipient'/)
  assert.match(broadcasts, /rpc\('claim_cleaner_broadcast_campaign'/)
  assert.match(broadcasts, /\.eq\('runner_token', runnerToken\)/)
  assert.match(broadcasts, /existingCampaign[\s\S]+getSavedBroadcastProducts\(campaignId\)/)
  assert.match(migration, /CREATE OR REPLACE FUNCTION unsubscribe_cleaner_broadcast/)
  assert.match(migration, /CREATE OR REPLACE FUNCTION claim_cleaner_broadcast_recipient/)
  assert.match(migration, /CREATE OR REPLACE FUNCTION claim_cleaner_broadcast_campaign/)
  assert.match(migration, /runner_token UUID/)
  assert.match(migration, /c\.status = 'approved'[\s\S]+crm_email_suppressions[\s\S]+p\.status <> 'available'/)
  assert.match(migration, /CREATE TABLE IF NOT EXISTS cleaner_broadcast_suppressions/)
  assert.match(migration, /INSERT INTO cleaner_broadcast_suppressions/)
  assert.match(migration, /crm_email_suppressions s[\s\S]+s\.blocks_all = TRUE/)
  assert.doesNotMatch(migration, /INSERT INTO crm_email_suppressions\(email_normalized, reason, blocks_all, source\)/)
  assert.match(targetingMigration, /recipient_mode TEXT NOT NULL DEFAULT 'state'/)
  assert.match(targetingMigration, /p_recipient_cleaner_ids UUID\[\]/)
  assert.match(targetingMigration, /c\.id = ANY\(p_recipient_cleaner_ids\)[\s\S]+c\.status = 'approved' AND c\.state = p_state/)
  assert.match(targetingMigration, /eligible_count <> expected_recipients/)
  assert.match(multipleRecipientsMigration, /recipient_mode IN \('state', 'single', 'multiple'\)/)
  assert.match(multipleRecipientsMigration, /p_recipient_mode = 'multiple' AND expected_recipients < 2/)
  assert.match(multipleRecipientsMigration, /cleaner_broadcast_recipients[\s\S]+cleaner_id <> ALL\(p_recipient_cleaner_ids\)/)
  assert.match(multipleRecipientsMigration, /created_by_staff_id UUID REFERENCES admin_staff_accounts/)
  assert.match(multipleRecipientsMigration, /p_actor_role <> 'owner' AND p_sender_staff_id IS DISTINCT FROM p_actor_id/)
  assert.match(multipleRecipientsMigration, /REVOKE ALL ON FUNCTION create_cleaner_broadcast_campaign_v3[\s\S]+FROM PUBLIC, anon, authenticated/)
  assert.match(broadcasts, /Only the owner can send a product broadcast as another team member/)
  assert.match(broadcasts, /from: `\$\{safeHeaderName\(deliverySender\.displayName\)\} - Secure Cleaning/)
  assert.match(broadcasts, /replyTo: deliverySender\.email/)
  assert.match(unsubscribe, /unsubscribeCleanerBroadcast/)
})

test('broadcast templates are owner-managed while agents can edit a copied email draft', () => {
  const templates = source('src/lib/contractProductBroadcastTemplates.ts')
  const route = source('src/app/api/admin/contract-products/route.ts')
  const workspace = source('src/components/admin/ContractProductsWorkspace.tsx')
  const migration = source('supabase/contract_product_broadcast_templates_and_targeting_migration.sql')
  assert.match(templates, /actor\.role !== 'owner'/)
  assert.match(templates, /Only the owner can save broadcast templates/)
  assert.match(route, /broadcast\.template\.save/)
  assert.match(route, /broadcast\.recipients/)
  assert.match(route, /listContractProductBroadcastSenders\(actor\)/)
  assert.match(workspace, /You can edit it for this send/)
  assert.match(workspace, /One cleaner/)
  assert.match(workspace, /Selected cleaners/)
  assert.match(workspace, /cleanerEmails: broadcastCleanerEmails/)
  assert.match(workspace, /Enter two or more addresses separated by commas, semicolons, or new lines/)
  assert.match(workspace, /Unless the owner changes this selection, it defaults to whoever is signed in/)
  assert.match(workspace, /data\.actor\.role === 'owner'/)
  assert.match(workspace, /senderStaffId: broadcastSenderId/)
  assert.match(workspace, /Sent as \{campaign\.senderName/)
  assert.match(workspace, /Automatic jobs link for/)
  assert.match(migration, /CREATE TABLE IF NOT EXISTS cleaner_broadcast_templates/)
  assert.match(migration, /Service role full access - cleaner_broadcast_templates/)
})

const { getCombinedRoomScopeTasks } = await import('../src/lib/scopeOfWorks.ts')
const { getRoomScopeTaskDefinitions } = await import('../src/lib/roomTypeConfig.ts')
const { renderContractProductScopeDocument } = await import('../src/lib/contractProductScopeDocument.ts')

test('product conversion preserves custom kitchen tasks, edits, selections, frequencies and quantities', () => {
  const document = finalDocument()
  document.inputs.frequency = '7x_week'
  const type = document.roomTypeConfig.roomTypes.find(type => type.id === 'other')
  const defaults = getRoomScopeTaskDefinitions(type)
  const room = document.firmQuoteDraft.roomItems[0]
  Object.assign(room, {
    type: 'other', label: 'Kitchen Area', size: 10.5,
    quoteTasks: [
      { ...defaults[0], label: 'Vacuuming / sweeping' },
      { id: 'splashback', label: 'Degrease, clean and polish stainless steel wall splashback', cadence: 'every_clean', price: 5, minutesPerSqm: 0, pricingMode: 'fixed', defaultSelected: true },
      { id: 'not-selected', label: 'Do not include this task', cadence: 'every_clean', price: 1, minutesPerSqm: 0, pricingMode: 'fixed', defaultSelected: true },
    ],
    scopeTaskSelections: { splashback: true, 'not-selected': false },
    scopeTaskCadences: { splashback: 'weekly' }, scopeTaskQuantities: { splashback: 3 },
    excludedTaskIds: [defaults[1].id],
  })
  const original = JSON.stringify(document)
  const scope = buildCleanerScopeSnapshot(document)
  assert.deepEqual(scope.rooms[0].tasks, getCombinedRoomScopeTasks(room, document.roomTypeConfig, document.inputs.frequency))
  const splash = scope.rooms[0].tasks.find(task => task.label.includes('stainless steel wall splashback'))
  assert.deepEqual(splash, { label: 'Degrease, clean and polish stainless steel wall splashback (quantity: 3 per room)', cadence: 'weekly' })
  assert.ok(scope.rooms[0].tasks.some(task => task.label === 'Vacuuming / sweeping'))
  assert.ok(!scope.rooms[0].tasks.some(task => [defaults[1].label, 'Do not include this task'].includes(task.label)))
  assert.equal(JSON.stringify(document), original)
  const html = renderContractProductScopeDocument('C-TEST', scope, 'test')
  assert.equal(html.split(splash.label).length - 1, 1)
  assert.match(html, /Weekly/)
  assert.equal(JSON.stringify(scope).includes('pricingMode'), false)
  assert.equal(JSON.stringify(scope).includes('minutesPerSqm'), false)
})

test('product creation and refresh conversion carry separate mopping once and respect mopping off', () => {
  for (const enabled of [true, false]) {
    const document = finalDocument()
    const room = document.firmQuoteDraft.roomItems[0]
    Object.assign(room, { moppingRateCode: 'mopping', moppingEnabled: enabled })
    const scope = buildCleanerScopeSnapshot(document)
    assert.deepEqual(scope.rooms[0].tasks, getCombinedRoomScopeTasks(room, document.roomTypeConfig, document.inputs.frequency))
    assert.equal(scope.rooms[0].tasks.filter(task => /mopping/i.test(task.label)).length, enabled ? 1 : 0)
    assert.deepEqual(scope.rooms[0].selectedOptions, [])
    assert.equal(scope.rooms[0].tasks.filter(task => /Presentation screens/.test(task.label)).length, 1)
  }
  const implementation = source('src/lib/contractProducts.ts')
  assert.equal(implementation.split('const cleanerScopeSnapshot = buildCleanerScopeSnapshot(sourceSnapshot)').length - 1, 2)
})
