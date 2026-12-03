// Isolated PostgreSQL: no network, customer writes or real message sends.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
const {PGlite}=await import(pathToFileURL(process.env.PGLITE_MODULE).href)
const db=new PGlite()
await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
 CREATE TABLE admin_audit_log(entity_type text,entity_ref text,action text,details jsonb);
 CREATE TABLE quotes(id uuid primary key default gen_random_uuid(),quote_ref text unique,inputs jsonb,status text default 'pending',valid_until timestamptz default now()+interval '30 days',final_quote_document jsonb,final_quote_document_version integer,firm_quote_workflow jsonb);
 CREATE TABLE quote_send_attempts(id uuid primary key,quote_ref text references quotes(quote_ref),status text,provider_message_id text,document_version integer,provider_accepted_at timestamptz,actor jsonb);
 CREATE TABLE bookings(id uuid primary key default gen_random_uuid(),booking_ref text unique,quote_id uuid,inputs jsonb,status text default 'pending',inspection_status text default 'scheduled');
 CREATE TABLE partner_booking_requests(booking_id uuid,request_kind text,decision_status text);
 CREATE TABLE clients(id uuid primary key default gen_random_uuid(),phone text,email text);
 CREATE TABLE crm_opportunities(id uuid primary key default gen_random_uuid(),primary_contact_id uuid);
 CREATE TABLE contract_products(id uuid primary key default gen_random_uuid(),state text);
 CREATE TABLE contract_product_sales(id uuid primary key default gen_random_uuid(),sale_code text,status text,product_id uuid,opportunity_id uuid,source_quote_id uuid);
 CREATE TABLE contract_sale_inspections(id uuid primary key default gen_random_uuid(),sale_id uuid,status text,starts_at timestamptz,duration_minutes integer,location_snapshot text,client_email_snapshot text);
 GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
`)
for(const file of ['sms_workflow_migration.sql','sms_quote_status_enum_repair.sql','migrations/20261005215106_quote_request_sms_permission.sql','migrations/20261014031331_sms_due_work_gate.sql','migrations/20261116231302_inspection_email_sms.sql']) await db.exec(await readFile(new URL('../supabase/'+file,import.meta.url),'utf8'))
await db.exec(`
ALTER TABLE crm_opportunities ADD COLUMN stage text DEFAULT 'new', ADD COLUMN site_id uuid;
CREATE TABLE sites(id uuid primary key,city text);
CREATE TABLE leads(id uuid primary key,email text,contact_basis text,city text);
CREATE TABLE crm_opportunity_intakes(opportunity_id uuid,lead_id uuid,linked_at timestamptz default now());
CREATE TABLE crm_email_suppressions(email_normalized text primary key);
CREATE TABLE crm_email_templates(id uuid primary key,name text,visibility text,status text);
CREATE TABLE crm_communications(id uuid primary key,opportunity_id uuid,contact_id uuid,template_id uuid,status text,
 provider_message_id text,to_email text,follow_up_to_id uuid,follow_up_quote_send_id uuid);
