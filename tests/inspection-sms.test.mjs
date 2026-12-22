import test from 'node:test'
import { inductionFixture, bothRequest, cleanerRequest, owner, staff } from './fixtures/induction.mjs'
import assert from 'node:assert/strict'
import vm from 'node:vm'
import ts from 'typescript'
import {readFileSync} from 'node:fs'
import {smsSegments} from '../src/lib/smsPolicy.ts'
function compile(source,deps={},globals={}){
 const exports={};vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{exports,Buffer,Date,Intl,console:{error(){},warn(){}},process:{env:{}},require(name){if(name==='server-only')return{};if(!(name in deps))throw Error('Unexpected '+name);return deps[name]},...globals});return exports
}
const file=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8')
function receiptFixture({error=null,data=true,alertError=false}={}){
 const calls=[],alerts=[]
 const module=compile(file('src/lib/inspectionSms.ts'),{'./supabase':{getAdminSupabase:()=>({rpc:async(...args)=>{calls.push(args);return{data,error}}})},'./smsAlerts':{smsAlert:async(...args)=>{alerts.push(args);if(alertError)throw Error('alert unavailable')}}})
 return{module,calls,alerts}
}
const input={entityType:'booking',entityRef:'BK-1',kind:'confirmation',phone:'0412345678',email:'client@example.test',snapshot:{date:'2099-01-01'},providerMessageId:'accepted-id'}
test('inspection receipt requires provider acceptance and never turns SMS failure into an email retry',async()=>{
 for(const providerMessageId of [undefined,null,'',' ']){const f=receiptFixture();await f.module.recordInspectionEmailSms({...input,providerMessageId});assert.equal(f.calls.length,0);assert.equal(f.alerts.length,1)}
 for(const opts of [{error:Error('PRIVATE')},{data:false},{error:Error('PRIVATE'),alertError:true}]){const f=receiptFixture(opts);await assert.doesNotReject(f.module.recordInspectionEmailSms(input));assert.equal(f.alerts[0][0],'inspection_sms_queue_failed');assert.doesNotMatch(JSON.stringify(f.alerts),/PRIVATE|client@example|041234/)}
 const f=receiptFixture();await f.module.recordInspectionEmailSms(input);assert.equal(f.calls[0][0],'sms_record_inspection_email');assert.equal(f.calls[0][1].p_provider_message_id,'accepted-id');assert.equal(f.alerts.length,0)
})
test('booking snapshots preserve appointment identity and never contain internal notes',()=>{
 const f=receiptFixture();const snapshot=f.module.bookingSmsSnapshot({preferredStartDate:'2099-01-01',preferredInspectionStartTime:'10:00',preferredInspectionEndTime:'10:10',preferredInspectionAssigneeId:'assigned',inspectionBookingSource:'partner',notes:'PRIVATE',requestedInspectionTimes:[{date:'2099-01-01',startTime:'10:00'}]})
 assert.equal(snapshot.assignee,'assigned');assert.equal(snapshot.date,'2099-01-01');assert.equal(snapshot.proposals.length,1);assert.doesNotMatch(JSON.stringify(snapshot),/PRIVATE|notes/)
})
function emailFixture(failRecipient){
 const sends=[],receipts=[];const snapshot=receiptFixture().module.bookingSmsSnapshot
 const module=compile(file('src/lib/email.ts'),{'@/content/quote-service-terms-pdf.json':{},'./quoteTerms':{},'./machineClean':{},'@/lib/htmlEscape':{escapeHtml:v=>String(v??'')},'@/lib/richEmailServer':{},'./quoteEngine':{},'./calendarInvite':{buildBookingInviteIcs:()=> 'ICS'},'./siteUrl':{getSiteUrl:()=> 'https://fixture.invalid'},'./publicRoomScope':{},'./availability':{getAvailabilityConfig:async()=>({}),getAvailabilityAssignee:()=>({email:'agent@example.test'})},'./quoteBookingAccess':{},'./quoteEmailRecipients':{},'./emailFailureAlerts':{reportEmailFailure:async()=>{}},'./emailRecipientPolicy':{checkEmailRecipientPolicy:async()=> 'allowed'},'./inspectionSms':{bookingSmsSnapshot:snapshot,recordInspectionEmailSms:async x=>receipts.push(x)},resend:{Resend:class{emails={send:async payload=>{sends.push(payload);return sends.length===failRecipient?{error:{message:'Rejected'}}:{data:{id:'accepted-'+sends.length}}}}}}},{process:{env:{RESEND_API_KEY:'fixture'}}})
 return{module,sends,receipts}
}
const booking={businessName:'Example',contactName:'Casey',email:'client@example.test',phone:'0412345678',city:'sydney',address:'1 Example Street',suburb:'Sydney',postcode:'2000',frequency:'weekly',timePreference:'after_hours',preferredStartDate:'2099-01-01',preferredInspectionAssigneeId:'agent',inspectionBookingSource:'partner'}
test('initial visit SMS records only accepted confirmation emails, even if the staff email then fails',async()=>{
 for(const source of ['partner','crm_manual',undefined]){const f=emailFixture();await f.module.sendBookingConfirmationEmail('BK-1',{...booking,inspectionBookingSource:source});assert.equal(f.sends.length,2);assert.equal(f.receipts.length,source?1:0);if(source){assert.equal(f.receipts[0].providerMessageId,'accepted-1');assert.equal(f.receipts[0].kind,'confirmation')}}
 const rejected=emailFixture(1);await assert.rejects(rejected.module.sendBookingConfirmationEmail('BK-1',booking));assert.equal(rejected.receipts.length,0)
 const staffRejected=emailFixture(2);await assert.rejects(staffRejected.module.sendBookingConfirmationEmail('BK-1',booking));assert.equal(staffRejected.receipts.length,1)
})
test('partner SMS follows accepted confirmation only; pending, declined and previews never queue',async()=>{
 for(const state of ['pending','confirmed','declined']){
  for(const rejectClient of [false,true]){
   const receipts=[],sends=[];const mod=compile(file('src/lib/partnerAppointmentMessages.ts'),{'./htmlEscape':{escapeHtml:v=>String(v??'')},'./ics':{escapeIcsText:v=>v,serializeIcs:()=> 'ICS'},'./calendarInvite':{getDateTimeInTimeZone:()=>new Date('2099-01-01T00:00Z'),getCityTimeZone:()=> 'Australia/Sydney',buildBookingInviteIcs:()=> 'ICS'},'./siteUrl':{getSiteUrl:()=> 'https://fixture.invalid'},'./emailFailureAlerts':{reportEmailFailure:async()=>{}},'./email':{sendEmailOrThrow:async p=>{sends.push(p);if(rejectClient&&sends.length===2)throw Error('Rejected');return{id:'accepted-'+sends.length}}},'./inspectionSms':{bookingSmsSnapshot:()=>({}),recordInspectionEmailSms:async x=>receipts.push(x)}})
   const notice={bookingRef:'BK-1',requestId:'request',inputs:booking,agentEmail:'agent@example.test',state,selected:state==='confirmed'?0:null,proposals:[{date:'2099-01-01',startTime:'10:00'}]}
   mod.partnerAppointmentPayloads(notice);assert.equal(sends.length+receipts.length,0)
   await mod.sendPartnerAppointmentNotice(notice).catch(()=>{})
   assert.equal(sends.length,2)
   assert.equal(receipts.length,!rejectClient&&state==='confirmed'?1:0)
   if(receipts.length)assert.equal(receipts[0].providerMessageId,'accepted-2')
  }
 }
})
function calendarText(email) {
  return Buffer.from(email.attachments[0].content, 'base64').toString('utf8').replaceAll('\r\n ', '')
}

