import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import * as crypto from 'node:crypto'
import * as policy from '../src/lib/paymentPlanPolicy.ts'
import * as emailTemplate from '../src/lib/paymentPlanStatementEmail.ts'

const id = n => `00000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const actor = { id: id(1), role: 'owner', productState: null, displayName: 'Test Staff', email: 'staff@example.test' }
const record = (extra = {}) => ({ id:id(10), version:1, status:'active', saleId:id(20), saleCode:'PS-TEST-20', saleStatus:'active_payment_plan',
  cleanerId:id(30), cleanerName:'Example Cleaner', contactName:'Casey', email:'cleaner@example.test', productCode:'C-20', suburb:'Sydney', state:'NSW', siteName:'PRIVATE client name',
  invoiceId:id(40), invoiceNumber:'INV-20', invoiceStatus:'part_paid', invoiceTotalCents:35000, openingPaidCents:5000, confirmedPaidCents:17000, pendingCents:5000,
  instalments:[{sequenceNumber:1,dueOn:'2026-12-01',amountCents:10000},{sequenceNumber:2,dueOn:'2026-12-09',amountCents:10000},{sequenceNumber:3,dueOn:'2026-12-16',amountCents:10000}], ...extra })
test('plan instalments use cleared payments after the opening balance, oldest first, preserving partial cents', () => {
  const result=policy.summarisePaymentPlan(record({confirmedPaidCents:17001}),'2026-12-09')
  assert.deepEqual(result.instalments.map(row=>[row.paidCents,row.remainingCents,row.status]),[[10000,0,'paid'],[2001,7999,'due_today'],[0,10000,'upcoming']])
  assert.equal(result.outstandingCents,17999);assert.equal(result.overdueCents,0);assert.equal(result.dueTodayCents,7999);assert.equal(result.dueSoonCents,10000)
  const late=policy.summarisePaymentPlan(record({confirmedPaidCents:10000}),'2026-12-10')
  assert.equal(late.overdueCents,15000);assert.equal(late.dueTodayCents,0)
})
test('date boundaries use Melbourne business dates, and seven-day totals exclude today and day eight', () => {
  assert.equal(policy.paymentPlanToday(new Date('2026-12-08T13:30:00Z')),'2026-12-09')
  assert.equal(policy.paymentPlanToday(new Date('2026-07-08T13:30:00Z')),'2026-07-08')
  const row=record();row.instalments[2].dueOn='2026-12-17'
  assert.equal(policy.summarisePaymentPlan(row,'2026-12-09').dueSoonCents,0)
})
test('multiple sites group by cleaner identity, never shared email, without cancelled/proposed duplicate debt', () => {
  const rows=[record(),record({id:id(11),saleId:id(21)}),record({id:id(12),saleId:id(22),cleanerId:id(31)}),record({id:id(13),status:'cancelled'}),record({id:id(14),status:'awaiting_acceptance'})]
  const groups=policy.groupPaymentPlans(rows,'2026-12-09')
  assert.equal(groups.length,2);const first=groups.find(row=>row.id===id(30))
  assert.equal(first.outstandingCents,36000);assert.equal(first.plans.length,3)
  assert.equal(first.plans.find(row=>row.status==='awaiting_acceptance').outstandingCents,0)
})
test('settled plans have zero debt; inconsistent amounts and multiple active plans are flagged, not billed', () => {
  assert.equal(policy.summarisePaymentPlan(record({confirmedPaidCents:35000,status:'completed'}),'2026-12-09').outstandingCents,0)
  for(const extra of [{confirmedPaidCents:4000},{confirmedPaidCents:36000},{invoiceTotalCents:36000},{status:'completed'},{invoiceStatus:'void'},{openingPaidCents:NaN},{instalments:[]}]){
    const row=policy.summarisePaymentPlan(record(extra),'2026-12-09');assert.ok(row.issue);assert.equal(row.outstandingCents,0)
  }
  const group=policy.groupPaymentPlans([record(),record({id:id(11)})],'2026-12-09')[0]
  assert.equal(group.outstandingCents,0);assert.ok(group.plans.every(row=>/Multiple/.test(row.issue)))
})
test('statement combines sites and exact instalment amounts but omits internal client identity and proposed schedules', () => {
  const group=policy.groupPaymentPlans([record({cleanerName:'Cleaner <script>',contactName:'Casey <script>'}),record({id:id(11),saleId:id(21),productCode:'C-21'}),record({id:id(12),status:'awaiting_acceptance',productCode:'PROPOSED'})],'2026-12-09')[0]
  const mail=emailTemplate.paymentPlanStatementEmail(group,'2026-12-09','Kind regards,\nStaff <name>')
  assert.match(mail.html,/C-20/);assert.match(mail.html,/C-21/);assert.match(mail.html,/\$360\.00/)
  assert.match(mail.html,/Casey &lt;script&gt;/);assert.doesNotMatch(mail.html,/<script>|PRIVATE|PROPOSED/)
  assert.match(mail.text,/9 Dec 2026 \| Scheduled \$100\.00 \| Paid \$20\.00 \| Remaining \$80\.00/)
})

function fixture(options={}) {
  const records=options.records??[record()];const deliveries=[];const sends=[];const reads=[]
  class ProductError extends Error { constructor(message,status=400){super(message);this.status=status} }
  class Rejected extends Error {}
  const db={rpc:async(name,args)=>{assert.equal(name,'cleaner_payment_plan_report');reads.push(args);return{data:records,error:null}},from(table){
    assert.equal(table,'cleaner_payment_plan_statements');let filters={},operation='read',value
    const q={select(){return q},eq(k,v){filters[k]=v;return q},order(){return q},limit:async()=>({data:deliveries.filter(d=>Object.entries(filters).every(([k,v])=>d[k]===v)),error:null}),maybeSingle:async()=>({data:deliveries.find(d=>Object.entries(filters).every(([k,v])=>d[k]===v))??null,error:null}),
      insert:async row=>{if(options.claimConflict||deliveries.some(d=>d.id===row.id||d.report_hash===row.report_hash||['sending','review_required'].includes(d.status)))return{error:{code:'23505'}};deliveries.push({...row});return{error:null}},
      update(row){operation='update';value=row;return q},then(resolve){if(operation==='update'&&!options.saveError)Object.assign(deliveries.find(d=>d.id===filters.id),value);resolve({error:options.saveError?{message:'fixture'}:null})}}
    return q
  }}
  const exports={};const code=ts.transpileModule(readFileSync(new URL('../src/lib/paymentPlans.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
  vm.runInNewContext(code,{exports,console,require(name){const mocks={
    'server-only':{},'node:crypto':crypto,'@/lib/supabase':{getAdminSupabase:()=>db},'@/lib/contractProducts':{ContractProductError:ProductError},
    '@/lib/contractSalePolicy':{canManageContractSale:(role,_,state,target)=>role!=='agent'||state===target,normalizeInvoiceEmail:value=>/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)?value.toLowerCase():''},
    '@/lib/paymentPlanPolicy':{...policy,paymentPlanToday:()=>options.day??'2026-12-09'},'@/lib/paymentPlanStatementEmail':emailTemplate,
    '@/lib/cleanerEmailSenders':{resolveCleanerEmailSender:async()=>({from:'Staff <staff@example.test>',replyTo:'staff@example.test',cc:'staff@example.test',signature:'Kind regards,\nStaff'})},
    '@/lib/email':{EmailProviderRejectedError:Rejected,sendEmailOrThrow:async(payload,settings)=>{sends.push({payload,settings});if(options.rejected)throw new Rejected();if(options.uncertain)throw new Error('timeout');return{id:'fixture-provider'}}},
  };if(!(name in mocks))throw Error(`Unexpected dependency ${name}`);return mocks[name]}})
  const preview=()=>exports.paymentPlanStatement(actor,{action:'preview',cleanerId:id(30)})
  const send=async(p,extra={})=>exports.paymentPlanStatement(actor,{action:'send',cleanerId:id(30),fingerprint:p.fingerprint,requestId:id(50),reviewed:true,...extra})
  return {module:exports,deliveries,sends,records,preview,send,reads}
}
test('preview is read-only; explicit send records one snapshot, routes replies correctly and deduplicates later clicks',async()=>{
  const f=fixture();const preview=await f.preview();assert.equal(f.deliveries.length,0);assert.equal(f.sends.length,0)
  await f.send(preview);assert.equal(f.sends.length,1);assert.equal(f.deliveries[0].status,'sent');assert.equal(f.sends[0].payload.to,'cleaner@example.test');assert.equal(f.sends[0].payload.replyTo,'staff@example.test')
  assert.equal(f.sends[0].settings.idempotencyKey,`payment-plan-statement/${id(50)}`)
  const replay=await f.send(preview,{requestId:id(51)});assert.equal(replay.alreadySent,true);assert.equal(f.sends.length,1)
  const agentReplay=await f.module.paymentPlanStatement({...actor,role:'agent',productState:'NSW'},{action:'send',cleanerId:id(30),fingerprint:preview.fingerprint,requestId:id(52),reviewed:true})
  assert.equal(agentReplay.alreadySent,true);assert.equal(f.sends.length,1)
})
test('fresh payment or recipient changes invalidate preview, and missing review or concurrent claims never send',async()=>{
  for(const change of [r=>r.confirmedPaidCents++,r=>r.email='new@example.test',r=>r.instalments[2].dueOn='2026-12-18']){
    const f=fixture();const preview=await f.preview();change(f.records[0]);await assert.rejects(f.send(preview),/changed/);assert.equal(f.sends.length,0)
  }
  const f=fixture();await assert.rejects(f.send(await f.preview(),{reviewed:false}),/Preview|preview/);assert.equal(f.sends.length,0)
  const raced=fixture({claimConflict:true});await assert.rejects(raced.send(await raced.preview()),/already been submitted/);assert.equal(raced.sends.length,0)
})
test('uncertain/rejected deliveries remain visible and are never automatically resent',async()=>{
  for(const options of [{uncertain:true},{rejected:true},{saveError:true}]){
    const f=fixture(options);const preview=await f.preview();await assert.rejects(f.send(preview));assert.equal(f.sends.length,1)
    await assert.rejects(f.send(preview,{requestId:id(51)}));assert.equal(f.sends.length,1)
    assert.equal(f.deliveries[0].status,options.saveError?'sending':options.rejected?'failed':'review_required')
  }
})
test('roles and agent regions are enforced again server-side and another cleaner cannot be selected',async()=>{
  const f=fixture();await assert.rejects(f.module.getPaymentPlans({...actor,role:'viewer'}),e=>e.status===403)
  await assert.rejects(f.module.getPaymentPlans({...actor,role:'agent',productState:'VIC'}),e=>e.status===403)
  await assert.rejects(f.module.paymentPlanStatement(actor,{action:'preview',cleanerId:id(999)}),e=>e.status===404)
  assert.equal(f.sends.length,0)
})

function routeFixture({signedIn=true,originBlocked=false,oversized=false,limited=false,serviceError=false}={}) {
  const calls=[];const exports={}
  class ProductError extends Error { constructor(message,status=400){super(message);this.status=status} }
  const code=ts.transpileModule(readFileSync(new URL('../src/app/api/admin/payment-plans/route.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
  const mocks={
    'next/server':{NextResponse:{json:(data,options={})=>({data,status:options.status??200,headers:options.headers})}},
    '@/lib/contractProductAuth':{getContractProductActor:async()=>signedIn?actor:null},
    '@/lib/contractProducts':{ContractProductError:ProductError},
    '@/lib/paymentPlans':{getPaymentPlans:async()=>{calls.push('read');if(serviceError)throw Error('PRIVATE database details');return {}},paymentPlanStatement:async()=>{calls.push('action');return {}}},
    '@/lib/abuseProtection':{rejectCrossOriginMutation:()=>originBlocked?{status:403}:null,rejectLargePayload:async()=>oversized?{status:413}:null,rateLimit:async()=>limited?{status:429}:null},
  }
  vm.runInNewContext(code,{exports,require:name=>{assert.ok(name in mocks,name);return mocks[name]}})
  return {api:exports,calls}
}
test('payment plan routes reject unauthenticated, cross-origin, oversized, limited and malformed requests before dispatch',async()=>{
  const request={json:async()=>({action:'send',cleanerId:id(30)})}
  for(const [options,status] of [[{signedIn:false},403],[{originBlocked:true},403],[{oversized:true},413],[{limited:true},429]]){
    const f=routeFixture(options);assert.equal((await f.api.POST(request)).status,status);assert.equal(f.calls.length,0)
  }
  for(const body of [null,[],123]){const f=routeFixture();assert.equal((await f.api.POST({json:async()=>body})).status,400);assert.equal(f.calls.length,0)}
  const broken=routeFixture();assert.equal((await broken.api.POST({json:async()=>{throw new SyntaxError()}})).status,400)
  const denied=routeFixture({signedIn:false});assert.equal((await denied.api.GET({})).status,403);assert.equal(denied.calls.length,0)
  const okay=routeFixture();assert.equal((await okay.api.GET({})).headers['Cache-Control'],'private, no-store')
  const error=await routeFixture({serviceError:true}).api.GET({});assert.equal(error.status,500);assert.doesNotMatch(JSON.stringify(error),/PRIVATE/)
})
