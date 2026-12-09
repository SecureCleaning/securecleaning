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
    if(parsed.hostname==='api.resend.com') { sends.push(body); if(options.reject) return new Response(JSON.stringify({message:'Rejected',name:'validation_error'}),{status:422}); data={id:'provider-id'} }
    else if(parsed.hostname!=='fixture.invalid') throw new Error('Unexpected external URL')
    else if(table==='admin_staff_accounts') data={id:actor.id,role:'agent',active:true,display_name:'Agent',job_title:'Regional Agent',phone:'0400000000',email:'agent@securecleaning.com.au'}
    else if(table==='crm_opportunities') data={id:id(3),primary_contact_id:id(4),organisation_id:id(5),site_id:null,assigned_staff_id:options.denied?id(99):actor.id}
    else if(table==='crm_opportunity_intakes') data={lead_id:id(6)}
    else if(table==='leads') data={email:'client@example.test',contact_basis:'purchased_lead',city:'sydney',source_explanation:'you requested information'}
    else if(table==='clients') data={phone:options.phone || '0412345678',id:id(4),email:'client@example.test',first_name:'Test',unsubscribe_token:'fixture-token'}
    else if(table==='crm_organisations') data={id:id(5),business_name:'Example Business'}
    else if(table==='quote_send_attempts') data={id:id(20),quote_ref:'SC-TEST',recipient:'client@example.test',document_version:2,document_snapshot:savedQuoteDocument(),finalized_at:'2026-10-20T01:00:00Z',actor:{name:'Original Sender'},email_snapshot:{subject:'Quote SC-TEST',from:'Original Sender <agent@securecleaning.com.au>',html:'<p>Hi Test,</p><p>Here is every paragraph of your original quote.</p><p>Our agreed price is $345 per visit.</p><p>Final paragraph and signature.</p>'},...options.quote}
    else if(table==='quotes') data={id:id(21)}
    else if(table==='crm_opportunity_quotes') data=options.unlinked?null:{quote_id:id(21)}
    else if(table==='crm_communications' && method==='PATCH') { snapshots.push(body); data=null }
    else if(table==='crm_communications') data=parsed.searchParams.get('id')==='eq.'+id(2)?{...original,...options.original}:null
    else if(table==='crm_email_templates') data={id:id(7),visibility:'shared',status:'published',current_version:1,sms_notification:options.otherTemplate?null:'purchased_lead_first_outreach'}
    else if(table==='crm_email_template_version_documents') data=[]
    else if(table==='sms_settings') data={auto_enabled:true,delay_minutes:5,max_parts:2}
    else if(table==='sms_preferences') data=options.preference || null
    else if(table==='sms_jobs') data=options.already?[{id:id(80)}]:[]
    else if(table==='admin_audit_log') data=null
    else if(table==='crm_email_suppressions') data=options.suppressed?{reason:'unsubscribed'}:null
    else if(table==='cleaner_do_not_deal') {
      assert.equal(parsed.searchParams.get('email_normalized'), 'in.(client@example.test,agent@securecleaning.com.au)')
      data=[]
    }
    else if(table==='claim_client_crm_communication') data=id(8)
    else if(table==='finalize_client_crm_communication') { finalizations.push(body); data=null }
    else throw new Error('Unexpected fixture request '+table)
    return new Response(JSON.stringify(data),{headers:{'Content-Type':'application/json'}})
  }}
}

