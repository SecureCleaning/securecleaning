import test from 'node:test'
import { createRequire } from 'node:module'
globalThis.require = createRequire(import.meta.url)
import assert from 'node:assert/strict'
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fixture.invalid'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = 'synthetic-anon'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'synthetic-service'
process.env.RESEND_API_KEY = 're_synthetic'
const { savedQuoteDocument } = await import('./fixtures/crm-follow-up-quote.mjs')
const { buildCrmOriginalEmailQuote, crmFollowUpSubject } = await import('../src/lib/crmEmailFollowUp.ts')
const { previewClientCrmEmail, sendClientCrmEmail } = await import('../src/lib/clientCrmEmail.ts')
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const actor = { id: id(1), role: 'agent' }
const original = { id:id(2), opportunity_id:id(3), contact_id:id(4), to_email:'client@example.test', status:'sent', sent_at:'2026-10-20T01:00:00Z', subject_snapshot:'Original subject', body_snapshot:'Original message <script>alert(1)</script>', signature_snapshot:'Original signature', sender_name:'Original Sender', from_email:'agent@securecleaning.com.au' }
const input = { opportunityId:id(3), followUpToId:id(2), subject:'Re: Original subject', body:'Hi <<first_name>>, did you receive this?' }
function fixture(options={}) {
  const calls=[], sends=[], snapshots=[], finalizations=[]
  return { calls,sends,snapshots,finalizations,fetch:async (url,init={})=>{
    const parsed=new URL(String(url)), table=parsed.pathname.split('/').pop(), method=init.method || 'GET'
    calls.push(table)
    const body=init.body?JSON.parse(init.body):null
    let data
    if(parsed.hostname==='api.resend.com') { sends.push(body); data={id:'provider-id'} }
    else if(parsed.hostname!=='fixture.invalid') throw new Error('Unexpected external URL')
    else if(table==='admin_staff_accounts') data={id:actor.id,role:options.role||'agent',active:true,display_name:options.senderName||'Agent',job_title:'Regional Agent',phone:'0400000000',email:options.senderEmail||'agent@securecleaning.com.au'}
    else if(table==='crm_opportunities') data={id:id(3),primary_contact_id:id(4),organisation_id:id(5),site_id:null,assigned_staff_id:options.assignedStaffId||(options.denied?id(99):actor.id)}
    else if(table==='crm_opportunity_intakes') data={lead_id:id(6)}
    else if(table==='leads') data={email:'client@example.test',contact_basis:'enquiry',source_explanation:'you requested information'}
    else if(table==='clients') data={id:id(4),email:'client@example.test',first_name:'Test',unsubscribe_token:'fixture-token'}
    else if(table==='crm_organisations') data={id:id(5),business_name:'Example Business'}
    else if(table==='quote_send_attempts') data={id:id(20),quote_ref:'SC-TEST',recipient:'client@example.test',document_version:2,document_snapshot:savedQuoteDocument(),finalized_at:'2026-10-20T01:00:00Z',actor:{name:'Original Sender'},email_snapshot:{subject:'Quote SC-TEST',from:'Original Sender <agent@securecleaning.com.au>',html:'<p>Hi Test,</p><p>Here is every paragraph of your original quote.</p><p>Our agreed price is $345 per visit.</p><p>Final paragraph and signature.</p>'},...options.quote}
    else if(table==='quotes') data={id:id(21)}
    else if(table==='crm_opportunity_quotes') data=options.unlinked?null:{quote_id:id(21)}
    else if(table==='crm_communications' && method==='PATCH') { snapshots.push(body); data=null }
    else if(table==='crm_communications') data=parsed.searchParams.get('id')==='eq.'+id(2)?{...original,...options.original}:null
    else if(table==='crm_email_suppressions') data=options.suppressed?{reason:'unsubscribed'}:null
    else if(table==='cleaner_do_not_deal') {
      assert.equal(parsed.searchParams.get('email_normalized'), `in.(client@example.test,${options.senderEmail || 'agent@securecleaning.com.au'})`)
      data=[]
    }
    else if(table==='claim_client_crm_communication') data=id(8)
    else if(table==='finalize_client_crm_communication') { finalizations.push(body); data=null }
    else throw new Error('Unexpected fixture request '+table)
    return new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}})
  }}
}
test('follow-up quotes text safely and avoids stacking Re prefixes',()=>{
  const quote=buildCrmOriginalEmailQuote(original,id(3),id(4),'client@example.test')
  assert.match(quote.html,/&lt;script&gt;/);assert.doesNotMatch(quote.html,/<script>/)
  assert.match(quote.text,/Original subject/);assert.match(quote.text,/20 Oct 2026/)
  assert.equal(crmFollowUpSubject('re: Hello'),'re: Hello');assert.equal(crmFollowUpSubject('Hello'),'Re: Hello')
  for(const patch of [{status:'unknown'},{status:'rejected'},{contact_id:id(9)},{opportunity_id:id(9)},{to_email:'other@example.test'},{sent_at:null},{body_snapshot:''}]) assert.throws(()=>buildCrmOriginalEmailQuote({...original,...patch},id(3),id(4),'client@example.test'))
})
test('real CRM preview/send path includes original and stores relationship using mocked services only',async()=>{
  const saved=globalThis.fetch, backend=fixture();globalThis.fetch=backend.fetch
  try {
    const preview=await previewClientCrmEmail(actor,input)
    assert.match(preview.html,/Hi Test/);assert.match(preview.html,/Earlier email/);assert.match(preview.html,/Original signature/)
    assert.equal(backend.sends.length,0)
    const result=await sendClientCrmEmail(actor,{...input,previewFingerprint:preview.previewFingerprint,idempotencyKey:id(10)})
    assert.equal(result.status,'sent');assert.equal(backend.sends.length,1)
    assert.equal(backend.sends[0].html,preview.html)
    assert.equal(backend.snapshots[0].follow_up_to_id,id(2))
    assert.match(backend.snapshots[0].final_text_snapshot,/Original subject/)
  } finally {globalThis.fetch=saved}
})
test('authorization, original recipient/status, suppression and preview changes block sending',async()=>{
  const saved=globalThis.fetch
  try {
    for(const options of [{denied:true},{original:{to_email:'other@example.test'}},{original:{status:'unknown'}}]){
      const backend=fixture(options);globalThis.fetch=backend.fetch
      await assert.rejects(previewClientCrmEmail(actor,input));assert.equal(backend.sends.length,0)
    }
    for(const options of [{suppressed:true},{}]){
      const backend=fixture(options);globalThis.fetch=backend.fetch
      const preview=await previewClientCrmEmail(actor,input)
      await assert.rejects(sendClientCrmEmail(actor,{...input,...(options.suppressed?{}:{followUpToId:null}),previewFingerprint:preview.previewFingerprint,idempotencyKey:id(11)}))
      assert.equal(backend.sends.length,0)
    }
  } finally {globalThis.fetch=saved}
})