test('purchasing-cleaner inspection sends SMS only for the accepted CLIENT invitation, never cleaner or staff', async () => {
  for (const rejected of [undefined, 'client@example.test', 'cleaner@example.test']) {
    const f = inductionFixture(rejected)
    const legacy = { ...bothRequest, recipientMode: undefined }
    assert.equal((await f.preview(legacy)).fingerprint, (await f.preview(bothRequest)).fingerprint)
    if (rejected) await assert.rejects(f.run(legacy), /rejected/)
    else await f.run(legacy)
    assert.deepEqual(f.sends.map(x => x.to), ['client@example.test', 'cleaner@example.test', 'agent@example.test'])
    assert.equal(f.receipts.length, rejected === 'client@example.test' ? 0 : 1)
    if (f.receipts.length) {
      assert.equal(f.receipts[0].phone, '0412345678')
      assert.equal(f.receipts[0].entityType, 'sale_inspection')
      assert.equal(f.receipts[0].providerMessageId, 'accepted-1')
    }
    for (const email of f.sends.slice(0, 2)) assert.doesNotMatch(calendarText(email), /Private notes/)
  }
})

test('cleaner-only induction previews and sends only the cleaner invitation plus a private staff calendar copy', async () => {
  const f = inductionFixture()
  const preview = await f.preview(cleanerRequest)
  assert.equal(preview.client, null)
  assert.equal(preview.recipientMode, 'cleaner_only')
  assert.equal(preview.cleaner.to, 'cleaner@example.test')
  assert.equal(f.sends.length + f.writes.length + f.events.length + f.receipts.length, 0)
  const result = await f.schedule({ ...cleanerRequest, previewFingerprint: preview.fingerprint })
  assert.equal(result.recipientMode, 'cleaner_only')
  assert.deepEqual(f.sends.map(x => x.to), ['cleaner@example.test', 'agent@example.test'])
  assert.equal(f.sends[0].html, preview.cleaner.html)
  assert.equal(f.receipts.length, 0)
  assert.deepEqual(f.history.map(x => x.message_type), ['cleaner_confirmation'])
  assert.equal(f.history[0].request_id, cleanerRequest.cleanerRequestId)
  assert.equal(f.data.contract_sale_inspections.client_subject_snapshot, null)
  assert.equal(f.data.contract_sale_inspections.invite_status, 'sent')
  assert.equal(f.data.contract_product_sales.status, 'inspection_scheduled')
  assert.equal(f.audit[0][3].recipientMode, 'cleaner_only')
  assert.equal(f.events.length, 1)
  assert.equal(f.events[0].calendarId, 'staff-calendar')
  assert.equal(f.events[0].attendees, undefined)
  assert.match(f.events[0].description, /Private notes/)
  assert.match(calendarText(f.sends[1]), /Private notes/)
  assert.match(calendarText(f.sends[0]), /BEGIN:VEVENT[\s\S]*Hi Casey/)
  assert.doesNotMatch(calendarText(f.sends[0]), /Private notes|ATTENDEE|client@example.test/)
  for (const email of f.sends) assert.ok(!email.cc && !email.bcc)
})

