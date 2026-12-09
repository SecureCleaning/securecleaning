// Isolated database only; no customer writes or emails.
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
const {PGlite}=await import(process.env.PGLITE_MODULE_PATH || '/tmp/sc-partner-db-test/node_modules/@electric-sql/pglite/dist/index.js')
const db=new PGlite()
await db.exec(`
CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role BYPASSRLS;
CREATE TYPE city_type AS ENUM('sydney','melbourne','brisbane');
CREATE TABLE partner_booking_companies(id uuid PRIMARY KEY,name text,active boolean,cities text[],assignee_ids text[],expires_at timestamptz);
CREATE TABLE partner_booking_users(id uuid PRIMARY KEY,company_id uuid,active boolean,session_version uuid,display_name text,email text);
CREATE TABLE admin_staff_accounts(id uuid PRIMARY KEY,active boolean,role text,availability_assignee_id text, display_name text,email text);
CREATE TABLE availability_private_config(key text,content text);
CREATE TABLE crm_opportunities(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),notes text,stage text,next_follow_up_at timestamptz, primary_contact_id uuid,organisation_id uuid,site_id uuid,assigned_staff_id uuid);
CREATE TABLE clients(id uuid PRIMARY KEY,email text,city city_type,organisation_id uuid,business_name text);
CREATE TABLE sites(id uuid PRIMARY KEY,city city_type);
CREATE TABLE leads(id uuid PRIMARY KEY,city city_type);
CREATE TABLE crm_opportunity_intakes(opportunity_id uuid,lead_id uuid,linked_at timestamptz);
CREATE TABLE crm_opportunity_notes(id uuid DEFAULT gen_random_uuid(),opportunity_id uuid,body text,author_staff_id uuid,author_name_snapshot text,idempotency_key uuid UNIQUE);
CREATE TABLE crm_communications(id uuid DEFAULT gen_random_uuid(),opportunity_id uuid,idempotency_key uuid,sender_staff_id uuid,to_email text,status text,sent_at timestamptz,follow_up_at timestamptz,follow_up_to_id uuid,follow_up_quote_send_id uuid,follow_up_note text);
CREATE FUNCTION advance_crm_lead_stage(uuid,text,text) RETURNS void LANGUAGE sql AS $$ UPDATE crm_opportunities SET stage=$2 WHERE id=$1 $$;
CREATE TABLE admin_audit_log(entity_type text,entity_ref text,action text,details jsonb);
CREATE FUNCTION create_client_crm_opportunity(text,text,text,text,text,text,text,city_type,text,text,text,text,text,uuid,text,text,uuid,text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE result uuid; BEGIN IF $1='FAIL' THEN RAISE EXCEPTION 'reconcile' USING ERRCODE='23514';END IF;
INSERT INTO crm_opportunities(notes,assigned_staff_id) VALUES($16,$14) RETURNING id INTO result;RETURN result;END $$;
GRANT USAGE ON SCHEMA public TO service_role;GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
`)
const noteSql=await readFile(new URL('../supabase/client_crm_profile_notes_migration.sql',import.meta.url),'utf8')
await db.exec(noteSql.slice(noteSql.indexOf('CREATE OR REPLACE FUNCTION add_client_crm_note('),noteSql.indexOf('REVOKE ALL ON FUNCTION update_client_crm_profile(')))
await db.exec(await readFile(new URL('../supabase/migrations/20261207034425_partner_information_enquiries.sql',import.meta.url),'utf8'))
await db.exec(await readFile(new URL('../supabase/migrations/20261207050959_partner_information_existing_clients.sql',import.meta.url),'utf8'))
await db.exec('CREATE TRIGGER crm_lead_contact_stage AFTER INSERT OR UPDATE OF status,sent_at ON crm_communications FOR EACH ROW EXECUTE FUNCTION crm_lead_stage_event()')
const u='11111111-1111-4111-8111-111111111111',c='22222222-2222-4222-8222-222222222222',s='33333333-3333-4333-8333-333333333333',v='44444444-4444-4444-8444-444444444444'
await db.query("insert into partner_booking_companies values($1,'Caller',true,ARRAY['sydney'],ARRAY['agent'],null)",[c])
await db.query("insert into partner_booking_users values($1,$2,true,$3,'Caller')",[u,c,v])
await db.query("insert into admin_staff_accounts values($1,true,'agent','agent','Sender','regional@securecleaning.com.au')",[s])
await db.query("insert into availability_private_config values('availability.config',$1)",[JSON.stringify({assignees:[{id:'agent',active:true,city:'sydney'}]})])
let n=0;const key=()=>`55555555-5555-4555-8555-${String(++n).padStart(12,'0')}`
const inputs={city:'sydney',businessName:'Example',firstName:'Alex',email:'alex@example.invalid',phone:'',suburb:'Sydney',postcode:'2000',notes:'Internal note',emailConsent:true}
const call=async(id,values=inputs,hash='a'.repeat(64),version=v)=>(await db.query('select reserve_partner_information($1,$2,$3,$4,$5,$6) result',[u,version,id,hash,JSON.stringify(values),s])).rows[0].result
await db.exec('set role service_role')
const id=key(),r=await call(id);assert.equal(r.email_status,'queued');assert.equal((await call(id)).opportunity_id,r.opportunity_id)
assert.equal((await call(key())).id,id,'fresh double-click key deduplicates')
await assert.rejects(()=>call(id,inputs,'b'.repeat(64)),/changed/)
await assert.rejects(()=>call(key(),{...inputs,emailConsent:false}),/Invalid/)
await assert.rejects(()=>call(key(),{...inputs,city:'melbourne'}),/access/)
await assert.rejects(()=>call(key(),inputs,'b'.repeat(64),s),/access/)
await assert.rejects(()=>call(key(),{...inputs,businessName:'FAIL'},'c'.repeat(64)),/reconcile/)
assert.equal((await db.query('select count(*)::int n from crm_opportunities')).rows[0].n,1,'rejected requests roll back')
// Exact existing email reuses one authorised regional opportunity, including mismatched new wording.
const contact='66666666-6666-4666-8666-666666666666',org='77777777-7777-4777-8777-777777777777'
await db.query("insert into clients values($1,' ALEX@EXAMPLE.INVALID ','sydney',$2,'Keep business')",[contact,org])
await db.query("update crm_opportunities set primary_contact_id=$1,organisation_id=$2,assigned_staff_id=$3,stage='new',next_follow_up_at='2099-01-01' where id=$4",[contact,org,s,r.opportunity_id])
const before=(await db.query('select to_jsonb(o) value from crm_opportunities o')).rows
const reused=await call(key(),{...inputs,businessName:'Different submitted business',firstName:'Different',followUpDate:'2099-02-01'},'d'.repeat(64))
assert.equal(reused.reused_existing,true);assert.equal(reused.opportunity_id,r.opportunity_id)
assert.deepEqual((await db.query('select to_jsonb(o) value from crm_opportunities o')).rows,before)
assert.equal((await db.query('select count(*)::int n from clients')).rows[0].n,1)
assert.match((await db.query('select body from crm_opportunity_notes')).rows[0].body,/Different submitted business/)
await call(reused.id,{...inputs},'d'.repeat(64));assert.equal((await db.query('select count(*)::int n from crm_opportunity_notes')).rows[0].n,1)
await db.query("insert into crm_communications(opportunity_id,idempotency_key,sender_staff_id,to_email,status,follow_up_at) values($1,$2,$3,$4,'sending','2099-02-01')",[reused.opportunity_id,reused.id,s,inputs.email])
await db.query("update crm_communications set status='sent',sent_at=now()")
assert.deepEqual((await db.query('select to_jsonb(o) value from crm_opportunities o')).rows,before,'send preserves stage and reminder')
assert.equal((await db.query('select follow_up_at from crm_communications')).rows[0].follow_up_at,null)
await assert.rejects(()=>db.query("update crm_communications set to_email='other@example.invalid'"),/identity/)
await db.query("update clients set city='melbourne' where id=$1",[contact]);await assert.rejects(()=>call(key(),inputs,'e'.repeat(64)),/access/);await assert.rejects(()=>db.query("update crm_communications set status='sending'"),/access/)
await db.query("update clients set city='sydney' where id=$1",[contact])
await db.query("update crm_opportunities set assigned_staff_id=null where id=$1",[r.opportunity_id]);await assert.rejects(()=>call(key(),inputs,'e'.repeat(64)),/access/)
await db.query("update crm_opportunities set assigned_staff_id=$1 where id=$2",[s,r.opportunity_id])
await db.query("insert into clients values(gen_random_uuid(),'alex@example.invalid','sydney',$1,'Duplicate')",[org]);await assert.rejects(()=>call(key(),inputs,'e'.repeat(64)),/Ambiguous/)
await db.query("delete from clients where id<>$1",[contact])
await db.query("insert into crm_opportunities(primary_contact_id,organisation_id,assigned_staff_id) values($1,$2,$3)",[contact,org,s]);await assert.rejects(()=>call(key(),inputs,'e'.repeat(64)),/opportunity review/)
await db.query("insert into crm_communications(opportunity_id,idempotency_key,sender_staff_id,to_email,status,sent_at) values($1,$2,$3,$4,'sent',now())",[r.opportunity_id,key(),s,inputs.email])
assert.equal((await db.query('select stage from crm_opportunities where id=$1',[r.opportunity_id])).rows[0].stage,'contacted','ordinary email stage advancement retained')
await db.query('update partner_booking_companies set active=false where id=$1',[c]);await assert.rejects(()=>call(id),/access/)
await db.exec('reset role;set role anon')
await assert.rejects(()=>call(key()),/permission denied/)
await assert.rejects(()=>db.query('select * from partner_information_requests'),/permission denied/)
await db.exec('reset role;set role authenticated')
await assert.rejects(()=>call(key()),/permission denied/)
// Forward sender migration: historical requests keep their original regional sender.
await db.exec('reset role')
await db.query('update partner_booking_companies set active=true where id=$1',[c])
await db.query('delete from crm_opportunities where id<>$1',[r.opportunity_id])
const oldRequests=(await db.query('select to_jsonb(r) value from partner_information_requests r order by id')).rows
await db.exec(await readFile(new URL('../supabase/migrations/20261207052405_partner_information_owner_sender.sql',import.meta.url),'utf8'))
assert.deepEqual((await db.query("select to_jsonb(r)-'assigned_staff_id' value from partner_information_requests r order by id")).rows,oldRequests)
const owner='5576f929-8464-49bf-8a41-1341a8b11cd6'
await db.query("insert into admin_staff_accounts values($1,true,'owner',null,'Lyle Sinclair','lyle@securecleaning.com.au')",[owner])
const callV2=async(request,hash='f'.repeat(64),sender=owner,regional=s,details=inputs)=>(await db.query('select reserve_partner_information_v2($1,$2,$3,$4,$5,$6,$7) result',[u,v,request,hash,JSON.stringify(details),sender,regional])).rows[0].result
await db.exec('set role service_role')
const beforeOwner=(await db.query('select to_jsonb(o) value from crm_opportunities o order by id')).rows
const owned=await callV2(key());assert.equal(owned.sender_id,owner);assert.equal(owned.assigned_staff_id,s);assert.equal(owned.opportunity_id,r.opportunity_id)
assert.deepEqual((await db.query('select to_jsonb(o) value from crm_opportunities o order by id')).rows,beforeOwner)
assert.equal((await callV2(owned.id)).id,owned.id)
assert.equal((await callV2(id,'a'.repeat(64))).sender_id,s,'historic retry preserves original sender, app will not resend')
await db.query("insert into crm_communications(opportunity_id,idempotency_key,sender_staff_id,to_email,status,sent_at) values($1,$2,$3,$4,'sent',now())",[owned.opportunity_id,owned.id,owner,inputs.email])
assert.deepEqual((await db.query('select to_jsonb(o) value from crm_opportunities o order by id')).rows,beforeOwner)
await assert.rejects(()=>db.query('update crm_communications set sender_staff_id=$1 where idempotency_key=$2',[s,owned.id]),/identity/)
await assert.rejects(()=>callV2(key(),'1'.repeat(64),s),/sender unavailable/)
await db.query('update admin_staff_accounts set active=false where id=$1',[owner]);await assert.rejects(()=>callV2(key(),'1'.repeat(64)),/sender unavailable/)
await assert.rejects(()=>db.query("update crm_communications set status='sending' where idempotency_key=$1",[owned.id]),/sender unavailable/)
await db.query('update admin_staff_accounts set active=true where id=$1',[owner])
await db.query("update clients set city='melbourne' where id=$1",[contact]);await assert.rejects(()=>callV2(key(),'1'.repeat(64)),/access/)
await db.query("update clients set city='sydney' where id=$1",[contact])
await db.query('update crm_opportunities set assigned_staff_id=$1 where id=$2',[owner,r.opportunity_id]);await assert.rejects(()=>callV2(key(),'1'.repeat(64)),/access/)
await db.query('update crm_opportunities set assigned_staff_id=$1 where id=$2',[s,r.opportunity_id])
const fresh=await callV2(key(),'2'.repeat(64),owner,s,{...inputs,email:'fresh@example.invalid'})
assert.equal(fresh.sender_id,owner);assert.equal(fresh.assigned_staff_id,s);assert.equal(fresh.reused_existing,false)
assert.equal((await db.query('select assigned_staff_id from crm_opportunities where id=$1',[fresh.opportunity_id])).rows[0].assigned_staff_id,s)
await db.exec('reset role;set role anon');await assert.rejects(()=>callV2(key()),/permission denied/)
await db.exec('reset role;set role authenticated');await assert.rejects(()=>callV2(key()),/permission denied/)
await db.close();console.log('Partner information SQL: existing-client reuse, notes, preservation, ambiguity, region/owner, recipient, replay, new enquiries owner sender separation and ACL passed')