test('archived quote wording is complete; attachment is opt-in, exact-version PDF, fingerprinted and audited',async()=>{
  const saved=globalThis.fetch, backend=fixture();globalThis.fetch=backend.fetch
  const request={...input,followUpToId:null,followUpQuoteSendId:id(20)}
  try {
    const without=await previewClientCrmEmail(actor,request)
    assert.match(without.text,/every paragraph/);assert.match(without.text,/Final paragraph and signature/)
    assert.deepEqual(without.attachments,[]);assert.deepEqual(without.warnings,[])
    await sendClientCrmEmail(actor,{...request,previewFingerprint:without.previewFingerprint,idempotencyKey:id(30)})
    assert.equal(backend.sends[0].attachments,undefined)
    const withAttachment={...request,quoteAttachmentSendId:id(20)}
    await assert.rejects(sendClientCrmEmail(actor,{...withAttachment,previewFingerprint:without.previewFingerprint,idempotencyKey:id(31)}),/Preview this exact email/)
    const preview=await previewClientCrmEmail(actor,withAttachment)
    assert.notEqual(preview.previewFingerprint,without.previewFingerprint)
    assert.equal(preview.attachments[0].filename,'quote-SC-TEST-v2.pdf')
    assert.match(preview.attachments[0].url,/format=pdf/)
    await sendClientCrmEmail(actor,{...withAttachment,previewFingerprint:preview.previewFingerprint,idempotencyKey:id(32)})
    const attachment=backend.sends[1].attachments[0], pdf=Buffer.from(attachment.content,'base64').toString('latin1')
    assert.equal(attachment.content_type,'application/pdf');assert.match(pdf,/^%PDF-/)
    for(const text of ['SC-TEST','345','Main office'.toUpperCase(),'Equipment and materials','External windows']) assert.ok(pdf.includes(text),text)
    assert.doesNotMatch(pdf,/PRIVATE-COST|PRIVATE-STAFF-NOTE|\$600/)
    assert.equal(backend.sends[1].html,preview.html)
    assert.equal(backend.finalizations[1].p_audit_details.quoteAttachment.version,2)
    assert.match(backend.finalizations[1].p_audit_details.quoteAttachment.sha256,/^[a-f0-9]{64}$/)
    assert.match(backend.snapshots.at(-1).final_text_snapshot,/quote-SC-TEST-v2.pdf/)
  } finally {globalThis.fetch=saved}
})
test('older quote emails explicitly disclose missing wording and omit empty sender brackets',async()=>{
  const saved=globalThis.fetch, backend=fixture({quote:{email_snapshot:null}});globalThis.fetch=backend.fetch
  try {
    const preview=await previewClientCrmEmail(actor,{...input,followUpToId:null,followUpQuoteSendId:id(20),quoteAttachmentSendId:id(20)})
    assert.match(preview.warnings[0],/wording.*unavailable/)
    assert.match(preview.text,/Earlier quote reference/);assert.doesNotMatch(preview.text,/<>/)
    assert.equal(preview.attachments.length,1);assert.equal(backend.sends.length,0)
  } finally {globalThis.fetch=saved}
})
test('quote attachments reject wrong recipient, wrong version, unlinked quote and unauthorized actor',async()=>{
  const saved=globalThis.fetch
  try {
    for(const options of [{quote:{recipient:'other@example.test'}},{quote:{document_version:3}},{quote:{document_snapshot:null}},{unlinked:true},{denied:true}]) {
      const backend=fixture(options);globalThis.fetch=backend.fetch
      await assert.rejects(previewClientCrmEmail(actor,{...input,quoteAttachmentSendId:id(20)}))
      assert.equal(backend.sends.length,0)
    }
    const backend=fixture();globalThis.fetch=backend.fetch
    await assert.rejects(previewClientCrmEmail(actor,{...input,followUpToId:null,followUpQuoteSendId:id(20),quoteAttachmentSendId:id(22)}),/same sent quote version/)
    const request={...input,quoteAttachmentSendId:id(20)}
    const preview=await previewClientCrmEmail(actor,request)
    globalThis.fetch=fixture({quote:{document_snapshot:{...savedQuoteDocument(),firmQuoteDraft:{...savedQuoteDocument().firmQuoteDraft,finalPerVisit:'999'}}}}).fetch
    await assert.rejects(sendClientCrmEmail(actor,{...request,previewFingerprint:preview.previewFingerprint,idempotencyKey:id(33)}),/Preview this exact email/)
  } finally {globalThis.fetch=saved}
})
test('a follow-up of a follow-up retains its saved message chain without the old unsubscribe URL',()=>{
  const result=buildCrmOriginalEmailQuote({...original,final_text_snapshot:'Second message\n\nEarlier email: First message\n\nOld footer https://example.test/unsubscribe?secret',footer_snapshot:'Old footer https://example.test/unsubscribe?secret'},id(3),id(4),'client@example.test')
  assert.match(result.text,/Second message/);assert.match(result.text,/First message/)
  assert.doesNotMatch(result.text,/unsubscribe|secret/)
})