const { OUTREACH_SMS_MESSAGE, outreachSmsReason } = await import('../src/lib/crmOutreachSms.ts')
const {smsSegments}=await import('../src/lib/smsPolicy.ts')
process.env.VERCEL_ENV='production'
process.env.SMS_LIVE_SEND_ENABLED='true'
const request={...input,followUpToId:null,templateId:id(7),smsPermissionConfirmed:true}
test('purchased-lead preview is read-only and exact SMS snapshot follows the successful send',async()=>{
 const saved=globalThis.fetch
 try {
  for(const role of ['owner','agent']) {
   const backend=fixture();globalThis.fetch=backend.fetch
   const who={...actor,role},preview=await previewClientCrmEmail(who,request)
   assert.equal(preview.sms.willQueue,true);assert.equal(preview.sms.mobile,'61412345678');assert.equal(preview.sms.message,OUTREACH_SMS_MESSAGE)
   assert.equal(backend.sends.length,0);assert.equal(backend.snapshots.length,0);assert.equal(backend.finalizations.length,0)
   assert.ok(preview.warnings.some(w=>w.includes(OUTREACH_SMS_MESSAGE)))
   await sendClientCrmEmail(who,{...request,previewFingerprint:preview.previewFingerprint,idempotencyKey:id(22)})
   assert.equal(backend.sends.length,1);assert.equal(backend.finalizations.length,1)
   assert.equal(backend.snapshots[0].outreach_sms_snapshot.message,preview.sms.message)
   assert.equal(backend.snapshots[0].outreach_sms_snapshot.permissionConfirmed,true)
  }
 }finally{globalThis.fetch=saved}
})
test('permission, opt-outs, first-send dedupe and changed preview are enforced without blocking email-only',async()=>{
 const saved=globalThis.fetch
 try {
  for(const [options,patch,expected] of [[{},{smsPermissionConfirmed:false},/Confirm/],[{preference:{consent:false,opted_out:true}},{},/opted out/],[{already:true},{},/already/],[{phone:'0299999999'},{},/mobile/],[{},{followUpToId:id(2)},/follow-up/]]) {
   const backend=fixture(options);globalThis.fetch=backend.fetch
   const preview=await previewClientCrmEmail(actor,{...request,...patch})
   assert.equal(preview.sms.willQueue,false);assert.match(preview.sms.status,expected);assert.equal(backend.sends.length,0)
  }
  const backend=fixture();globalThis.fetch=backend.fetch;const preview=await previewClientCrmEmail(actor,request)
  await assert.rejects(sendClientCrmEmail(actor,{...request,smsPermissionConfirmed:false,previewFingerprint:preview.previewFingerprint,idempotencyKey:id(23)}),/Preview this exact email/)
  globalThis.fetch=fixture({phone:'0412349999'}).fetch
  await assert.rejects(sendClientCrmEmail(actor,{...request,previewFingerprint:preview.previewFingerprint,idempotencyKey:id(23)}),/Preview this exact email/)
  assert.equal(backend.sends.length,0)
  const unrelated=fixture({otherTemplate:true});globalThis.fetch=unrelated.fetch
  assert.equal((await previewClientCrmEmail(actor,request)).sms,null)
 }finally{globalThis.fetch=saved}
})
test('rejected provider outcome never finalizes the email and unauthorized agents cannot prepare SMS',async()=>{
 const saved=globalThis.fetch
 try {
  const backend=fixture({reject:true});globalThis.fetch=backend.fetch
  const preview=await previewClientCrmEmail(actor,request)
  await assert.rejects(sendClientCrmEmail(actor,{...request,previewFingerprint:preview.previewFingerprint,idempotencyKey:id(24)}))
  assert.equal(backend.finalizations.length,0)
  globalThis.fetch=fixture({denied:true}).fetch
  await assert.rejects(previewClientCrmEmail(actor,request),/Opportunity not found/)
 }finally{globalThis.fetch=saved}
})
test('SMS identifies the sender, mentions junk folder, and fits existing two-part limit',()=>{
 assert.equal(smsSegments(OUTREACH_SMS_MESSAGE).segments,1)
 assert.match(OUTREACH_SMS_MESSAGE,/junk folder/);assert.match(OUTREACH_SMS_MESSAGE,/touch shortly/);assert.match(OUTREACH_SMS_MESSAGE,/Reply STOP to opt out\.$/)
 assert.match(outreachSmsReason({enabled:true,active:true,followUp:false,contactBasis:'inferred_business_interest'}),/Purchased lead/)
})