test('unselected client fields are ignored, including an absent client email and a stray client draft', async () => {
  const f = inductionFixture()
  f.data.clients.email = ''
  await assert.rejects(f.preview(bothRequest), /Client email/)
  await f.run({ ...bothRequest, recipientMode: 'cleaner_only', clientBodyText: '', clientRequestId: 'invalid' })
  assert.equal(f.receipts.length, 0)
  assert.deepEqual(f.history.map(x => x.recipient_email_snapshot), ['cleaner@example.test'])
})

test('switching audience or changing addresses, appointment or wording requires a matching fresh preview', async () => {
  const f = inductionFixture()
  const both = await f.preview(bothRequest)
  const only = await f.preview(cleanerRequest)
  assert.notEqual(both.fingerprint, only.fingerprint)
  await assert.rejects(f.schedule({ ...bothRequest, previewFingerprint: only.fingerprint }), /Preview/)
  await assert.rejects(f.schedule({ ...cleanerRequest, previewFingerprint: both.fingerprint }), /Preview/)
  for (const change of [{ time: '11:00' }, { cleanerSubject: 'Different' }, { cleanerRequestId: '' }]) {
    await assert.rejects(f.schedule({ ...cleanerRequest, ...change, previewFingerprint: only.fingerprint }), /preview/i)
  }
  for (const recipientMode of [null, 'client', '', false, ['cleaner_only']]) {
    await assert.rejects(f.schedule({ ...bothRequest, recipientMode, previewFingerprint: both.fingerprint }), /Select who/)
  }
  for (const email of [' Cleaner@EXAMPLE.test ', 'agent@example.test']) {
    f.data.clients.email = email
    await assert.rejects(f.schedule({ ...cleanerRequest, previewFingerprint: only.fingerprint }), /shares/)
  }
  f.data.clients.email = 'client@example.test'
  f.data.cleaners.email = staff.email
  await assert.rejects(f.preview(cleanerRequest), /private staff copy/)
  f.data.cleaners.email = 'another@example.test'
  await assert.rejects(f.schedule({ ...cleanerRequest, previewFingerprint: only.fingerprint }), /Preview/)
  assert.equal(f.sends.length + f.writes.length + f.events.length + f.receipts.length, 0)
})