test('internal requested-information context preserves preview wording, checks exact recipient and cannot be supplied in API input',async()=>{
 const saved=globalThis.fetch,backend=fixture();globalThis.fetch=backend.fetch
 const request={opportunityId:id(3),subject:'Information for <<business_name>>',body:'Hi <<first_name>>'}
 const context={expectedRecipient:'CLIENT@EXAMPLE.TEST',tokens:{first_name:'Requested name',business_name:'Requested business'},sourceExplanation:'you requested a brochure during a call'}
 try {
  const preview=await previewClientCrmEmail(actor,request,context)
  assert.match(preview.html,/Hi Requested name/);assert.equal(preview.subject,'Information for Requested business')
  const normal=await previewClientCrmEmail(actor,{...request,requestedInformation:context})
  assert.match(normal.html,/Hi Test/);assert.doesNotMatch(normal.html,/Requested name/)
  await assert.rejects(()=>previewClientCrmEmail(actor,request,{...context,expectedRecipient:'other@example.test'}),/emails do not match/)
  assert.equal(backend.sends.length,0)
  await sendClientCrmEmail(actor,{...request,previewFingerprint:preview.previewFingerprint,idempotencyKey:id(80)},context)
  assert.equal(backend.sends.length,1);assert.equal(backend.sends[0].to,'client@example.test');assert.equal(backend.sends[0].html,preview.html)
  assert.equal(backend.snapshots[0].follow_up_at,null)
 } finally {globalThis.fetch=saved}
})

test('owner brochure identity controls actual From Reply-To CC and signature independently of regional assignment',async()=>{
 const saved=globalThis.fetch,backend=fixture({role:'owner',assignedStaffId:id(99),senderName:'Lyle Sinclair',senderEmail:'lyle@securecleaning.com.au'});globalThis.fetch=backend.fetch
 const owner={...actor,role:'owner'},request={opportunityId:id(3),senderStaffId:actor.id,subject:'Brochure',body:'Hi <<first_name>>'}
 const context={expectedRecipient:'client@example.test',tokens:{first_name:'Requested'},sourceExplanation:'you requested information'}
 try {
  const preview=await previewClientCrmEmail(owner,request,context)
  assert.equal(preview.from,'Lyle Sinclair - Secure Cleaning <lyle@securecleaning.com.au>');assert.equal(preview.cc,'lyle@securecleaning.com.au')
  await sendClientCrmEmail(owner,{...request,idempotencyKey:id(90),previewFingerprint:preview.previewFingerprint},context)
  assert.equal(backend.sends.length,1);const mail=backend.sends[0]
  assert.equal(mail.from,preview.from);assert.equal(mail.cc,'lyle@securecleaning.com.au');assert.equal(mail.reply_to,'lyle@securecleaning.com.au');assert.match(mail.html,/Lyle Sinclair/);assert.equal(mail.to,'client@example.test')
 } finally {globalThis.fetch=saved}
})
