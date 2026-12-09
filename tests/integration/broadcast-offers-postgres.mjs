// Execute the deployed campaign function in isolated PostgreSQL with fictional rows.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {randomUUID} from 'node:crypto'
const {PGlite}=await import(process.env.PGLITE_MODULE)
const db=new PGlite()
try {
 await db.exec(`
 create role anon; create role authenticated; create role service_role;
 create table admin_staff_accounts(id uuid primary key,active boolean,role text,display_name text,email text);
 create table cleaners(id uuid primary key,status text,state text,email text,contact_name text,broadcast_unsubscribe_token uuid default gen_random_uuid(),created_at timestamptz default now());
 create table cleaner_broadcast_suppressions(cleaner_id uuid);
 create table crm_email_suppressions(email_normalized text,blocks_all boolean);
 create table contract_products(id uuid primary key,status text,state text,assigned_staff_id uuid,purchase_price_ex_gst_cents integer);
 create table cleaner_broadcast_campaigns(id uuid primary key default gen_random_uuid(),idempotency_key uuid unique,state text,subject_snapshot text,intro_snapshot text,sender_staff_id uuid,created_by_staff_id uuid,sender_name_snapshot text,sender_email_snapshot text,recipient_count int,recipient_mode text,target_cleaner_id uuid,status text default 'sending',runner_token uuid,lease_expires_at timestamptz);
 create table cleaner_broadcast_campaign_products(campaign_id uuid,product_id uuid,product_snapshot jsonb);
 create table cleaner_broadcast_recipients(id uuid primary key default gen_random_uuid(),campaign_id uuid,cleaner_id uuid,to_email text,cleaner_name_snapshot text,status text default 'queued',failure_code text);
 `)
 const migration=readFileSync(new URL('../../supabase/migrations/20261119040651_cleaner_email_all_statuses.sql',import.meta.url),'utf8')
 await db.exec(migration.match(/CREATE OR REPLACE FUNCTION public\.create_cleaner_broadcast_campaign_v3[\s\S]+?\$function\$\s*;/)[0])
 await db.exec(migration.split('\n').filter(line=>/^(REVOKE|GRANT).*create_cleaner_broadcast_campaign_v3/.test(line)).join('\n'))
 const owner=randomUUID(),product=randomUUID(),cleaner=randomUUID(),key=randomUUID()
 await db.query("insert into admin_staff_accounts values($1,true,'owner','Example Owner','owner@example.test')",[owner])
 await db.query("insert into contract_products values($1,'available','NSW',$2,182000)",[product,owner])
 await db.query("insert into cleaners(id,status,state,email,contact_name) values($1,'lead','NSW','cleaner@example.test','Example Cleaner')",[cleaner])
 const before=(await db.query('select * from contract_products')).rows
 const snapshot={id:product,purchasePriceIncGstCents:200200,offerPriceIncGstCents:175050,annualValueIncGstCents:400400}
 const create=async(s,keyValue=key)=> (await db.query("select create_cleaner_broadcast_campaign_v3($1,'NSW','Offers','Hello',$2::uuid[],$3::jsonb,'single',$4,$5::uuid[],$6,$6,'owner',null) id",[keyValue,[product],JSON.stringify([s]),cleaner,[cleaner],owner])).rows[0].id
 const campaign=await create(snapshot)
 assert.deepEqual((await db.query('select product_snapshot from cleaner_broadcast_campaign_products where campaign_id=$1',[campaign])).rows[0].product_snapshot,snapshot)
 assert.deepEqual((await db.query('select * from contract_products')).rows,before)
 // The application checks returned snapshots before enqueueing; the existing RPC never overwrites them.
 assert.equal(await create({...snapshot,offerPriceIncGstCents:150000}),campaign)
 assert.deepEqual((await db.query('select product_snapshot from cleaner_broadcast_campaign_products where campaign_id=$1',[campaign])).rows[0].product_snapshot,snapshot)
 assert.equal((await db.query('select count(*)::int count from cleaner_broadcast_recipients')).rows[0].count,1)
 const regular={id:product,purchasePriceIncGstCents:200200,annualValueIncGstCents:400400};const regularId=await create(regular,randomUUID())
 assert.deepEqual((await db.query('select product_snapshot from cleaner_broadcast_campaign_products where campaign_id=$1',[regularId])).rows[0].product_snapshot,regular)
 for(const role of ['anon','authenticated'])assert.equal((await db.query("select has_function_privilege($1,oid,'EXECUTE') ok from pg_proc where proname='create_cleaner_broadcast_campaign_v3'",[role])).rows[0].ok,false)
 console.log('PASS: actual campaign SQL preserves offer/original/annual values, canonical product rows, retry snapshots, normal-price compatibility, recipient deduplication and restricted function ACLs. Isolated PostgreSQL only.')
}finally{await db.close()}