test('cleaner-only still enforces regional access, cancellation, deposit, signed agreement and inspection status', async () => {
  const f = inductionFixture()
  const request = { ...cleanerRequest, previewFingerprint: (await f.preview(cleanerRequest)).fingerprint }
  for (const actor of [{ ...staff, productState: 'VIC' }, { ...staff, role: 'viewer' }]) {
    await assert.rejects(f.preview(request, actor), /not found/)
    await assert.rejects(f.schedule(request, actor), /not found/)
  }
  f.data.contract_sale_inspections = { status: 'completed' }
  await assert.rejects(f.schedule(request), /completed/)
  f.data.contract_sale_agreements = null
  await assert.rejects(f.schedule(request), /signed agreement/)
  f.data.contract_sale_payment_allocations = []
  await assert.rejects(f.schedule(request), /deposit/)
  f.data.contract_product_sales.status = 'cancelled'
  await assert.rejects(f.schedule(request), /cancelled/)
  assert.equal(f.sends.length + f.writes.length + f.events.length + f.receipts.length, 0)
})

const earlyInduction = { ...cleanerRequest, adminOverride: true }

test('owner can approve one early cleaner-only induction without clearing any outstanding requirements', async () => {
  for (const [depositConfirmed, agreementSigned] of [[false, false], [true, false], [false, true]]) {
    const f = inductionFixture()
    if (!depositConfirmed) f.data.contract_sale_payment_allocations = []
    if (!agreementSigned) f.data.contract_sale_agreements.status = 'sent'
    f.data.contract_product_sales.status = depositConfirmed ? 'inspection_ready' : 'deposit_due'
    const before = structuredClone(f.data)
    await assert.rejects(f.run(cleanerRequest, owner), /deposit|signed agreement/)
    const preview = await f.preview(earlyInduction, owner)
    assert.equal(preview.client, null)
    assert.deepEqual({ ...preview.override }, { depositConfirmed, agreementSigned })
    assert.equal(f.audit.length + f.writes.length + f.events.length + f.sends.length, 0)
    await f.schedule({ ...earlyInduction, previewFingerprint: preview.fingerprint }, owner)
    assert.deepEqual(f.sends.map(x => x.to), ['cleaner@example.test', owner.email])
    assert.equal(f.events.length, 1)
    assert.equal(f.events[0].startsAt.toISOString(), '2099-01-11T23:00:00.000Z')
    assert.equal(f.receipts.length, 0)
    assert.equal(f.data.contract_sale_inspections.status, 'scheduled')
    assert.equal(f.data.contract_product_sales.status, 'inspection_scheduled')
    assert.deepEqual(f.history.map(x => x.message_type), ['cleaner_confirmation'])
    for (const table of ['contract_sale_agreements', 'contract_sale_payment_allocations', 'contract_sale_invoices']) {
      assert.deepEqual(f.data[table], before[table])
    }
    assert.ok(f.writes.every(w => ['contract_sale_inspections', 'contract_product_sales', 'contract_sale_inspection_messages'].includes(w.table)))
    assert.equal(f.audit[0][2], 'contract_sale.inspection.override_authorised')
    assert.equal(f.audit[0][3].actorId, owner.id)
    assert.equal(f.audit[0][3].depositConfirmed, depositConfirmed)
    assert.equal(f.audit[0][3].agreementSigned, agreementSigned)
    assert.equal(f.audit.at(-1)[3].adminOverride, true)
    assert.doesNotMatch(f.sends[0].html + calendarText(f.sends[0]), /override|deposit|private notes/i)
  }
})

test('early induction cannot be authorised by a manager, regional agent, forged role, or client-inclusive request', async () => {
  const f = inductionFixture()
  f.data.contract_sale_payment_allocations = []
  const preview = await f.preview(earlyInduction, owner)
  const request = { ...earlyInduction, role: 'owner', actorRole: 'owner', previewFingerprint: preview.fingerprint }
  for (const actor of [staff, { ...staff, role: 'manager' }]) {
    await assert.rejects(f.preview(request, actor), /Only the owner/)
    await assert.rejects(f.schedule(request, actor), /Only the owner/)
  }
  for (const change of [{ recipientMode: undefined }, { recipientMode: 'both' }, { adminOverride: 'true' }, { adminOverride: 1 }]) {
    await assert.rejects(f.preview({ ...request, ...change }, owner), /override/)
    await assert.rejects(f.schedule({ ...request, ...change }, owner), /override/)
  }
  await assert.rejects(f.run({ ...bothRequest, adminOverride: true }, owner), /cleaner-only/)
  await assert.rejects(f.run(bothRequest, owner), /deposit/)
  assert.equal(f.audit.length + f.sends.length + f.writes.length + f.events.length + f.receipts.length, 0)
})

