import { mintTestSession, installTestAccounts, testAccountResponse } from './security-auth-fixture.mjs'
import test from 'node:test'
import { createRequire } from 'node:module'
globalThis.require = createRequire(import.meta.url)
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'
installTestAccounts()
process.env.ADMIN_SESSION_SECRET = 'test-session-secret'
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'test-anon-key'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role-key'
process.env.RESEND_API_KEY = 'test-resend-key'
process.env.BULK_EMAIL_WORKER_SECRET = 'synthetic-worker-secret-32-characters'
const { parseCleanerEmailInput, renderCleanerEmail } = await import('../src/lib/cleanerEmailPolicy.ts')
const { previewCleanerEmail, deliverCleanerEmail: enqueueCleanerEmail, continueCleanerEmail: processOrResumeCleanerEmail } = await import('../src/lib/cleanerEmailDelivery.ts')
// Existing provider tests run the explicitly separate scheduler step after enqueue.
async function deliverCleanerEmail(actor, request) {
  const queued = await enqueueCleanerEmail(actor, request)
  return queued.duplicate ? queued : processOrResumeCleanerEmail(actor, request.requestId, true)
}
const continueCleanerEmail = (actor, id) => processOrResumeCleanerEmail(actor, id, true)
const { POST } = await import('../src/app/api/admin/cleaners/email/route.ts')
const { ADMIN_SESSION_COOKIE, createAdminSessionToken } = await import('../src/lib/adminAuth.ts')
const actor = { id: '11111111-1111-4111-8111-111111111111', username: 'staff', role: 'staff' }
const cleanerId = '22222222-2222-4222-8222-222222222222'
const draft = { emails: 'cleaner@example.test', subject: 'Hello {{first_name}}', body: 'Hi {{first_name}}', bodyHtml: '<p>Hi <strong>{{first_name}}</strong></p>' }
const sender = { displayName: 'Staff Member', jobTitle: 'Operations', phone: '0400000000', email: 'staff@example.test' }
const cleaner = { id: cleanerId, email: draft.emails, first_name: '<script>bad</script>', contact_name: 'Test Cleaner', business_name: 'Test Business', status: 'approved', broadcast_unsubscribe_token: 'test-token' }

test('recipient validation rejects duplicates, invalid addresses, oversized lists, unsupported fields and header injection', async () => {
  for (const change of [{ emails: '' }, { emails: 'bad' }, { emails: 'a@example.test,A@example.test' }, { emails: 'x'.repeat(300001) }, { subject: 'Hello\nBcc: bad@example.test' }, { body: '{{internal_notes}}' }]) {
    assert.throws(() => parseCleanerEmailInput({ ...draft, ...change }))
  }
  assert.equal(parseCleanerEmailInput({ ...draft, emails: ' CLEANER@EXAMPLE.TEST ' }).emails[0], 'cleaner@example.test')
})
test('only bulk email can opt out of copying the sender, without changing legacy hashes', () => {
  for (const ccSender of [null, 0, 'false', 'other@example.test', []]) {
    assert.throws(() => parseCleanerEmailInput({ ...draft, ccSender }), /copy the sender/)
  }
  assert.deepEqual(parseCleanerEmailInput({ ...draft, ccSender: false }), parseCleanerEmailInput(draft))
  const group = { ...draft, emails: 'one@example.test,two@example.test' }
  assert.deepEqual(parseCleanerEmailInput({ ...group, ccSender: true }), parseCleanerEmailInput(group))
  assert.equal(parseCleanerEmailInput({ ...group, ccSender: false }).ccSender, false)
})