INSERT INTO crm_email_templates VALUES('00000000-0000-4000-8000-000000000001','Purchased lead - first outreach','shared','published');
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
`)
await db.exec(await readFile(new URL('../supabase/migrations/20261203042126_purchased_lead_outreach_sms.sql',import.meta.url),'utf8'))
const query=async(sql,args=[]) => (await db.query(sql,args)).rows
const scalar=async(sql,args=[]) => Object.values((await query(sql,args))[0])[0]
assert.equal(await scalar('select count(*)::int from sms_jobs'),0)
for(const role of ['anon','authenticated']) assert.equal(await scalar(`select bool_or(has_function_privilege('${role}',oid,'EXECUTE')) from pg_proc where proname in ('sms_crm_block_reason','sms_queue_crm_outreach','sms_crm_snapshot_immutable','sms_dispatch')`),false)
assert.equal(await scalar("select sms_next_time('2026-12-04T08:00Z','Australia/Sydney')='2026-12-06T22:00Z'"),true)
await db.exec("create or replace function sms_next_time(t timestamptz,z text) returns timestamptz language sql as 'select t'")
await db.exec('set role service_role')
await db.exec('update sms_settings set auto_enabled=true')
const template='00000000-0000-4000-8000-000000000001'
const message="Secure Cleaning: We've emailed you about your cleaning enquiry. Please check your inbox and junk folder. We'll be in touch shortly. Reply STOP to opt out."
let counter=0
async function fixture(patch={}) {
 const id=randomUUID(),contact=randomUUID(),lead=randomUUID(),communication=randomUUID(),mobile=`6141234${String(++counter).padStart(4,'0')}`
 await db.query('insert into clients(id,phone,email) values($1,$2,$3)',[contact,mobile,`client${counter}@example.test`])
 await db.query('insert into crm_opportunities(id,primary_contact_id) values($1,$2)',[id,contact])
 await db.query("insert into leads values($1,$2,'purchased_lead','sydney')",[lead,`client${counter}@example.test`])
 await db.query('insert into crm_opportunity_intakes(opportunity_id,lead_id) values($1,$2)',[id,lead])
 const snapshot={kind:'purchased_lead_first_outreach',mobile,zone:'Australia/Sydney',message,permissionConfirmed:true,liveEnabled:true,actorId:'fixture',...patch}
 await db.query("insert into crm_communications(id,opportunity_id,contact_id,template_id,status,to_email,outreach_sms_snapshot) values($1,$2,$3,$4,'sending',$5,$6)",[communication,id,contact,template,`client${counter}@example.test`,JSON.stringify(snapshot)])
 return {id,contact,lead,communication,mobile,snapshot}
}
const finish=async(f,status='sent',provider='accepted')=> db.query('update crm_communications set status=$2,provider_message_id=$3 where id=$1',[f.communication,status,provider])
const jobs=async f=>query('select * from sms_jobs where crm_communication_id=$1',[f.communication])
async function dispatch(j,messageOverride=j.template){
 const token=randomUUID();await db.query("update sms_jobs set status='leased',lease_token=$2,lease_until=now()+interval '1 minute' where id=$1",[j.id,token])
 return query('select * from sms_dispatch($1,$2,$3,$4,$5)',[j.id,token,messageOverride,JSON.stringify({messages:[{message:messageOverride}]}),'fixture'])
}
const normal=await fixture();assert.equal((await jobs(normal)).length,0,'preparing snapshot never queues')
await finish(normal);let j=(await jobs(normal))[0];assert.equal(j.status,'queued');assert.equal(j.mobile,normal.mobile);assert.equal(j.template,message)
assert.equal((await dispatch(j)).length,1)
await finish(normal);assert.equal((await jobs(normal)).length,1,'repeat finalize never duplicates')
await assert.rejects(db.query("update crm_communications set outreach_sms_snapshot='{}' where id=$1",[normal.communication]),/immutable/)
const duplicate={...normal,communication:randomUUID()}
await db.query("insert into crm_communications select $1,opportunity_id,contact_id,template_id,'sending',null,to_email,null,null,outreach_sms_snapshot from crm_communications where id=$2",[duplicate.communication,normal.communication])
await finish(duplicate);assert.equal((await jobs(duplicate))[0].reason,'outreach_already_notified')
for(const status of ['unknown','rejected','sending']) {const f=await fixture();await finish(f,status);assert.equal((await jobs(f)).length,0)}
const missing=await fixture();await finish(missing,'sent',null);assert.equal((await jobs(missing)).length,0)
const reconciled=await fixture();await finish(reconciled,'unknown');await finish(reconciled);assert.equal((await jobs(reconciled))[0].status,'queued')
for(const [patch,reason] of [[{permissionConfirmed:false},'sms_consent_missing'],[{mobile:null},'contact_changed'],[{zone:null},'unknown_timezone'],[{liveEnabled:false},'automation_disabled']]) {
 const f=await fixture(patch);await finish(f);assert.equal((await jobs(f))[0].reason,reason)
}
const consent=await fixture({permissionConfirmed:false});await db.query("insert into sms_preferences(mobile,consent,evidence,actor_id) values($1,true,'prior permission','fixture')",[consent.mobile]);await finish(consent);assert.equal((await jobs(consent))[0].status,'queued')
const opted=await fixture();await db.query("insert into sms_preferences(mobile,consent,opted_out,evidence,actor_id) values($1,false,true,'STOP','fixture')",[opted.mobile]);await finish(opted);assert.equal((await jobs(opted))[0].reason,'sms_opted_out')
for(const [sql,reason] of [
 ["update crm_communications set follow_up_to_id=gen_random_uuid() where id=$1",'not_initial_outreach'],
 ["update leads set contact_basis='inferred_business_interest' where id=$1",'not_purchased_lead'],
 ["update clients set phone='0412999999' where id=$1",'contact_changed'],
 ["update clients set email='other@example.test' where id=$1",'contact_changed'],
 ["update crm_opportunities set stage='lost' where id=$1",'opportunity_changed'],
 ]) {
 const f=await fixture();await db.query(sql,[sql.includes('communications')?f.communication:sql.includes('leads')?f.lead:sql.includes('clients')?f.contact:f.id]);await finish(f);assert.equal((await jobs(f))[0].reason,reason)
}
const late=await fixture();await finish(late);await db.query("insert into sms_preferences(mobile,consent,opted_out,evidence,actor_id) values($1,false,true,'STOP','fixture')",[late.mobile]);assert.equal((await dispatch((await jobs(late))[0])).length,0);assert.ok(['sms_opted_out','cancelled'].includes((await jobs(late))[0].reason))
const changed=await fixture();await finish(changed);await db.query("update clients set phone='0412999999' where id=$1",[changed.contact]);assert.equal((await dispatch((await jobs(changed))[0])).length,0)
const altered=await fixture();await finish(altered);assert.equal((await dispatch((await jobs(altered))[0],'unreviewed content')).length,0);assert.equal((await jobs(altered))[0].reason,'sms_snapshot_changed')
const suppressed=await fixture();await finish(suppressed);await db.query("insert into crm_email_suppressions select to_email from crm_communications where id=$1",[suppressed.communication]);assert.equal((await dispatch((await jobs(suppressed))[0])).length,0)
const disabled=await fixture();await db.exec('update sms_settings set auto_enabled=false');await finish(disabled);assert.equal((await jobs(disabled))[0].reason,'automation_disabled')
assert.equal(await scalar("select count(*)::int from sms_preferences where consent"),1,'never grants blanket permission')
await db.close()
console.log('Purchased lead SMS SQL: enqueue, dispatch, immutable preview, dedupe, rejected/unknown, reconciliation, opt-out, permission, changed contacts, suppression, closed opportunities, hours and ACL passed.')
