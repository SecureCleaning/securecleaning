import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import { inductionFixture, staff } from './induction.mjs'
import * as pdf from '../../src/lib/contractSaleChecklistPdf.ts'

const compile = name => new vm.Script(ts.transpileModule(readFileSync(new URL(`../../src/lib/${name}.ts`, import.meta.url), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText)
const email = compile('contractSaleChecklistEmail')
const delivery = compile('contractSaleCleanerPdfDelivery')
export const saleId = '11111111-1111-4111-8111-111111111111'
export const draft = {
  clientBusiness: 'Example Health', clientContact: 'Alex Park', clientEmail: 'client@example.test', clientPhone: '02 5550 0123',
  cleanerContact: 'Casey Green', cleanerEmail: 'cleaner@example.test', cleanerBusiness: 'Example Cleaning', cleanerPhone: '0400 000 999',
  siteName: 'Example Health', siteAddress: '10 Example Street, Sydney NSW 2000', inspectionDate: '2026-12-15',
  commencementDate: '2026-12-18', frequency: 'Weekly', cleaningTime: 'After hours', cleaningDays: 'Friday',
  alarmSecurity: 'SECRET ALARM', keyholderDetails: 'PRIVATE KEYHOLDER', keysItemsHandedOver: 'One access card',
  accessHours: 'After 6 pm', accessInstructions: 'Enter through reception.', hazards: 'Check the wet floor signs.',
  scopeReviewed: 'Walked through the treatment rooms together.', clientInstructions: 'Leave the reception lights on.',
  notes: 'Put out the bins before mopping.\nSend invoices to accounts@example.test.\n\nLast visit this year is 22 December.\nFirst visit next year is 12 January.\nCall the office before the first visit.',
  scopeSummary: 'HIDDEN summary',
}

export function checklistFixture(fail) {
  const f = inductionFixture(fail === 'rejected' ? draft.cleanerEmail : null)
  const { data, sales, mocks } = f
  const ledger = new Map()
  Object.assign(data.contract_product_sales, { id: saleId, cleaner_id: 'buyer', status: 'deposit_due' })
  data.contract_sale_payment_allocations = []
  data.contract_sale_agreements.status = 'sent'
  data.contract_sale_inspections = { notes: 'STAFF ONLY' }
  data.contract_sale_site_checklists = { id: 'check', sale_id: saleId, updated_at: '2026-12-15T10:00:00Z', status: 'draft', checklist_data: sales.parseChecklist(draft) }
  const scope = {
    summary: 'Office cleaning', frequency: 'Weekly', floorArea: 110, floors: 1, selectedOptions: [],
    rooms: [{ label: 'Reception', quantity: 1, size: 40, floor: 1, tasks: ['Clean the front doors'] }],
    sectionTitles: [{ label: 'Ground floor', beforeRoomIndex: 0 }], price: 'HIDDEN price',
  }
  const db = mocks['@/lib/supabase'].getAdminSupabase()
  const originalFrom = db.from
  db.from = table => {
    if (table !== 'contract_sale_followups') return originalFrom(table)
    const filters = {}
    const q = {
      select: () => q, eq(k, v) { filters[k] = v; return q }, order: () => q, limit: () => q,
      maybeSingle() {
        const row = [...ledger.values()].reverse().find(row => Object.entries(filters).every(([k, v]) => row[k] === v))
        return { data: row || null }
      },
      insert(row) {
        if (fail === 'just-sent') ledger.set('other', { ...row, id: 'other', status: 'sent', created_at: new Date().toISOString() })
        if (ledger.has(row.id) || [...ledger.values()].some(item => ['pending', 'unknown'].includes(item.status))) return { error: { code: '23505' } }
        ledger.set(row.id, { ...row, created_at: new Date().toISOString() })
        return {}
      },
      update(patch) {
        return { eq: (_, key) => {
          if (fail === 'archive') return { error: 'archive unavailable' }
          Object.assign(ledger.get(key), patch)
          return {}
        } }
      },
    }
    return q
  }
  mocks['@/lib/contractSales'] = sales
  mocks['@/lib/contractSaleChecklistPdf'] = pdf
  mocks['@/lib/contractProducts'].getContractProductCleanerScope = async () => {
    if (fail === 'private') throw new Error('Private scope')
    return { scope }
  }
  if (fail === 'unknown') mocks['@/lib/email'].sendEmailOrThrow = async payload => { f.sends.push(payload); throw new Error('Timeout') }
  const run = script => {
    const exports = {}
    script.runInNewContext({ exports, Buffer, Date, process: { env: {} }, require: name => mocks[name] ?? {} })
    return exports
  }
  mocks['@/lib/contractSaleCleanerPdfDelivery'] = run(delivery)
  const { contractSaleChecklistEmail } = run(email)
  const options = { saleId, updatedAt: data.contract_sale_site_checklists.updated_at, includeScope: false, includeSecurity: false }
  const request = (input, actor = staff) => contractSaleChecklistEmail(actor, input)
  const preview = (input, actor) => request({ action: 'checklist-email.preview', ...options, ...input }, actor)
  const send = (p, input, actor) => request({ action: 'checklist-email.send', ...options, fingerprint: p.fingerprint, requestId: crypto.randomUUID(), ...input }, actor)
  return { ...f, ledger, scope, request, preview, send, options }
}
