import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

const { PGlite } = await import(process.env.PGLITE_MODULE || '@electric-sql/pglite')
const db = new PGlite()
const owner = '11111111-1111-4111-8111-111111111111'
const manager = '22222222-2222-4222-8222-222222222222'
const inactiveOwner = '33333333-3333-4333-8333-333333333333'
const blockedCleaner = '99999999-9999-4999-8999-999999999991'
const samePhoneCleaner = '99999999-9999-4999-8999-999999999992'
const otherCleaner = '99999999-9999-4999-8999-999999999993'
const rollbackCleaner = '99999999-9999-4999-8999-999999999994'
const add = async (id, actor = owner, reason = 'Requested contact block') => (
  await db.query('SELECT public.add_cleaner_do_not_deal($1, $2, $3) AS added', [id, actor, reason])
).rows[0].added
const isBlocked = async (id, email, phone = null, alternatePhone = null) => (
  await db.query('SELECT public.is_cleaner_do_not_deal($1, $2, $3, $4) AS blocked', [id, email, phone, alternatePhone])
).rows[0].blocked
const insertCleaner = (email, phone = null, alternatePhone = null) => db.query(
  'INSERT INTO public.cleaners(email, phone, alternate_phone) VALUES ($1, $2, $3)', [email, phone, alternatePhone],
)