test('rich personalisation keeps formatting while escaping cleaner values and unsafe HTML', async () => {
  const input = parseCleanerEmailInput({ ...draft, bodyHtml: draft.bodyHtml + '<script>alert(1)</script><a href="javascript:alert(1)">bad link</a>' })
  const rendered = renderCleanerEmail(input, cleaner, sender, 'https://example.test/unsubscribe?token=one')
  assert.match(rendered.html, /<strong>&lt;script&gt;bad&lt;\/script&gt;<\/strong>/)
  assert.doesNotMatch(rendered.html, /<script|javascript:/)
  assert.match(rendered.text, /Unsubscribe/)
  assert.match(rendered.html, /staff@example.test/)
})
test('new cleaner email API denies anonymous, viewer and regional agent sessions', async () => {
  for (const role of [null, 'viewer', 'agent']) {
    const headers = { 'Content-Type': 'application/json' }
    if (role) headers.cookie = `${ADMIN_SESSION_COOKIE}=${await mintTestSession({ ...actor, role })}`
    const response = await POST(new NextRequest('https://example.test/api/admin/cleaners/email', { method:'POST', headers, body:JSON.stringify({ action:'send',...draft }) }))
    assert.equal(response.status, role ? 403 : 401)
  }
})
function backend(options = {}) {
  const cleanerRows = options.count ? Array.from({length:options.count},(_,i)=>({...cleaner,id:`22222222-2222-4222-8222-${String(i).padStart(12,'0')}`,email:`cleaner${i}@example.test`})) : [cleaner]
  const staffRows = options.staffRows || [{id:actor.id,username:'staff',display_name:sender.displayName,job_title:sender.jobTitle,phone:sender.phone,email:sender.email,role:'staff',active:true}]
  let batch = null
  let entries = []
  let sent = 0
  const rpcCalls = []
  const payloads = []
  const fetch = async (url, init = {}) => {
    const path = String(url)
    const body = init.body ? JSON.parse(init.body) : null
    const json = (value, status = 200) => new Response(JSON.stringify(value), {status,headers:{'Content-Type':'application/json'}})
    if (path.includes('api.resend.com')) {
      sent++
      payloads.push(body)
      assert.match(new Headers(init.headers).get('Idempotency-Key'), /^cleaner-email\//)
      assert.ok(cleanerRows.some(c=>c.email===(Array.isArray(body.to) ? body.to[0] : body.to)))
      if (options.noCopy) assert.equal('cc' in body, false)
      else assert.deepEqual(Array.isArray(body.cc) ? body.cc : [body.cc], [(options.expectedSender || sender).email])
      assert.match(body.from, /<info@securecleaning\.com\.au>/)
      assert.ok(body.text.includes((options.expectedSender || sender).displayName))
      assert.ok(body.text.includes('securecleaning.com.au'))
      assert.ok(body.html.includes((options.expectedSender || sender).displayName))
      if (options.unknown) throw new Error('Provider timeout')
      if (options.quota) return json({statusCode:429,name:'monthly_quota_exceeded',message:'Quota'},429)
      if (options.failed) return json({statusCode:422,name:'validation_error',message:'Rejected'},422)
      return json({id:'provider-test-id'})
    }
    if (path.includes('/admin_staff_accounts?')) { const id = new URL(path).searchParams.get('id'); return json(id ? staffRows.find(row => 'eq.' + row.id === id) : staffRows) }
    if (path.includes('/cleaners?')) return json(cleanerRows.map(c=>({...c,status:options.status ?? 'approved'})))
    if (path.includes('/crm_email_suppressions?')) return json(options.suppressed?[{email_normalized:draft.emails}]:[])
    if (path.includes('/cleaner_do_not_deal?')) {
      const params = new URL(path).searchParams
      const recipients = params.get('email_normalized')
      assert.equal(params.get('select'), 'id')
      assert.equal(params.get('limit'), '1')
      const copy = options.noCopy ? '' : ',' + (options.expectedSender || sender).email
      assert.ok(cleanerRows.some(row => recipients === `in.(${row.email}${copy})`))
      return json([])
    }
    if (path.includes('/cleaner_broadcast_suppressions?')) return json([])
    if (path.includes('/background_email_jobs?')) return json({status:'running'})
    if (path.includes('/cleaner_email_batches?')) return json(batch)
    if (path.includes('/cleaner_emails?')) {
      if(init.method === 'PATCH'){ const params=new URL(path).searchParams; for(const entry of entries) if([...params].every(([key,value])=>key==='batch_id'||entry[key]===value.slice(3))) Object.assign(entry,body);return new Response(null,{status:204}) }
      return json(path.includes('delivery_outcome=eq.queued') ? entries.filter(e=>e.delivery_outcome==='queued').slice(0,Number(new URL(path).searchParams.get('limit')||entries.length)) : entries)
    }
    if (path.includes('/rpc/')) {
      const rpc = path.split('/rpc/')[1];rpcCalls.push(rpc)
      if (rpc === 'reserve_cleaner_email_batch_v2') {
        if (batch) return json(false)
        batch={id:body.p_id,actor_id:body.p_actor_id,input_hash:body.p_input_hash,delivery:body.p_delivery}
        entries=body.p_messages.map((m,i)=>({id:`33333333-3333-4333-8333-${String(i).padStart(12,'0')}`,cleaner_id:m.cleaner_id,to_email:m.email,subject:m.subject,delivery_outcome:'queued',final_html_snapshot:m.html,final_text_snapshot:m.text,delivery_headers:m.headers}))
        return json(true)
      }
      if (rpc === 'enqueue_background_email') return new Response(null,{status:204})
      if (rpc === 'acquire_cleaner_email_slot') return json(true)
      if (rpc === 'claim_cleaner_email_delivery') {
        const entry=entries.find(e=>e.id===body.p_email_id)
        if(entry.delivery_outcome!=='queued') return json(false)
        entry.delivery_outcome=options.changedAfterPreview?'skipped':'sending'
        return json(!options.changedAfterPreview)
      }
      if (rpc === 'complete_cleaner_email_delivery') { if(options.finalizeFailure) return json({message:'Synthetic database interruption'},500); entries.find(e=>e.id===body.p_email_id).delivery_outcome=body.p_outcome; return new Response(null,{status:204}) }
    }
    throw new Error(`Unexpected test endpoint: ${new URL(path).pathname}`)
  }
  return {fetch,get sent(){return sent},rpcCalls,payloads}
}
test('preview/send uses server-approved recipients and preview binding, with durable replay protection', async () => {
  const previous=globalThis.fetch; const mock=backend();globalThis.fetch=mock.fetch
  try {
    const preview=await previewCleanerEmail(actor,draft)
    const request={...draft,requestId:'44444444-4444-4444-8444-444444444444',fingerprint:preview.fingerprint}
    await assert.rejects(deliverCleanerEmail(actor,{...request,subject:'Changed'}),/Preview again/i)
    assert.equal(mock.sent,0)
    const result=await deliverCleanerEmail(actor,request)
    assert.equal(result.recipients[0].delivery_outcome,'sent')
    assert.equal(mock.sent,1)
    assert.equal((await deliverCleanerEmail(actor,request)).duplicate,true)
    assert.equal(mock.sent,1)
  } finally {globalThis.fetch=previous}
})
test('suppressed recipients fail preview and eligibility changes at claim skip sending',async()=>{
  const previous=globalThis.fetch
  try {
    for(const setting of [{suppressed:true}]){globalThis.fetch=backend(setting).fetch;await assert.rejects(previewCleanerEmail(actor,draft),/not an eligible/)}
    const mock=backend({changedAfterPreview:true});globalThis.fetch=mock.fetch
    const preview=await previewCleanerEmail(actor,draft)
    const result=await deliverCleanerEmail(actor,{...draft,requestId:'55555555-5555-4555-8555-555555555555',fingerprint:preview.fingerprint})
    assert.equal(result.recipients[0].delivery_outcome,'skipped');assert.equal(mock.sent,0)
  }finally{globalThis.fetch=previous}
})
test('provider rejection and unknown outcomes are recorded without automatic resend',async()=>{
  const previous=globalThis.fetch
  try{
    for(const [setting,outcome] of [[{failed:true},'failed'],[{unknown:true},'unknown']]){
      const mock=backend(setting);globalThis.fetch=mock.fetch
      const preview=await previewCleanerEmail(actor,draft)
      const request={...draft,requestId:'66666666-6666-4666-8666-666666666666',fingerprint:preview.fingerprint}
      assert.equal((await deliverCleanerEmail(actor,request)).recipients[0].delivery_outcome,outcome)
      await deliverCleanerEmail(actor,request);assert.equal(mock.sent,1)
    }
  }finally{globalThis.fetch=previous}
})

test('provider acceptance followed by finalization failure is never resent', async () => {
  const previous = globalThis.fetch
  const mock = backend({ finalizeFailure: true }); globalThis.fetch = mock.fetch
  try {
    const preview = await previewCleanerEmail(actor, draft)
    const request = { ...draft, requestId: '77777777-7777-4777-8777-777777777777', fingerprint: preview.fingerprint }
    try { await deliverCleanerEmail(actor, request) } catch { /* Status may remain pending after database failure. */ }
    const replay = await deliverCleanerEmail(actor, request)
    assert.equal(replay.duplicate, true)
    assert.equal(replay.recipients[0].delivery_outcome, 'sending')
    assert.equal(mock.sent, 1)
  } finally { globalThis.fetch = previous }
})

test('accepts 501 recipients and an explicit quota rejection pauses with unsent recipients retained', async () => {
  assert.equal(parseCleanerEmailInput({...draft,emails:Array.from({length:501},(_,i)=>`cleaner${i}@example.test`).join(',')}).emails.length,501)
  const previous=globalThis.fetch;const mock=backend({quota:true});globalThis.fetch=mock.fetch
  try {
    const preview=await previewCleanerEmail(actor,draft)
    const result=await deliverCleanerEmail(actor,{...draft,requestId:'88888888-8888-4888-8888-888888888888',fingerprint:preview.fingerprint})
    assert.equal(result.paused,true);assert.equal(result.inProgress,true)
    assert.equal(result.recipients[0].delivery_outcome,'queued');assert.equal(mock.sent,1)
  } finally {globalThis.fetch=previous}
})

test('large send progresses in bounded steps and resumes only queued recipients from saved content',async()=>{
  const previous=globalThis.fetch;const mock=backend({count:61});globalThis.fetch=mock.fetch
  try {
    const input={...draft,emails:Array.from({length:61},(_,i)=>`cleaner${i}@example.test`).join(',')}
    const preview=await previewCleanerEmail(actor,input)
    assert.equal(preview.recipients.filter(r=>r.html).length,1)
    const id='99999999-9999-4999-8999-999999999999'
    const first=await deliverCleanerEmail(actor,{...input,requestId:id,fingerprint:preview.fingerprint})
    assert.equal(mock.sent,10);assert.equal(first.inProgress,true)
    await continueCleanerEmail(actor,id);assert.equal(mock.sent,20)
    let last
    while(mock.sent<61){const before=mock.sent;last=await continueCleanerEmail(actor,id);assert.ok(mock.sent-before<=10)}
    assert.equal(mock.sent,61);assert.equal(last.inProgress,false)
    await continueCleanerEmail(actor,id);assert.equal(mock.sent,61)
  }finally{globalThis.fetch=previous}
})

test('bulk copy choice binds preview and replay, with no CC on resumed delivery and the same reply address', async () => {
  const previous = globalThis.fetch
  const mock = backend({ count: 11, noCopy: true })
  globalThis.fetch = mock.fetch
  try {
    const input = { ...draft, emails: Array.from({ length: 11 }, (_, i) => 'cleaner' + i + '@example.test').join(',') }
    const normal = await previewCleanerEmail(actor, input)
    assert.equal(normal.cc, sender.email)
    const off = { ...input, ccSender: false }
    const preview = await previewCleanerEmail(actor, off)
    assert.equal(preview.cc, null)
    assert.equal(preview.replyTo, sender.email)
    assert.notEqual(preview.fingerprint, normal.fingerprint)
    const requestId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
    await assert.rejects(enqueueCleanerEmail(actor, { ...off, requestId, fingerprint: normal.fingerprint }), /Preview again/)
    assert.equal(mock.payloads.length, 0)
    const request = { ...off, requestId, fingerprint: preview.fingerprint }
    const first = await deliverCleanerEmail(actor, request)
    assert.equal(first.inProgress, true)
    await assert.rejects(enqueueCleanerEmail(actor, { ...request, ccSender: true }), /different draft/)
    const result = await continueCleanerEmail(actor, requestId)
    assert.ok(result.recipients.every(row => row.delivery_outcome === 'sent'))
    assert.equal((await enqueueCleanerEmail(actor, request)).duplicate, true)
    assert.equal(mock.payloads.length, 11)
    for (const payload of mock.payloads) {
      assert.equal('cc' in payload || 'bcc' in payload, false)
      assert.deepEqual([payload.reply_to].flat(), [sender.email])
      assert.equal([payload.to].flat().length, 1)
    }
  } finally { globalThis.fetch = previous }
})

test('network owner sender choice binds preview, frozen delivery headers and permission', async () => {
  const previous = globalThis.fetch
  const owner = { ...actor, role: 'owner' }
  const agentId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  const selected = { displayName: 'Chosen Agent', email: 'agent@securecleaning.com.au', jobTitle: 'Agent', phone: '0400000001' }
  const staffRows = [
    { id: actor.id, username: 'staff', role: 'owner', active: true, display_name: sender.displayName, job_title: sender.jobTitle, phone: sender.phone, email: sender.email },
    { id: agentId, username: 'agent', role: 'agent', active: true, display_name: selected.displayName, job_title: selected.jobTitle, phone: selected.phone, email: selected.email },
  ]
  const mock = backend({ staffRows, expectedSender: selected }); globalThis.fetch = mock.fetch
  try {
    const input = { ...draft, senderStaffId: agentId }
    const preview = await previewCleanerEmail(owner, input)
    assert.equal(preview.from, 'Chosen Agent - Secure Cleaning <info@securecleaning.com.au>')
    assert.equal(preview.replyTo, selected.email); assert.equal(preview.cc, selected.email)
    const request = { ...input, fingerprint: preview.fingerprint, requestId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' }
    await assert.rejects(deliverCleanerEmail(owner, { ...request, senderStaffId: owner.id }), /Preview again/)
    await assert.rejects(previewCleanerEmail({ id: agentId, role: 'agent' }, { ...draft, senderStaffId: owner.id }), /cannot send/)
    const result = await deliverCleanerEmail(owner, request)
    assert.equal(result.recipients[0].delivery_outcome, 'sent')
    assert.equal(mock.sent, 1)
  } finally { globalThis.fetch = previous }
})


test('send and resume only enqueue; background delivery continues without browser activity', async () => {
  const previous=globalThis.fetch; const mock=backend({count:21}); globalThis.fetch=mock.fetch
  try {
    const input={...draft,emails:Array.from({length:21},(_,i)=>`cleaner${i}@example.test`).join(',')}
    const preview=await previewCleanerEmail(actor,input)
    const request={...input,requestId:'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',fingerprint:preview.fingerprint}
    const queued=await enqueueCleanerEmail(actor,request)
    assert.equal(queued.inProgress,true); assert.equal(mock.sent,0)
    await processOrResumeCleanerEmail(actor,request.requestId); assert.equal(mock.sent,0)
    // Three scheduled ticks, no browser status/continue/send requests.
    for(let i=0;i<3;i++) await continueCleanerEmail(actor,request.requestId)
    assert.equal(mock.sent,21)
    await enqueueCleanerEmail(actor,request); await continueCleanerEmail(actor,request.requestId)
    assert.equal(mock.sent,21)
  } finally { globalThis.fetch=previous }
})

 test('all cleaner workflow statuses can preview without approval',async()=>{
 const previous=globalThis.fetch
 try { for(const status of ['lead','pending_approval','approved','paused','rejected','inactive']) {
 const mock=backend({status});globalThis.fetch=mock.fetch
 const result=await previewCleanerEmail(actor,draft);assert.equal(result.recipients.length,1);assert.equal(mock.sent,0)
 }} finally {globalThis.fetch=previous}
 })
