import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import vm from 'node:vm'
import { NextRequest, NextResponse } from 'next/server'
import ts from 'typescript'

process.env.NEXT_PUBLIC_SUPABASE_URL ??= 'https://example.supabase.co'
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= 'test-anon-key'
const { rejectCrossOriginMutation, rejectLargePayload } = await import('../src/lib/abuseProtection.ts')

const endpoint = 'https://example.test/api/admin/cleaners/do-not-deal'
const cleanerId = '9bb24bfb-00f1-4403-9091-c093bcfae783'
const ownerId = '389301ba-b319-45fb-8d02-18abb140327a'
function compile(path) {
  return ts.transpileModule(readFileSync(new URL(path, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
}
const compiled = compile('../src/app/api/admin/cleaners/do-not-deal/route.ts')
const compiledAuth = compile('../src/lib/cleanerAdminAuth.ts')

function load(code, mocks) {
  const exports = {}
  vm.runInNewContext(code, { exports, require(name) { assert.ok(mocks[name], `Unexpected dependency ${name}`); return mocks[name] } })
  return exports
}

function route({ role = 'owner', authenticated = true, rpcResult = { data: true }, listError = null } = {}) {
  const calls = []
  const formerCleaner = { id: 'former-cleaner', cleaner_id: null, cleaner_display_name: 'Former cleaner', email_normalized: 'former@example.test', reason: 'Private owner note', created_at: '2026-12-08' }
  const db = {
    from(table) {
      calls.push(['from', table])
      const query = {
        select(columns, options) { calls.push(['select', columns, options]); return query },
        order() { return query },
        async range(start, end) { calls.push(['range', start, end]); return { data: [formerCleaner], count: 26, error: listError } },
      }
      return query
    },
    async rpc(name, params) { calls.push(['rpc', name, params]); return rpcResult },
  }
  const auth = load(compiledAuth, {
    '@/lib/adminAuth': {
      getAdminSessionIdentityFromRequest: async () => authenticated ? { id: ownerId, role } : null,
      hasAdminRole: (actual, required) => { assert.equal(required, 'owner'); return actual === 'owner' },
    },
  })
  const exports = load(compiled, {
    'next/server': { NextResponse },
    '@/lib/cleanerAdminAuth': auth,
    '@/lib/abuseProtection': { rejectCrossOriginMutation, rejectLargePayload },
    '@/lib/supabase': { getAdminSupabase: () => db },
  })
  return { ...exports, calls, formerCleaner }
}

function addRequest(body, origin) {
  return new NextRequest(endpoint, { method: 'POST', headers: origin ? { origin } : {}, body: JSON.stringify(body) })
}

test('only a current owner can read the private registry or add a cleaner', async () => {
  for (const auth of [{ authenticated: false }, ...['manager', 'staff', 'agent', 'viewer'].map((role) => ({ role }))]) {
    const { GET, POST, calls } = route(auth)
    const read = await GET(new NextRequest(endpoint))
    const write = await POST(addRequest({ cleanerId, reason: 'Private owner note' }))
    const status = auth.authenticated === false ? 401 : 403
    assert.equal(read.status, status)
    assert.equal(write.status, status)
    assert.equal(read.headers.get('cache-control'), 'no-store')
    assert.doesNotMatch(await read.text(), /Private owner note|Former cleaner/)
    assert.deepEqual(calls, [])
  }
})

test('owner list includes former cleaner snapshots alongside live records without a profile join', async () => {
  const { GET, calls, formerCleaner } = route()
  const response = await GET(new NextRequest(`${endpoint}?page=2`))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await response.json(), { entries: [formerCleaner], pageCount: 2 })
  assert.deepEqual(calls[0], ['from', 'cleaner_do_not_deal'])
  assert.doesNotMatch(calls[1][1], /phones_normalized|created_by_staff_id|!inner/)
  assert.deepEqual(calls[2], ['range', 25, 49])
})

test('owner add uses current actor and existing cleaner ID, with safe idempotent responses', async () => {
  for (const added of [true, false]) {
    const { POST, calls } = route({ rpcResult: { data: added } })
    const response = await POST(addRequest({ cleanerId, reason: '  Private owner note  ', actorId: 'forged', email: 'untrusted@example.test' }))
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { added })
    assert.equal(JSON.stringify(calls), JSON.stringify([['rpc', 'add_cleaner_do_not_deal', { p_cleaner_id: cleanerId, p_actor_id: ownerId, p_reason: 'Private owner note' }]]))
  }
})

test('owner route rejects invalid, cross-origin and oversized requests before accessing the registry', async () => {
  const { GET, POST, calls } = route()
  assert.equal((await GET(new NextRequest(`${endpoint}?page=0`))).status, 400)
  for (const payload of [{ cleanerId: 'wrong', reason: 'Private owner note' }, { cleanerId, reason: '   ' }, { cleanerId, reason: 'a'.repeat(501) }]) {
    assert.equal((await POST(addRequest(payload))).status, 400)
  }
  assert.equal((await POST(addRequest({ cleanerId, reason: 'Private owner note' }, 'https://untrusted.test'))).status, 403)
  assert.equal((await POST(addRequest({ cleanerId, reason: 'a'.repeat(9000) }))).status, 413)
  assert.deepEqual(calls, [])
})

test('database errors never expose private reasons or raw SQL details', async () => {
  for (const [code, status] of [['42501', 403], ['P0002', 404], ['23514', 400], ['42P01', 500]]) {
    const { POST } = route({ rpcResult: { error: { code, message: 'Raw database error containing a private note' } } })
    const response = await POST(addRequest({ cleanerId, reason: 'Private owner note' }))
    assert.equal(response.status, status)
    assert.doesNotMatch(await response.text(), /Raw database|Private owner note/)
  }
})