try {
  await db.exec(`
    CREATE ROLE anon;
    CREATE ROLE authenticated;
    CREATE ROLE service_role BYPASSRLS;
    CREATE TABLE public.admin_staff_accounts (id uuid PRIMARY KEY, role text NOT NULL, active boolean NOT NULL);
    CREATE TABLE public.cleaners (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(), contact_name text NOT NULL DEFAULT 'Fixture Contact',
      business_name text NOT NULL DEFAULT 'Fixture Cleaning', email text NOT NULL,
      phone text, alternate_phone text, notes text, status text NOT NULL DEFAULT 'lead'
    );
    CREATE UNIQUE INDEX idx_cleaners_email_unique ON public.cleaners(lower(email));
    CREATE TABLE public.crm_email_suppressions (
      email_normalized text PRIMARY KEY, reason text NOT NULL, blocks_all boolean NOT NULL DEFAULT false,
      source text NOT NULL, created_by_staff_id uuid REFERENCES public.admin_staff_accounts(id)
    );
    CREATE TABLE public.admin_audit_log (
      entity_type text NOT NULL, entity_ref text NOT NULL CHECK(entity_ref <> '${rollbackCleaner}'),
      action text NOT NULL, details jsonb NOT NULL
    );
    GRANT USAGE ON SCHEMA public TO service_role;
    GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
  `)
  await db.query("INSERT INTO public.admin_staff_accounts VALUES ($1, 'owner', true), ($2, 'manager', true), ($3, 'owner', false)", [owner, manager, inactiveOwner])
  await db.query(`
    INSERT INTO public.cleaners (id, email, phone, alternate_phone, notes, status) VALUES
    ($1, 'Blocked@Example.invalid', '0412 345 678', '(02) 5550 0100', 'Existing notes', 'rejected'),
    ($2, 'shared-phone@example.invalid', NULL, '+61 412 345 678', NULL, 'approved'),
    ($3, 'other@example.invalid', NULL, NULL, NULL, 'approved'),
    ($4, 'rollback@example.invalid', '0491 570 006', '0491 570 006', NULL, 'lead')`,
  [blockedCleaner, samePhoneCleaner, otherCleaner, rollbackCleaner])
  await db.query("INSERT INTO public.crm_email_suppressions VALUES ('blocked@example.invalid', 'unsubscribed', false, 'unsubscribe_link', $1)", [manager])
  const previousCleaners = (await db.query('SELECT * FROM public.cleaners ORDER BY id')).rows
  const migration = await readFile(new URL('../../supabase/migrations/20261209005127_cleaner_do_not_deal.sql', import.meta.url), 'utf8')
  await db.exec(migration)
  assert.deepEqual((await db.query('SELECT * FROM public.cleaners ORDER BY id')).rows, previousCleaners)
  assert.equal((await db.query("SELECT relrowsecurity FROM pg_class WHERE oid = 'public.cleaner_do_not_deal'::regclass")).rows[0].relrowsecurity, true)
  for (const role of ['anon', 'authenticated']) {
    await db.exec(`SET ROLE ${role}`)
    await assert.rejects(add(blockedCleaner), { code: '42501' })
    await assert.rejects(isBlocked(null, 'blocked@example.invalid'), { code: '42501' })
    await assert.rejects(db.query("SELECT public.get_cleaner_do_not_deal_import_conflicts('[]')"), { code: '42501' })
    await assert.rejects(db.query('SELECT * FROM public.cleaner_do_not_deal'), { code: '42501' })
    await db.exec('RESET ROLE')
  }

  await db.exec('SET ROLE service_role')
  await assert.rejects(add(blockedCleaner, manager), { code: '42501' })
  await assert.rejects(add(blockedCleaner, inactiveOwner), { code: '42501' })
  await assert.rejects(add(blockedCleaner, owner, ' '), { code: '23514' })
  await assert.rejects(add(blockedCleaner, owner, 'x'.repeat(501)), { code: '23514' })
  await assert.rejects(add('99999999-9999-4999-8999-999999999999'), { code: 'P0002' })
  assert.equal(await add(blockedCleaner, owner, '  Requested contact block  '), true)
  assert.equal(await add(blockedCleaner, owner, 'Repeated request'), false)
  const { rows: [entry] } = await db.query('SELECT * FROM public.cleaner_do_not_deal WHERE cleaner_id = $1', [blockedCleaner])
  assert.equal(entry.cleaner_display_name, 'Fixture Contact')
  assert.equal(entry.email_normalized, 'blocked@example.invalid')
  assert.deepEqual(entry.phones_normalized, ['0255500100', '0412345678'])
  assert.equal(entry.reason, 'Requested contact block')
  assert.equal(entry.created_by_staff_id, owner)
  assert.deepEqual((await db.query('SELECT * FROM public.cleaners ORDER BY id')).rows, previousCleaners)
  assert.deepEqual((await db.query('SELECT * FROM public.crm_email_suppressions')).rows, [{
    email_normalized: 'blocked@example.invalid', reason: 'unsubscribed', blocks_all: true,
    source: 'unsubscribe_link', created_by_staff_id: manager,
  }])
  const audit = (await db.query('SELECT * FROM public.admin_audit_log')).rows
  assert.deepEqual(audit, [{ entity_type: 'cleaner', entity_ref: blockedCleaner, action: 'cleaner.do_not_deal.added', details: { actorId: owner, entryId: entry.id } }])

  assert.equal(await isBlocked(blockedCleaner, null), true)
  assert.equal(await isBlocked(null, ' blocked@EXAMPLE.invalid '), true)
  assert.equal(await isBlocked(null, null, null, '+61 (0) 412 345 678'), true)
  assert.equal(await isBlocked(null, null, '0061 2 5550 0100'), true)
  assert.equal(await isBlocked(null, null, '0011 61 2 5550 0100'), true)
  assert.equal(await isBlocked(null, null, '0412 345 679'), false)
  assert.equal(await isBlocked(null, 'different@example.invalid', '???', ' '), false)
  assert.equal(await isBlocked(null, null), false)

  const { rows: [conflicts] } = await db.query('SELECT public.get_cleaner_do_not_deal_import_conflicts($1) AS rows', [JSON.stringify([
    { row_number: 9, cleaner_id: blockedCleaner, email: 'changed@example.invalid' },
    { row_number: 8, email: 'shared-email@example.invalid', alternate_phone: '61 412 345 678' },
    { row_number: 8, email: 'BLOCKED@example.invalid' },
    { row_number: 4, email: 'blocked@example.invalid' },
    { row_number: 7, email: 'other@example.invalid', phone: '0412345679' },
  ])])
  assert.deepEqual(conflicts.rows, [4, 8, 9])

  const guardError = { code: '23514', message: 'Cleaner is on the Do Not Deal list.' }
  await assert.rejects(insertCleaner(' blocked@EXAMPLE.invalid '), guardError)
  await assert.rejects(insertCleaner('new-primary@example.invalid', '+61 412 345 678'), guardError)
  await assert.rejects(insertCleaner('new-alt@example.invalid', null, '0061 2 5550 0100'), guardError)
  await insertCleaner('unrelated@example.invalid', '0412 345 679')
  await assert.rejects(db.query("UPDATE public.cleaners SET phone = '02 5550 0100' WHERE id = $1", [otherCleaner]), guardError)
  await assert.rejects(db.query("UPDATE public.cleaners SET email = 'changed@example.invalid' WHERE id = $1", [blockedCleaner]), guardError)
  await assert.rejects(db.query('UPDATE public.cleaners SET alternate_phone = NULL WHERE id = $1', [samePhoneCleaner]), guardError)
  await db.query("UPDATE public.cleaners SET notes = 'Updated notes', status = 'paused', email = lower(email), phone = '+61 412 345 678' WHERE id = $1", [blockedCleaner])
  assert.equal((await db.query('SELECT notes FROM public.cleaners WHERE id = $1', [blockedCleaner])).rows[0].notes, 'Updated notes')

  // Enrollment has to be atomic even if a later operation fails.
  await assert.rejects(add(rollbackCleaner), /check constraint/)
  assert.equal(await isBlocked(rollbackCleaner, 'rollback@example.invalid'), false)
  assert.equal((await db.query("SELECT COUNT(*)::int AS count FROM public.crm_email_suppressions WHERE email_normalized = 'rollback@example.invalid'")).rows[0].count, 0)
  await db.exec('BEGIN')
  assert.equal(await add(otherCleaner), true)
  assert.equal((await db.query("SELECT reason, blocks_all, source FROM public.crm_email_suppressions WHERE email_normalized = 'other@example.invalid'")).rows[0].blocks_all, true)
  await db.exec('ROLLBACK')
  assert.equal(await isBlocked(otherCleaner, 'other@example.invalid'), false)

  await db.query('DELETE FROM public.cleaners WHERE id = $1', [blockedCleaner])
  assert.equal((await db.query('SELECT cleaner_id FROM public.cleaner_do_not_deal WHERE id = $1', [entry.id])).rows[0].cleaner_id, null)
  assert.equal(await isBlocked(null, 'blocked@example.invalid'), true)
  await assert.rejects(insertCleaner('different-address@example.invalid', '0412345678'), guardError)
  await db.exec('RESET ROLE')

  console.log('PASS: owner-only enrollment, exact identity and import matching, existing-record preservation, suppression provenance, atomicity, access controls and durable blocks.')
} finally {
  await db.close()
}
