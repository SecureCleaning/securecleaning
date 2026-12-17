import assert from 'node:assert/strict'
import test from 'node:test'
import { parseInvoiceDirectoryQuery } from '../src/lib/invoiceDirectoryPolicy.ts'

process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'test-anon-key'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key'
const { getInvoiceDirectory } = await import('../src/lib/invoiceDirectory.ts')
const actor = { role: 'owner', id: 'owner' }
const filters = query => parseInvoiceDirectoryQuery(new URLSearchParams(query))
const sale = {
  id: 'sale', sale_code: 'PS-1', business_name: ' Example Client ', contact_name: 'Private name',
  site_suburb: ' Brunswick ', product_suburb: 'Old suburb', product: { state: 'VIC', suburb: 'Other suburb' },
}
const invoice = {
  id: 'one', sale, invoice_number: 'TEST-1', recipient_business_snapshot: 'Purchaser',
  total_inc_gst_cents: 100000, status: 'part_paid', due_on: null, issued_at: '2026-12-17',
}

// Exercise the real query builder without contacting the database.
function mockDirectory(t, read) {
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input)
    assert.equal(init.method, 'GET')
    assert.equal(url.hostname, 'example.supabase.co')
    const data = read(url.pathname.split('/').pop(), url.searchParams)
    return new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })
  })
}

test('pending amounts are grouped by intended invoice, separate from cleared payments and scoped to visible sales', async t => {
  const second = { ...invoice, id: 'two', invoice_number: 'TEST-2', status: 'paid' }
  const elsewhere = { ...invoice, id: 'hidden', sale: { ...sale, business_name: 'Excluded client', product: { state: 'NSW' } } }
  const payments = [
    { intended_invoice_id: 'one', amount_cents: 20000, status: 'confirmed' },
    { intended_invoice_id: 'one', amount_cents: 10050, status: 'pending' },
    { intended_invoice_id: 'one', amount_cents: 5040, status: 'pending' },
    { intended_invoice_id: 'two', amount_cents: 90000, status: 'rejected' },
  ]
  mockDirectory(t, (table, params) => {
    if (table === 'contract_sale_invoices') {
      assert.equal(params.get('sale.product.state'), 'eq.VIC')
      assert.match(params.get('select'), /business_name:client_snapshot->>business_name/)
      assert.match(params.get('select'), /site_suburb:site_snapshot->>suburb/)
      assert.doesNotMatch(params.get('select'), /email|address|phone|\*|private/)
      return [invoice, second, elsewhere]
    }
    if (table === 'contract_sale_payment_allocations') {
      assert.equal(params.get('invoice_id'), 'in.(one,two)')
      return [{ invoice_id: 'one', amount_cents: 20000 }, { invoice_id: 'two', amount_cents: 100000 }]
    }
    assert.equal(table, 'contract_sale_payments')
    assert.equal(params.get('select'), 'intended_invoice_id,amount_cents')
    assert.equal(params.get('intended_invoice_id'), 'in.(one,two)')
    assert.equal(params.get('status'), 'eq.pending')
    return payments.filter(p => p.status === 'pending')
  })
  const read = () => getInvoiceDirectory({ role: 'agent', id: 'agent', productState: 'VIC' }, filters(''))
  const result = await read()
  assert.deepEqual(result.invoices.map(i => [i.id, i.pendingCents, i.paidCents, i.status]), [
    ['one', 15090, 20000, 'part_paid'], ['two', 0, 100000, 'paid'],
  ])
  const first = result.invoices[0]
  assert.equal(first.totalCents - first.paidCents, 80000)
  assert.deepEqual([first.purchaser, first.clientName, first.suburb], ['Purchaser', 'Example Client', 'Brunswick'])
  assert.doesNotMatch(JSON.stringify(result), /Excluded client|Private name|Old suburb|Other suburb/)
  payments[1].status = 'rejected'
  assert.equal((await read()).invoices[0].pendingCents, 5040)
  payments[2].status = 'confirmed'
  assert.equal((await read()).invoices[0].pendingCents, 0)
})

test('pending filter uses the invoice payment relationship before paging and retains purchaser search', async t => {
  const offsets = []
  mockDirectory(t, (table, params) => {
    if (table === 'contract_sale_invoices') {
      assert.match(params.get('select'), /pending:contract_sale_payments!contract_sale_payments_intended_invoice_id_sale_id_fkey!inner\(\)/)
      assert.equal(params.get('pending.status'), 'eq.pending')
      assert.equal(params.has('status'), false)
      assert.equal(params.get('offset'), '25')
      assert.equal(params.get('limit'), '26')
      assert.match(params.get('or'), /recipient_business_snapshot.ilike.%Purchaser%/)
      return [{ ...invoice, sale: { ...sale, business_name: ' ', site_suburb: null, contact_name: 'Alex' } }]
    }
    if (table === 'contract_sale_payment_allocations') return []
    assert.equal(table, 'contract_sale_payments')
    assert.equal(params.get('order'), 'id.asc')
    offsets.push(params.get('offset'))
    return Array.from({ length: offsets.length === 1 ? 500 : 1 }, () => ({ intended_invoice_id: 'one', amount_cents: 10 }))
  })
  const result = await getInvoiceDirectory({ id: 'm', role: 'manager' }, filters('status=pending&page=1&q=Purchaser'))
  assert.deepEqual(offsets, ['0', '500'])
  assert.equal(result.invoices[0].pendingCents, 5010)
  assert.equal(result.invoices[0].clientName, 'Alex')
  assert.equal(result.invoices[0].suburb, 'Old suburb')
})

test('invoice without snapshots falls back to product suburb and never uses the purchaser as the client', async t => {
  mockDirectory(t, (table, params) => {
    if (table !== 'contract_sale_invoices') return []
    assert.equal(params.get('status'), 'eq.issued')
    assert.equal(params.has('pending.status'), false)
    return [{ ...invoice, status: 'issued', sale: { id: 'sale', product: sale.product } }]
  })
  const result = await getInvoiceDirectory(actor, filters('status=issued'))
  assert.equal(result.invoices[0].clientName, '')
  assert.equal(result.invoices[0].suburb, 'Other suburb')
})

test('unauthorised actors cannot query invoices and empty result pages do not query payments', async t => {
  let calls = 0
  mockDirectory(t, table => { calls++; assert.equal(table, 'contract_sale_invoices'); return [] })
  for (const role of ['staff', 'viewer', 'agent']) {
    await assert.rejects(getInvoiceDirectory({ role, id: 'other' }, filters('status=pending')), /Invoice access required/)
  }
  assert.equal(calls, 0)
  assert.deepEqual((await getInvoiceDirectory(actor, filters('status=pending'))).invoices, [])
  assert.equal(calls, 1)
})
