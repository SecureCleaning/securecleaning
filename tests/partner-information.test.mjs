import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import * as crypto from 'node:crypto'
import * as policy from '../src/lib/partnerInformationPolicy.ts'
import * as booking from '../src/lib/partnerBookingPolicy.ts'
const company={id:'company',name:'Test caller',active:true,cities:['sydney'],assignee_ids:['agent'],expires_at:null}
const actor={id:'caller',session_version:'session',company}
const input={businessName:'Example',firstName:'Alex',email:' ALEX@EXAMPLE.TEST ',phone:'',city:'sydney',suburb:'Sydney',postcode:'2000',notes:'internal',followUpDate:'',emailConsent:true,idempotencyKey:'11111111-1111-4111-8111-111111111111'}
test('brochure details validate locality, optional phone/date and explicit requested-email consent',()=>{
 const details=policy.partnerInformationDetails(input,company); assert.equal(details.email,'alex@example.test');assert.equal(details.phone,'')
 assert.equal(policy.informationRequestKey(input),input.idempotencyKey)
 for(const update of [{email:'a@x.test,b@y.test'},{email:'a@x.test\nBcc:x'},{phone:'letters only'},{businessName:''},{firstName:''},{postcode:'3000'},{followUpDate:'2020-01-01'},{followUpDate:'2099-02-31'},{notes:'x'.repeat(1501)}]) assert.throws(()=>policy.partnerInformationDetails({...input,...update},company))
 assert.throws(()=>policy.partnerInformationDetails(input,{...company,active:false}));assert.throws(()=>policy.informationRequestKey({...input,emailConsent:false}));assert.throws(()=>policy.informationRequestKey({...input,idempotencyKey:'bad'}))
})
function service({status='queued',claim=true,sendFailure=false,attachments=1,templateCount=1,reused=false,ownerActive=true,ownerEmail=policy.PARTNER_INFORMATION_SENDER_EMAIL,regionalId='staff'}={}){
 const calls=[]; const regional={id:regionalId,role:'agent',active:true,availabilityAssigneeId:'agent',displayName:'Sender',email:'sender@example.test'}
 const sender={id:policy.PARTNER_INFORMATION_SENDER_ID,role:'owner',active:ownerActive,availabilityAssigneeId:null,displayName:'Lyle Sinclair',email:ownerEmail}
 const template={id:'template',name:policy.PARTNER_INFORMATION_TEMPLATE,subject:'Subject',body:'Hi <<first_name>>',current_version:3}
 const db={from(table){const q={select(){return q},eq(){return q},update(values){calls.push(['update',table,values]);return q},maybeSingle:async()=>({data:claim?{id:'request'}:null}),then(resolve){return Promise.resolve({data:table==='crm_email_templates'?Array(templateCount).fill(template):null}).then(resolve)}};return q},rpc:async(name,values)=>{calls.push(['reserve',name,values]);return {data:{id:input.idempotencyKey,opportunity_id:'opportunity',sender_id:sender.id,assigned_staff_id:regional.id,email_status:status,reused_existing:reused}}}}
 const mocks={'server-only':{},'node:crypto':crypto,'./supabase':{getAdminSupabase:()=>db},'./partnerBookingPolicy':booking,'./partnerInformationPolicy':policy,
 './partnerBookingAvailability':{loadPartnerConfig:async()=>({config:{assignees:[{id:'agent',active:true,city:'sydney'}]}})},'./availabilityPriority':{compareBookingPriority:()=>0},'./staffAccounts':{listStaffAccounts:async()=>[regional,sender]},
 './clientCrmPolicy':{getMissingCrmSignatureFields:()=>[],applyCrmTemplateTokens:(text,tokens)=>text.replace('<<first_name>>',tokens.first_name)},
 './clientCrmTemplateDocuments':{getCrmTemplateDocumentsForVersion:async()=>Array(attachments).fill({fileName:'brochure.pdf',sizeBytes:818241}),loadCrmTemplateDocumentContents:async()=>{calls.push(['loadPDF']);return []}},
 './richEmailServer':{parseRichEmailContent:i=>({html:i.body,text:i.body}),sanitizeRichEmailHtml:v=>v},'./richEmailContent':{plainTextToEmailHtml:v=>v},
 './clientCrmEmail':{buildCrmSignature:a=>a.displayName+' '+a.email,previewClientCrmEmail:async(a,i,context)=>{calls.push(['preview',a,i,context]);return {previewFingerprint:'fingerprint'}},sendClientCrmEmail:async(a,i,context)=>{calls.push(['send',a,i,context]);if(sendFailure)throw Error('unknown');return {status:'sent'}}},
 './calendarInvite':{getCityTimeZone:()=> 'Australia/Sydney',getDateTimeInTimeZone:()=>new Date('2099-01-01T22:00:00Z')}}
 const exports={};const code=ts.transpileModule(readFileSync(new URL('../src/lib/partnerInformation.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
 vm.runInNewContext(code,{exports,console,require:n=>{if(!(n in mocks))throw Error(n);return mocks[n]}})
 return {api:exports,calls}
}
test('one-click send uses fixed saved template, CRM preview/send, PDF and selected follow-up',async()=>{
 const {api,calls}=service();const result=await api.submitPartnerInformation(actor,{...input,followUpDate:'2099-01-02',templateId:'attacker',senderStaffId:'attacker',subject:'attacker'})
 assert.equal(result.emailStatus,'sent'); const send=calls.find(c=>c[0]==='send')[2];assert.equal(send.templateId,'template');assert.equal(send.senderStaffId,policy.PARTNER_INFORMATION_SENDER_ID);assert.equal(send.subject,'Subject');assert.equal(send.previewFingerprint,'fingerprint');assert.equal(send.idempotencyKey,input.idempotencyKey);assert.equal(send.followUpAt,'2099-01-01T22:00:00.000Z');assert.ok(calls.find(c=>c[0]==='loadPDF'))
 assert.equal(calls.find(c=>c[0]==='reserve')[2].p_inputs.emailConsent,true)
})
test('preview is read only and escapes contact text without exposing internal notes',async()=>{
 const {api,calls}=service();const preview=await api.previewPartnerInformation(actor,{...input,firstName:'<img src=x>'})
 assert.match(preview.html,/&lt;img/);assert.doesNotMatch(preview.html,/internal/);assert.equal(calls.length,0);assert.equal(preview.attachments.length,1)
})
test('replay, lost claim and unknown provider outcome never send again',async()=>{
 for(const status of ['sent','sending','review_required']){const {api,calls}=service({status});await api.submitPartnerInformation(actor,input);assert.equal(calls.filter(c=>c[0]==='send').length,0)}
 const lost=service({claim:false});assert.equal((await lost.api.submitPartnerInformation(actor,input)).emailStatus,'sending');assert.equal(lost.calls.filter(c=>c[0]==='send').length,0)
 const failure=service({sendFailure:true});assert.equal((await failure.api.submitPartnerInformation(actor,input)).emailStatus,'review_required')
})
test('missing brochure or ambiguous template prevents record creation and send',async()=>{
 for(const options of [{attachments:0},{attachments:2},{templateCount:0},{templateCount:2}]){const {api,calls}=service(options);await assert.rejects(()=>api.submitPartnerInformation(actor,input));assert.equal(calls.filter(c=>c[0]==='reserve'||c[0]==='send').length,0)}
})
function routeWithMocks({signedIn=true,blocked=false,limited=false}={}){
 const calls=[];const exports={}
 const mocks={'next/server':{},'@/lib/partnerBookingAuth':{getPartnerActor:async()=>{calls.push('auth');if(!signedIn)throw new booking.PartnerError('Sign in',401);return actor}},'@/lib/partnerInformation':{previewPartnerInformation:async()=>{calls.push('preview');return {}},submitPartnerInformation:async()=>{calls.push('submit');return {}}},'@/lib/partnerBookingHttp':{partnerJson:data=>({status:200,data}),partnerFailure:e=>({status:e.status||503})},'@/lib/abuseProtection':{rejectCrossOriginMutation:()=>blocked?{status:403}:null,rejectLargePayload:async()=>null,rateLimitValue:async()=>limited?{status:429}:null}}
 const code=ts.transpileModule(readFileSync(new URL('../src/app/api/partner-booking/information/route.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
 vm.runInNewContext(code,{exports,require:n=>mocks[n]});return {post:exports.POST,calls}
}
test('information endpoint authenticates and limits both preview and send',async()=>{
 for(const [options,status] of [[{signedIn:false},401],[{blocked:true},403],[{limited:true},429]]){const r=routeWithMocks(options);assert.equal((await r.post({json:async()=>input})).status,status);assert.ok(!r.calls.includes('submit')&&!r.calls.includes('preview'))}
 const r=routeWithMocks();await r.post({json:async()=>({...input,action:'preview'})});assert.deepEqual(r.calls,['auth','preview'])
})

test('approved form renders accessible optional fields and a single explicit send action',async()=>{
 const React=await import('react');const {renderToStaticMarkup}=await import('react-dom/server');const jsx=await import('react/jsx-runtime')
 const exports={};const code=ts.transpileModule(readFileSync(new URL('../src/components/partner/PartnerInformationForm.tsx',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX}}).outputText
 vm.runInNewContext(code,{exports,require:n=>n==='react'?React:n==='react/jsx-runtime'?jsx:n==='@/components/shared/LocalityAutocomplete'?{default:()=>React.createElement('div',null,'Locality picker')}:{defaultPartnerCity:()=> 'sydney'}})
 const html=renderToStaticMarkup(React.createElement(exports.default,{cities:['sydney'],onBusyChange:()=>{}}))
 assert.match(html,/Send information \/ brochure/);assert.match(html,/Phone \(optional\)/);assert.match(html,/Follow-up date \(optional\)/);assert.match(html,/Preview email/);assert.match(html,/Save enquiry &amp; send email/);assert.match(html,/type="checkbox"/)
})

test('reused client keeps reminder and uses requested preview tokens without changing saved profile',async()=>{
 const {api,calls}=service({reused:true});await api.submitPartnerInformation(actor,{...input,followUpDate:'2099-01-02'})
 const send=calls.find(c=>c[0]==='send');assert.equal(send[2].followUpAt,null)
 assert.equal(send[3].expectedRecipient,'alex@example.test');assert.equal(send[3].tokens.first_name,'Alex');assert.equal(send[3].tokens.business_name,'Example')
 assert.deepEqual(send[3],calls.find(c=>c[0]==='preview')[3]);assert.match(send[3].sourceExplanation,/requested information/)
 assert.ok(calls.filter(c=>c[0]==='update').every(c=>c[1]==='partner_information_requests'))
})

test('permanent owner sender remains Lyle when regional ownership changes; no regional fallback',async()=>{
 for(const regionalId of ['regional-one','regional-two']) {
  const {api,calls}=service({regionalId})
  const preview=await api.previewPartnerInformation(actor,input)
  assert.match(preview.from,/Lyle Sinclair - Secure Cleaning/);assert.equal(preview.replyTo,policy.PARTNER_INFORMATION_SENDER_EMAIL);assert.equal(preview.cc,policy.PARTNER_INFORMATION_SENDER_EMAIL)
  assert.match(preview.html,/Lyle Sinclair lyle@securecleaning.com.au/)
  await api.submitPartnerInformation(actor,input)
  const reserve=calls.find(c=>c[0]==='reserve');assert.equal(reserve[1],'reserve_partner_information_v2');assert.equal(reserve[2].p_sender_id,policy.PARTNER_INFORMATION_SENDER_ID);assert.equal(reserve[2].p_assigned_staff_id,regionalId)
  assert.equal(calls.find(c=>c[0]==='send')[1].role,'owner');assert.equal(calls.find(c=>c[0]==='send')[2].senderStaffId,policy.PARTNER_INFORMATION_SENDER_ID)
 }
 for(const options of [{ownerActive:false},{ownerEmail:'other@securecleaning.com.au'}]) {
  const {api,calls}=service(options);await assert.rejects(()=>api.previewPartnerInformation(actor,input),/Lyle/);await assert.rejects(()=>api.submitPartnerInformation(actor,input),/Lyle/)
  assert.equal(calls.length,0)
 }
})