test('override must be previewed against the same time and outstanding checks, and cannot reopen a closed sale', async () => {
  const f = inductionFixture()
  await assert.rejects(f.preview(earlyInduction, owner), /without the override/)
  f.data.contract_sale_payment_allocations = [{ amount_cents: 49999 }]
  const normal = await f.preview(cleanerRequest, owner)
  const approved = await f.preview(earlyInduction, owner)
  assert.notEqual(normal.fingerprint, approved.fingerprint)
  const request = { ...earlyInduction, previewFingerprint: approved.fingerprint }
  await assert.rejects(f.schedule({ ...request, adminOverride: false }, owner), /deposit/)
  await assert.rejects(f.schedule({ ...request, previewFingerprint: normal.fingerprint }, owner), /Preview/)
  await assert.rejects(f.schedule({ ...request, time: '13:00' }, owner), /Preview/)
  f.data.contract_sale_agreements.status = 'sent'
  await assert.rejects(f.schedule(request, owner), /Preview/)
  f.data.contract_sale_inspections = { status: 'completed' }
  await assert.rejects(f.schedule(request, owner), /completed/)
  f.data.contract_sale_inspections = null
  f.data.contract_product_sales.handover_at = '2099-01-01'
  await assert.rejects(f.schedule(request, owner), /handed over/)
  f.data.contract_product_sales.status = 'cancelled'
  await assert.rejects(f.schedule(request, owner), /cancelled/)
  assert.equal(f.sends.length + f.writes.length + f.events.length + f.receipts.length + f.audit.length, 0)
})

test('calendar conflicts still stop early induction delivery and the override is recorded before side effects', async () => {
  const f = inductionFixture()
  f.data.contract_sale_agreements = null
  f.data.timeConflict = true
  await assert.rejects(f.run(earlyInduction, owner), /conflicts with another appointment/)
  assert.equal(f.sends.length + f.writes.length + f.events.length + f.receipts.length, 0)
  assert.deepEqual(f.audit.map(entry => entry[2]), ['contract_sale.inspection.override_authorised'])
})

test('same slot and mailbox use matching provider keys across modes, with different keys for a new time', async () => {
  const both = inductionFixture(), only = inductionFixture()
  await both.run(bothRequest)
  await only.run(cleanerRequest)
  assert.equal(new Set(both.deliveryKeys).size, 3)
  assert.deepEqual(both.deliveryKeys.slice(1), only.deliveryKeys)
  await only.run({ ...cleanerRequest, time: '12:00' })
  assert.equal(new Set(only.deliveryKeys).size, 4)
  for (const key of only.deliveryKeys) assert.match(key, /^induction-[0-9a-f]{64}$/)
})

test('same-time retries skip accepted invitations and never retry the client in cleaner-only mode', async () => {
  const f = inductionFixture()
  await f.run(cleanerRequest)
  const saved = f.data.contract_sale_inspections
  saved.starts_at = saved.starts_at.replace('.000Z', '+00:00')
  const result = await f.run(cleanerRequest)
  assert.deepEqual(Array.from(result.alreadySent), ['cleaner', 'staff'])
  assert.equal(f.sends.length, 2)
  await f.run(bothRequest)
  assert.deepEqual(f.sends.map(x => x.to), ['cleaner@example.test', 'agent@example.test', 'client@example.test'])
  assert.equal(f.receipts.length, 1)
  const failure = inductionFixture('client@example.test')
  await assert.rejects(failure.run(bothRequest), /rejected/)
  await failure.run(cleanerRequest)
  assert.equal(failure.sends.length, 3)
  assert.equal(failure.data.contract_sale_inspections.provider_message_ids.find(x => x.recipient === 'client').status, 'failed')
  assert.equal(failure.receipts.length, 0)
})

test('confirmation SMS wording fits the configured two-segment limit and includes opt-out wording',()=>{
 const sql=file('supabase/migrations/20261117030329_inspection_sms_confirmations_only.sql')
 const messages=[...sql.matchAll(/'Secure Cleaning: (.*?)'/g)].length // SQL escaped apostrophes need explicit extraction below.
 assert.ok(messages>0)
 for(const text of sql.matchAll(/'((?:Secure Cleaning: )(?:(?:'')|[^'])*)'/g)){const message=text[1].replaceAll("''", "'");assert.equal(smsSegments(message).segments,message.includes('induction')?2:1);assert.doesNotMatch(message,/purchasing|not confirmed/);assert.match(message,/Reply STOP to opt out\.$/)}
})
