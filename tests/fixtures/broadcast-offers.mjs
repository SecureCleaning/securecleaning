import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import * as crypto from 'node:crypto'
import * as rich from '../../src/lib/richEmailServer.ts'
import * as fields from '../../src/lib/contractProductBroadcastTemplateTokens.ts'
import * as offers from '../../src/lib/contractProductBroadcastOffers.ts'
const code=ts.transpileModule(readFileSync(new URL('../../src/lib/contractProductBroadcasts.ts',import.meta.url),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText
export const actor={id:'11111111-1111-4111-8111-111111111111',role:'owner',active:true,displayName:'Example Owner',email:'owner@example.test',jobTitle:'Owner',phone:'0400000000',productState:null}
export const key='22222222-2222-4222-8222-222222222222'
export const offer={productId:'product-1',originalPriceIncGstCents:200200,offerPriceIncGstCents:175050}
export const draft={state:'NSW',recipientMode:'state',productIds:[],subject:'Available contracts',intro:'Hello <<first_name>>, available jobs.',productOffers:[offer]}
export function fixture(options={}) {
 const products=[1,2].map(n=>({id:`product-${n}`,productCode:`C00102${n}`,status:'available',heading:n===1?'Medical cleaning contract':'Office cleaning contract',suburb:n===1?'Pennant Hills':'Marrickville',state:'NSW',frequency:'fortnightly',timePreference:'business_hours',annualVisits:26,annualContractValueExGstCents:364000,purchasePriceExGstCents:182000,startDate:'',premisesType:'office',assignedStaffId:actor.id}))
 const cleaners=[1,2].map(n=>({id:`cleaner-${n}`,email:`cleaner${n}@example.test`,first_name:n===1?'Alex':'Jamie',contact_name:n===1?'Alex Example':'Jamie Example',business_name:'Fictional Cleaning',state:'NSW',broadcast_unsubscribe_token:`token-${n}`}))
 const tables={cleaner_broadcast_campaigns:[],cleaner_broadcast_campaign_products:[],cleaner_broadcast_recipients:[],cleaners,crm_email_suppressions:[],cleaner_broadcast_suppressions:[]}
 const sends=[],enqueues=[],writes=[],rpcs=[]
 const db={from(table){
  assert.ok(tables[table],`unexpected table ${table}`)
  const filters=[];let update=null,single=false,start=0,end=Infinity,limit=Infinity
  const q={select(){return q},eq(k,v){filters.push(row=>row[k]===v);return q},in(k,values){filters.push(row=>values.includes(row[k]));return q},not(k,op,v){assert.equal(op,'is');filters.push(row=>row[k]!=v);return q},order(){return q},range(a,b){start=a;end=b;return q},limit(n){limit=n;return q},maybeSingle(){single=true;return q},update(value){update=value;return q},then(resolve){
   const rows=tables[table].filter(row=>filters.every(fn=>fn(row))).slice(start,end+1).slice(0,limit)
   if(update){writes.push({table,value:structuredClone(update)});rows.forEach(row=>Object.assign(row,structuredClone(update)))}
   return Promise.resolve({data:single?structuredClone(rows[0]??null):structuredClone(rows),error:null}).then(resolve)
  }};return q
 },async rpc(name,args){
  rpcs.push({name,args:structuredClone(args)})
  if(name==='create_cleaner_broadcast_campaign_v3'){
   const campaign={id:'campaign',idempotency_key:args.p_idempotency_key,created_by_staff_id:actor.id,state:args.p_state,subject_snapshot:args.p_subject,intro_snapshot:args.p_intro,sender_staff_id:args.p_sender_staff_id,recipient_mode:args.p_recipient_mode,target_cleaner_id:args.p_target_cleaner_id,status:'sending',sent_count:0,failed_count:0,skipped_count:0}
   tables.cleaner_broadcast_campaigns.push(campaign)
   const snapshots=structuredClone(args.p_product_snapshots)
   if(options.raceOffer)snapshots[0].offerPriceIncGstCents=160000
   tables.cleaner_broadcast_campaign_products.push(...snapshots.map(p=>({campaign_id:'campaign',product_id:p.id,product_snapshot:p})))
   tables.cleaner_broadcast_recipients.push(...cleaners.map((c,n)=>({id:`recipient-${n}`,campaign_id:'campaign',cleaner_id:c.id,to_email:c.email,status:'queued'})))
   return{data:'campaign',error:null}
  }
  if(name==='claim_cleaner_broadcast_campaign'){tables.cleaner_broadcast_campaigns[0].runner_token=args.p_runner_token;return{data:true}}
  if(name==='claim_cleaner_broadcast_recipient'){const row=tables.cleaner_broadcast_recipients.find(r=>r.id===args.p_recipient_id);assert.equal(row.status,'queued');row.status='sending';return{data:true}}
  throw Error(`unexpected rpc ${name}`)
 }}
 class ProductError extends Error {constructor(message,status=400){super(message);this.status=status}}
 const mocks={
  'server-only':{},'@/lib/supabase':{getAdminSupabase:()=>db},
  '@/lib/contractProducts':{ContractProductError:ProductError,getActiveJobsAccessLinkId:async()=> 'fixture-link',getContractProducts:async current=>products.filter(p=>current.role!=='agent'||p.assignedStaffId===current.id)},
  '@/lib/contractProductPolicy':{normalizeContractProductState:value=>['NSW','VIC'].includes(value)?value:null},
  '@/lib/cleanerJobsAccess':{createCleanerJobsAccessToken:()=> 'fixture-token'},
  '@/lib/clientCrmPolicy':{hasCompleteCrmSignature:()=>true},
  '@/lib/premisesCatalogServer':{getPremisesCatalog:async()=>[]},'@/lib/premisesCatalog':{premisesLabel:()=> 'Office'},
  '@/lib/richEmailServer':rich,'@/lib/contractProductBroadcastTemplateTokens':fields,'@/lib/contractProductBroadcastOffers':offers,
  '@/lib/siteUrl':{getSiteUrl:()=> 'https://example.test'},'@/lib/staffAccounts':{getStaffAccountProfileById:async()=>actor},
  '@/lib/backgroundEmailQueue':{requireBackgroundEmailWorker(){},enqueueBackgroundEmail:async(...args)=>enqueues.push(args),backgroundEmailStatus:async()=>({backgroundStatus:'queued',paused:false})},
  '@/lib/emailDeliveryQueue':{readEmailPages:async fn=>(await fn(0,249)).data,waitForEmailDeliverySlot:async()=>true,emailProviderPause:()=>null,EMAIL_DELIVERY_STEP_SIZE:10,EMAIL_DELIVERY_STEP_MS:12000},
  '@/lib/email':{EmailProviderRejectedError:class extends Error{},sendEmailOrThrow:async(payload,settings)=>{sends.push(structuredClone({payload,settings}));return{id:`provider-${sends.length}`}}},
 }
 const api={};vm.runInNewContext(code,{exports:api,require:name=>{assert.ok(name in mocks,`missing mock ${name}`);return mocks[name]},process:{env:{}},crypto,console,Date,URL,Error})
 return {...api,products,tables,sends,enqueues,writes,rpcs,async queue(input=draft){const preview=await api.previewContractProductBroadcast(actor,input);const request={...input,idempotencyKey:key,previewFingerprint:preview.previewFingerprint};await api.sendContractProductBroadcast(actor,request);return{preview,request}}}
}
