import test from 'node:test'
import assert from 'node:assert/strict'
process.env.NEXT_PUBLIC_SUPABASE_URL='https://example.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY='test-anon-key'
process.env.SUPABASE_SERVICE_ROLE_KEY='test-service-role-key'
const { getCommissionReviewRows } = await import('../src/lib/commissionReview.ts')
const { getCommissionWorkspace } = await import('../src/lib/commissions.ts')

test('owner review identifies each client and job suburb independently of balances and keeps the owner out of referral rules', async () => {
  const original = globalThis.fetch
  const lyle = '5576f929-8464-49bf-8a41-1341a8b11cd6'
  const json = data => new Response(JSON.stringify(data), { headers: { 'Content-Type': 'application/json' } })
  const agent = { id: 'seller', display_name: 'Regional agent' }
  const reviews = ['pending', 'legacy', 'contact', 'missing'].map(sale_id => ({
    sale_id, sale_code: 'PS-' + sale_id, status: 'balance_due', review_reason: 'Review agents',
  }))
  globalThis.fetch = async (url, init) => {
    const u = new URL(url), table = u.pathname.split('/').pop()
    assert.equal(init.method, 'GET')
    if (table === 'admin_staff_accounts') {
      assert.equal(u.searchParams.get('active'), 'eq.true')
      assert.equal(u.searchParams.get('or'), `(role.eq.agent,and(role.eq.owner,id.eq.${lyle}))`)
      return json([{ ...agent, role: 'agent' }, { id: lyle, role: 'owner', display_name: 'Lyle Sinclair' }])
    }
    if (table === 'contract_commission_attribution_status') return json(reviews)
    if (table === 'contract_commission_settings') return json({ win_bps: 2000, sale_bps: 2000 })
    if (table === 'contract_commission_balances') return json([{ sale_id: 'assigned', sale_code: 'PS-1', agent_id: lyle }])
    if (table === 'contract_commission_assignments') {
      assert.equal(u.searchParams.get('sale_id'), 'in.(assigned)')
      return json([{ sale_id: 'assigned', win_agent_id: lyle, sale_agent_id: lyle, win_bps: 2000, sale_bps: 2000 }])
    }
    if (table === 'contract_product_sales') {
      const select = u.searchParams.get('select')
      assert.match(select, /site_suburb:site_snapshot->>suburb,product_suburb:product_snapshot->>suburb/)
      assert.doesNotMatch(select, /email|phone|address|cleaner|\*/)
      assert.equal(u.searchParams.get('id'), 'in.(assigned,contact,legacy,missing,pending)')
      return json([
        { id: 'assigned', business_name: 'Dental Group', product_suburb: 'Carlton' },
        { id: 'pending', business_name: ' Dental Group ', site_suburb: ' Brunswick ', product_suburb: 'Elsewhere', contact_name: 'Private name' },
        { id: 'legacy', opportunity_id: 'opp', product_id: 'product', business_name: '  ' },
        { id: 'contact', contact_name: 'Alex Example', site_suburb: ' ', product_suburb: 'Kew' },
      ])
    }
    if (table === 'crm_opportunities') return json([{ id: 'opp', primary_contact_id: 'contact' }])
    if (table === 'clients') return json([{ id: 'contact', business_name: 'Medical Centre' }])
    if (table === 'contract_products') {
      assert.equal(u.searchParams.get('id'), 'in.(product)')
      return json([{ id: 'product', suburb: 'Richmond' }])
    }
    return json([])
  }
  try {
    const result = await getCommissionWorkspace({ role: 'owner', id: 'owner' })
    assert.deepEqual(result.agents, [agent])
    assert.deepEqual(result.ownerRecipient, { id: lyle, display_name: 'Lyle Sinclair' })
    assert.deepEqual(result.sales.map(row => [row.sale_code, row.clientName, row.suburb]), [
      ['PS-contact', 'Alex Example', 'Kew'], ['PS-legacy', 'Medical Centre', 'Richmond'],
      ['PS-missing', undefined, undefined], ['PS-pending', 'Dental Group', 'Brunswick'],
    ])
    assert.equal(result.assignments[0].clientName, 'Dental Group')
    assert.equal(result.assignments[0].suburb, 'Carlton')
    assert.equal(result.balances.length, 1)
    assert.equal(result.balances[0].suburb, undefined)
    assert.doesNotMatch(JSON.stringify(result), /Private name|Elsewhere/)
  } finally { globalThis.fetch = original }
})

test('commission review reads all pages, excludes assigned/cancelled sales and prioritises action-ready sales', async () => {
  const original=globalThis.fetch
  let calls=0
  globalThis.fetch=async url=>{
    const u=new URL(url)
    assert.equal(u.searchParams.get('has_assignment'),'eq.false')
    assert.equal(u.searchParams.get('status'),'neq.cancelled')
    const rows=calls++===0 ? Array.from({length:500},(_,i)=>({sale_id:`id-${i}`,sale_code:`PS-${i}`,status:'draft',review_reason:'Review',win_agent_id:null,sale_agent_id:'known'})) : [{sale_id:'complete',sale_code:'PS-complete',status:'completed',review_reason:'Missing winner'}]
    return new Response(JSON.stringify(rows),{headers:{'Content-Type':'application/json'}})
  }
  try {
    const rows=await getCommissionReviewRows()
    assert.equal(rows.length,501)
    assert.equal(rows[0].id,'complete')
    assert.equal(rows[1].suggestedWinAgentId,null)
    assert.equal(rows[1].suggestedSaleAgentId,'known')
  } finally { globalThis.fetch=original }
})

test('sale review lookup stays within authorised IDs and fails closed on a read error',async()=>{
  const original=globalThis.fetch
  let calls=0
  globalThis.fetch=async url=>{
    calls++
    const u=new URL(url)
    assert.equal(u.searchParams.get('sale_id'),'in.(allowed-sale)')
    return new Response(JSON.stringify({message:'lookup failed'}),{status:400,headers:{'Content-Type':'application/json'}})
  }
  try {
    assert.deepEqual(await getCommissionReviewRows([]),[])
    assert.equal(calls,0)
    await assert.rejects(getCommissionReviewRows(['allowed-sale']))
    assert.equal(calls,1)
  } finally {globalThis.fetch=original}
})
