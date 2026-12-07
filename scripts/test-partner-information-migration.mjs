// Isolated database only; no customer writes or emails.
import { readFile } from 'node:fs/promises'
import assert from 'node:assert/strict'
const {PGlite}=await import(process.env.PGLITE_MODULE_PATH || '/tmp/sc-partner-db-test/node_modules/@electric-sql/pglite/dist/index.js')
const db=new PGlite()
await db.exec(`
CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role BYPASSRLS;
CREATE TYPE city_type AS ENUM('sydney','melbourne','brisbane');
CREATE TABLE partner_booking_companies(id uuid PRIMARY KEY,name text,active boolean,cities text[],assignee_ids text[],expires_at timestamptz);
CREATE TABLE partner_booking_users(id uuid PRIMARY KEY,company_id uuid,active boolean,session_version uuid,display_name text);
CREATE TABLE admin_staff_accounts(id uuid PRIMARY KEY,active boolean,role text,availability_assignee_id text);
CREATE TABLE availability_private_config(key text,content text);
CREATE TABLE crm_opportunities(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),notes text,stage text,next_follow_up_at timestamptz);
CREATE TABLE admin_audit_log(entity_type text,entity_ref text,action text,details jsonb);
CREATE FUNCTION create_client_crm_opportunity(text,text,text,text,text,text,text,city_type,text,text,text,text,text,uuid,text,text,uuid,text) RETURNS uuid LANGUAGE plpgsql AS $$
DECLARE result uuid; BEGIN IF $1='FAIL' THEN RAISE EXCEPTION 'reconcile' USING ERRCODE='23514';END IF;
INSERT INTO crm_opportunities(notes) VALUES($16) RETURNING id INTO result;RETURN result;END $$;
GRANT USAGE ON SCHEMA public TO service_role;GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
`)
await db.exec(await readFile(new URL('../supabase/migrations/20261207034425_partner_information_enquiries.sql',import.meta.url),'utf8'))
const u='11111111-1111-4111-8111-111111111111',c='22222222-2222-4222-8222-222222222222',s='33333333-3333-4333-8333-333333333333',v='44444444-4444-4444-8444-444444444444'
await db.query("insert into partner_booking_companies values($1,'Caller',true,ARRAY['sydney'],ARRAY['agent'],null)",[c])
await db.query("insert into partner_booking_users values($1,$2,true,$3,'Caller')",[u,c,v])
await db.query("insert into admin_staff_accounts values($1,true,'agent','agent')",[s])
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
await db.query('update partner_booking_companies set active=false where id=$1',[c]);await assert.rejects(()=>call(id),/access/)
await db.exec('reset role;set role anon')
await assert.rejects(()=>call(key()),/permission denied/)
await assert.rejects(()=>db.query('select * from partner_information_requests'),/permission denied/)
await db.exec('reset role;set role authenticated')
await assert.rejects(()=>call(key()),/permission denied/)
await db.close();console.log('Partner information SQL: reserve/replay/dedupe/rollback/region/session/ACL passed')
