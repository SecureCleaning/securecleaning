// Isolated SQL fixtures. Never connects to production or sends messages.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
const { PGlite } = await import(process.env.PGLITE_MODULE || '@electric-sql/pglite')
const db = new PGlite()
const id = n => `00000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const one = async (sql,args=[]) => (await db.query(sql,args)).rows[0]
try {
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    CREATE TABLE admin_staff_accounts(id uuid PRIMARY KEY, role text, active boolean,state text);
    CREATE TABLE cleaners(id uuid PRIMARY KEY,business_name text,contact_name text,email text);
    CREATE TABLE sites(id uuid PRIMARY KEY,site_name text);
    CREATE TABLE contract_products(id uuid PRIMARY KEY,product_code text,suburb text,state text);
    CREATE TABLE contract_product_sales(id uuid PRIMARY KEY,sale_code text,status text,product_id uuid,cleaner_id uuid,site_id uuid);
    CREATE TABLE contract_sale_invoices(id uuid PRIMARY KEY,sale_id uuid,invoice_number text,status text,total_inc_gst_cents integer);
    CREATE TABLE contract_sale_payment_plans(id uuid PRIMARY KEY,sale_id uuid,balance_invoice_id uuid,version int,status text,opening_paid_cents int);
    CREATE TABLE contract_sale_payment_plan_instalments(id uuid PRIMARY KEY,payment_plan_id uuid,sequence_number int,due_on date,amount_cents int);
    CREATE TABLE contract_sale_payments(id uuid PRIMARY KEY,sale_id uuid,status text,amount_cents int);
    CREATE TABLE contract_sale_payment_allocations(payment_id uuid,sale_id uuid,invoice_id uuid,amount_cents int);
    CREATE FUNCTION agent_can_access_product_state(actor uuid,target text) RETURNS boolean LANGUAGE sql STABLE SECURITY INVOKER AS 'SELECT EXISTS(SELECT 1 FROM admin_staff_accounts WHERE id=actor AND active AND state=target)';
    GRANT USAGE ON SCHEMA public TO service_role; GRANT SELECT ON ALL TABLES IN SCHEMA public TO service_role;
    INSERT INTO admin_staff_accounts VALUES('${id(1)}','owner',true,NULL),('${id(2)}','agent',true,'NSW'),('${id(3)}','agent',false,'NSW'),('${id(4)}','viewer',true,NULL);
    INSERT INTO cleaners VALUES('${id(10)}','Test Cleaner','Casey','cleaner@example.test');
    INSERT INTO sites VALUES('${id(11)}','PRIVATE Test Site');
    INSERT INTO contract_products VALUES('${id(20)}','C-NSW','Sydney','NSW'),('${id(21)}','C-VIC','Melbourne','VIC');
    INSERT INTO contract_product_sales VALUES('${id(30)}','PS-NSW','active_payment_plan','${id(20)}','${id(10)}','${id(11)}'),('${id(31)}','PS-VIC','active_payment_plan','${id(21)}','${id(10)}','${id(11)}');
    INSERT INTO contract_sale_invoices VALUES('${id(40)}','${id(30)}','INV-NSW','part_paid',35000),('${id(41)}','${id(31)}','INV-VIC','issued',10000);
    INSERT INTO contract_sale_payment_plans VALUES('${id(50)}','${id(30)}','${id(40)}',1,'active',5000),('${id(51)}','${id(31)}','${id(41)}',1,'active',0),('${id(52)}','${id(30)}','${id(40)}',2,'cancelled',5000);
    INSERT INTO contract_sale_payment_plan_instalments VALUES('${id(60)}','${id(50)}',1,'2026-12-01',10000),('${id(61)}','${id(50)}',2,'2026-12-09',20000),('${id(62)}','${id(51)}',1,'2026-12-12',10000);
    INSERT INTO contract_sale_payments VALUES('${id(70)}','${id(30)}','confirmed',17000),('${id(71)}','${id(30)}','pending',3000),('${id(72)}','${id(30)}','rejected',4000);
    INSERT INTO contract_sale_payment_allocations VALUES('${id(70)}','${id(30)}','${id(40)}',17000),('${id(71)}','${id(30)}','${id(40)}',3000),('${id(72)}','${id(30)}','${id(40)}',4000);
  `)
  const tables=['contract_product_sales','contract_sale_payment_plans','contract_sale_payment_plan_instalments','contract_sale_payments','contract_sale_payment_allocations','contract_sale_invoices','cleaners']
  const snapshots=async()=>Promise.all(tables.map(t=>one(`SELECT md5(coalesce(jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text)::text,'')) digest FROM ${t} t`)))
  const before=await snapshots()
  await db.exec('ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO service_role,anon,authenticated')
  await db.exec(readFileSync('supabase/migrations/20261208232822_cleaner_payment_plan_statements.sql','utf8'))
  assert.deepEqual(await snapshots(),before)
  for(const role of ['anon','authenticated']){
    assert.equal((await one(`SELECT has_function_privilege('${role}','cleaner_payment_plan_report(uuid)','EXECUTE') allowed`)).allowed,false)
    assert.equal((await one(`SELECT has_table_privilege('${role}','cleaner_payment_plan_statements','SELECT') allowed`)).allowed,false)
  }
  assert.equal((await one(`SELECT relrowsecurity FROM pg_class WHERE oid='cleaner_payment_plan_statements'::regclass`)).relrowsecurity,true)
  assert.equal((await one(`SELECT prosecdef FROM pg_proc WHERE oid='cleaner_payment_plan_report(uuid)'::regprocedure`)).prosecdef,false)
  await db.exec('SET ROLE service_role')
  const report=async actor=>(await one('SELECT cleaner_payment_plan_report($1) result',[actor])).result
  const owner=await report(id(1));assert.equal(owner.length,2)
  const nsw=await report(id(2));assert.equal(nsw.length,1);assert.equal(nsw[0].state,'NSW');assert.equal(nsw[0].confirmedPaidCents,17000);assert.equal(nsw[0].pendingCents,3000)
  assert.equal(nsw[0].openingPaidCents,5000);assert.equal(nsw[0].instalments.length,2)
  for(const actor of [id(3),id(4),id(999)])await assert.rejects(report(actor),/access required/)
  const claim=(n,hash,status)=>db.query('INSERT INTO cleaner_payment_plan_statements(id,cleaner_id,sent_by_staff_id,as_of,report_hash,recipient,payload_snapshot,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8)',[id(n),id(10),id(1),'2026-12-09',hash.repeat(64),'cleaner@example.test',JSON.stringify({html:'Synthetic statement'}),status])
  await claim(80,'a','sending')
  await assert.rejects(claim(81,'b','sending'),/duplicate key/)
  await db.query("UPDATE cleaner_payment_plan_statements SET status='sent' WHERE id=$1",[id(80)])
  await assert.rejects(claim(82,'a','sending'),/duplicate key/)
  await claim(83,'b','review_required')
  await assert.rejects(claim(84,'c','sending'),/duplicate key/)
  await assert.rejects(db.query('DELETE FROM cleaner_payment_plan_statements'),/permission denied/)
  await db.exec('RESET ROLE')
  assert.deepEqual(await snapshots(),before)
  console.log('Payment-plan SQL: read-only report, exact preservation, roles/state scope, cleared-only totals, RLS and durable duplicate prevention passed.')
} finally { await db.close() }
