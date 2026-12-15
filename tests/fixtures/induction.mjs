// Run the actual preview, scheduling, permissions, merge fields and ICS against in-memory services.
import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import vm from 'node:vm'
import ts from 'typescript'
import * as policy from '../../src/lib/contractSalePolicy.ts'
import * as rich from '../../src/lib/richEmailServer.ts'
import * as fields from '../../src/lib/emailMergeFields.ts'
import * as renderer from '../../src/lib/contractSaleInspectionEmail.ts'
import * as calendarInvite from '../../src/lib/calendarInvite.ts'
import * as ics from '../../src/lib/ics.ts'

const source = readFileSync(new URL('../../src/lib/contractSales.ts', import.meta.url), 'utf8')
const script = new vm.Script(ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText)

export const staff = { id: 'staff', role: 'agent', productState: 'NSW', availabilityAssigneeId: 'agent', email: 'agent@example.test', displayName: 'Sample Agent' }
export const owner = { ...staff, id: 'owner', role: 'owner', email: 'owner@example.test', displayName: 'Sample Owner' }
export const cleanerRequest = {
  saleId: 'sale', date: '2099-01-12', time: '10:00', durationMinutes: 60, location: 'Example Street', notes: 'Private notes',
  recipientMode: 'cleaner_only', cleanerSubject: 'Site induction', cleanerBodyText: 'Hi <<cleaner_first_name>>, please attend at <<inspection_time>>.',
  cleanerRequestId: '22222222-2222-4222-8222-222222222222',
}
export const bothRequest = {
  ...cleanerRequest, recipientMode: 'both', clientSubject: 'Client induction', clientBodyText: 'Hi <<client_first_name>>, see you at <<inspection_time>>.',
  clientRequestId: '11111111-1111-4111-8111-111111111111',
}

export function inductionFixture(failRecipient) {
  const sends = [], deliveryKeys = [], receipts = [], events = [], history = [], audit = [], writes = []
  const data = {
    contract_product_sales: { id: 'sale', sale_code: 'PS-1', product_id: 'product', status: 'inspection_ready', source_quote_id: 'quote' },
    contract_products: { state: 'NSW', product_code: 'C001' }, quotes: { quote_ref: 'SC-1' },
    crm_opportunities: { primary_contact_id: 'client', site_id: 'site' }, sites: { site_name: 'Example' },
    clients: { email: 'client@example.test', phone: '0412345678', contact_name: 'Alex' },
    cleaners: { email: 'cleaner@example.test', contact_name: 'Casey', business_name: 'Test Cleaning' },
    contract_sale_invoices: [{ id: 'invoice', invoice_type: 'sale', deposit_required_inc_gst_cents: 50000 }],
    contract_sale_inspections: null, contract_sale_payment_allocations: [{ amount_cents: 50000 }], contract_sale_agreements: { id: 'agreement', status: 'signed' },
  }
  const db = { from(table) {
    let mutation, value
    const query = new Proxy({}, { get(_, name) {
      if (name === 'then') return resolve => {
        if (mutation) {
          if (mutation === 'upsert' && table === 'contract_sale_inspections' && data.timeConflict) return resolve({ data: null, error: { code: '23P01' } })
          writes.push({ table, mutation, value })
          if (table === 'contract_sale_inspection_messages') history.push(value)
          else data[table] = { id: 'inspection', ...data[table], ...value }
        }
        resolve({ data: structuredClone(data[table]), error: null })
      }
      return row => {
        if (['upsert', 'insert', 'update'].includes(name)) { mutation = name; value = structuredClone(row) }
        return query
      }
    } })
    return query
  } }
  class Rejected extends Error {}
  const mocks = {
    'node:crypto': { createHash }, '@/lib/contractSalePolicy': policy, '@/lib/contractProducts': { ContractProductError: Error },
    '@/lib/richEmailServer': rich, '@/lib/emailMergeFields': fields, '@/lib/contractSaleInspectionEmail': renderer,
    '@/lib/calendarInvite': calendarInvite, '@/lib/ics': ics, '@/lib/premisesCatalogServer': { resolveIndustry: async () => 'Office' },
    '@/lib/supabase': { getAdminSupabase: () => db }, '@/lib/auditLog': { writeAuditLogStrict: async (...args) => audit.push(args) },
    '@/lib/inspectionSms': { recordInspectionEmailSms: async payload => receipts.push(payload) },
    '@/lib/availability': { getAvailabilityConfig: async () => ({}), getAvailabilityAssignee: () => ({ calendarId: 'staff-calendar' }) },
    '@/lib/availabilityCalendarCredentials': { getAvailabilityCalendarFeedKey: () => 'test-feed' },
    '@/lib/googleCalendar': { upsertContractSaleInspectionEvent: async event => { events.push(event); return { status: 'created' } } },
    '@/lib/email': { EmailProviderRejectedError: Rejected, sendEmailOrThrow: async (payload, options) => {
      deliveryKeys.push(options?.idempotencyKey)
      sends.push(payload)
      if (payload.to === failRecipient) throw new Rejected('Rejected')
      return { id: `accepted-${sends.length}` }
    } },
  }
  const mod = {}
  script.runInNewContext({ exports: mod, Buffer, Date, Intl, process: { env: {} }, require: name => mocks[name] ?? {} })
  const preview = (request, actor = staff) => mod.previewContractSaleInspectionConfirmations(actor, request)
  const schedule = (request, actor = staff) => mod.scheduleContractSaleInspection(actor, request)
  const run = async (request, actor = staff) => schedule({ ...request, previewFingerprint: (await preview(request, actor)).fingerprint }, actor)
  return { data, sends, deliveryKeys, receipts, events, history, audit, writes, preview, schedule, run, template: mod.DEFAULT_CONTRACT_SALE_INSPECTION_TEMPLATE, sales: mod, mocks }
}
