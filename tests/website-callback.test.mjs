import assert from 'node:assert/strict'
import * as crypto from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { isIP } from 'node:net'
import test from 'node:test'
import vm from 'node:vm'
import ts from 'typescript'
import * as boundedBody from '../src/lib/boundedBody.ts'
import * as requestPolicy from '../src/lib/callbackRequestPolicy.ts'
import * as crmLocation from '../src/lib/clientCrmLocation.ts'
import * as publicServiceOptions from '../src/lib/publicServiceOptions.ts'

const { NextRequest, NextResponse } = createRequire(import.meta.url)('next/server')

function loadModule(path, dependencies, globals = {}) {
  const code = ts.transpileModule(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  const exports = {}
  vm.runInNewContext(code, {
    exports,
    ...globals,
    require(name) {
      if (!Object.hasOwn(dependencies, name)) throw Error(`Unexpected dependency: ${name}`)
      return dependencies[name]
    },
  }, { filename: path })
  return exports
}

function phoneRequest(changes = {}) {
  return {
    requestId: 'AB234567-0000-4000-8000-000000000001', formStartedAt: Date.now() - 3000,
    website: '', originPage: 'quote', city: 'melbourne', suburb: 'Melbourne', postcode: '3000',
    premisesType: 'office', contactName: ' Fixture Customer ', email: ' Visitor@Example.invalid ',
    phone: '+61 (412) 345-678', preferredContact: 'phone', callbackWindow: 'morning',
    ...changes,
  }
}

function routeFixture({ limitedPolicy, limiterFailure = false, saveError = false, mailError = false } = {}) {
  const stored = new Map()
  const writes = []
  const limiterCalls = []
  const scheduled = []
  const sent = []
  const errors = []
  const database = {
    async rpc(name, args) {
      assert.equal(name, 'consume_public_rate_limit')
      limiterCalls.push(structuredClone(args))
      if (limiterFailure) return { data: null, error: new Error('Private limiter error') }
      return { data: { allowed: args.p_policy !== limitedPolicy, retry_after: 27 }, error: null }
    },
    from(table) {
      assert.equal(table, 'leads', 'a callback only writes an intake lead')
      return {
        upsert(row, options) {
          writes.push(table)
          assert.deepEqual(structuredClone(options), { onConflict: 'id', ignoreDuplicates: true })
          return { async select(fields) {
            assert.equal(fields, 'id')
            if (saveError) return { data: null, error: new Error('Private storage error') }
            if (stored.has(row.id)) return { data: [], error: null }
            stored.set(row.id, structuredClone(row))
            return { data: [{ id: row.id }], error: null }
          } }
        },
      }
    },
  }
  const supabase = { getAdminSupabase: () => database }
  const nextServer = { NextRequest, NextResponse, after: callback => scheduled.push(callback) }
  const globals = {
    URL,
    RangeError,
    process: { env: { ADMIN_EMAIL: ' team@example.invalid ', FROM_EMAIL: ' alerts@example.invalid ' } },
    console: { error: (...args) => errors.push(args) },
  }
  const abuseProtection = loadModule('src/lib/abuseProtection.ts', {
    '@/lib/boundedBody': boundedBody,
    '@/lib/supabase': supabase,
    'node:net': { isIP },
    'node:crypto': crypto,
    'next/server': nextServer,
  }, globals)
  const callbackRequests = loadModule('src/lib/callbackRequests.ts', {
    'server-only': {},
    'node:crypto': crypto,
    '@/lib/callbackRequestPolicy': requestPolicy,
    '@/lib/publicServiceOptions': publicServiceOptions,
    '@/lib/siteUrl': { getSiteUrl: () => 'https://securecleaning.example.invalid' },
    '@/lib/supabase': supabase,
    '@/lib/email': { async sendEmailOrThrow(payload, options) {
      sent.push(structuredClone({ payload, options }))
      if (mailError) throw new Error('Private mail error')
    } },
  }, globals)
  const { POST } = loadModule('src/app/api/contact/callback/route.ts', {
    'next/server': nextServer,
    '@/lib/abuseProtection': abuseProtection,
    '@/lib/callbackRequestPolicy': requestPolicy,
    '@/lib/callbackRequests': callbackRequests,
    '@/lib/clientCrmLocation': crmLocation,
  }, globals)
  const post = (body, origin = 'https://securecleaning.example.invalid') => POST(new NextRequest(
    'https://securecleaning.example.invalid/api/contact/callback',
    { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: typeof body === 'string' ? body : JSON.stringify(body) },
  ))
  return { post, stored, writes, limiterCalls, scheduled, sent, errors }
}

test('callback policy normalizes contact choices and rejects malformed or unsupported input', () => {
  const parsed = requestPolicy.parseCallbackRequest(phoneRequest())
  assert.equal(parsed.email, 'visitor@example.invalid')
  assert.equal(parsed.phone, '0412345678')
  assert.equal(parsed.contactName, 'Fixture Customer')
  assert.equal(parsed.callbackWindow, 'morning')

  const email = requestPolicy.parseCallbackRequest(phoneRequest({ preferredContact: 'email', phone: 'unused', callbackWindow: 'unused' }))
  assert.equal(email.phone, null)
  assert.equal(email.callbackWindow, null)
  for (const changes of [
    { requestId: 'not-a-request-id' }, { formStartedAt: undefined }, { originPage: 'admin' },
    { contactName: 'Name\nBreak' }, { email: 'visitor@example.invalid\nBcc: intruder@example.invalid' },
    { phone: 'not a phone' }, { callbackWindow: 'sunday' }, { premisesType: 'unsupported' },
    { city: 'perth' }, { postcode: '000' }, { injectedAssignment: 'staff-id' },
  ]) assert.equal(requestPolicy.parseCallbackRequest(phoneRequest(changes)), null, Object.keys(changes).join(','))
})

test('a saved callback gives a reference and notifies only staff once across normalized retries', async () => {
  const fixture = routeFixture()
  const response = await fixture.post(phoneRequest())
  assert.equal(response.status, 200)
  const confirmation = await response.json()
  assert.deepEqual(Object.keys(confirmation).sort(), ['reference', 'success'])
  assert.equal(confirmation.success, true)
  assert.match(confirmation.reference, /^CB-[A-F0-9]{12}$/)
  assert.deepEqual(fixture.writes, ['leads'])
  const [stored] = fixture.stored.values()
  assert.equal(stored.state, 'VIC')
  assert.equal(stored.source, 'website_callback')
  assert.equal(stored.contact_basis, 'enquiry')
  assert.equal(stored.source_reference, stored.id)
  assert.equal(stored.follow_up_status, 'new')
  assert.equal(stored.email, 'visitor@example.invalid')
  assert.equal(stored.phone, '0412345678')
  assert.match(stored.notes, /Preferred callback window/)
  assert.equal(fixture.scheduled.length, 1)
  assert.equal(fixture.sent.length, 0, 'the callback email waits until after the response')

  stored.follow_up_status = 'contacted'
  const retry = await fixture.post(phoneRequest({ requestId: 'ab234567-0000-4000-8000-000000000001', contactName: 'Fixture Customer', email: 'visitor@example.invalid', phone: '0412 345 678' }))
  assert.deepEqual(await retry.json(), confirmation)
  assert.equal(fixture.stored.size, 1)
  assert.equal(stored.follow_up_status, 'contacted', 'retry preserves staff follow-up')
  assert.equal(fixture.scheduled.length, 1)

  await fixture.scheduled.shift()()
  const [{ payload, options }] = fixture.sent
  assert.equal(fixture.sent.length, 1)
  assert.equal(payload.to, 'team@example.invalid')
  assert.equal(payload.from, 'alerts@example.invalid')
  assert.equal(payload.replyTo, 'visitor@example.invalid')
  assert.equal(payload.subject, `Website contact request ${confirmation.reference}`)
  assert.match(payload.text, /Overview > Leads/)
  assert.equal(options.idempotencyKey, `website-callback/${stored.id}`)
  for (const policy of ['website-callback:email:day', 'website-callback:phone:day']) {
    const identityCalls = fixture.limiterCalls.filter(args => args.p_policy === policy)
    assert.equal(identityCalls.length, 2)
    assert.equal(identityCalls[0].p_subject, identityCalls[1].p_subject)
    assert.match(identityCalls[0].p_subject, /^[a-f0-9]{24}$/)
  }
})

test('callback abuse and invalid locations never reach lead storage or staff email', async () => {
  const fixture = routeFixture()
  for (const [request, expected, origin] of [
    [phoneRequest(), 403, 'https://elsewhere.example.invalid'],
    ['x'.repeat(8193), 413],
    ['{', 400],
    [phoneRequest({ website: 'https://bot.example.invalid' }), 400],
    [phoneRequest({ formStartedAt: Date.now() }), 400],
    [phoneRequest({ city: 'sydney', postcode: '3000' }), 400],
    [phoneRequest({ city: 'perth' }), 400],
  ]) assert.equal((await fixture.post(request, origin)).status, expected)
  assert.deepEqual(fixture.writes, [])
  assert.deepEqual(fixture.scheduled, [])

  for (const limitedPolicy of ['website-callback:minute', 'website-callback:email:day']) {
    const limited = routeFixture({ limitedPolicy })
    const response = await limited.post(phoneRequest())
    assert.equal(response.status, 429)
    assert.equal(response.headers.get('retry-after'), '27')
    assert.deepEqual(limited.writes, [])
    assert.deepEqual(limited.scheduled, [])
  }
  const unavailable = routeFixture({ limiterFailure: true })
  assert.equal((await unavailable.post(phoneRequest())).status, 503)
  assert.deepEqual(unavailable.writes, [])
  assert.deepEqual(unavailable.scheduled, [])
})

test('callback confirmation requires storage and survives later staff delivery failure', async () => {
  const unwritten = routeFixture({ saveError: true })
  const response = await unwritten.post(phoneRequest())
  assert.equal(response.status, 503)
  const error = await response.json()
  assert.equal(error.success, false)
  assert.doesNotMatch(error.error, /Private storage error/)
  assert.equal(unwritten.stored.size, 0)
  assert.deepEqual(unwritten.scheduled, [])

  const saved = routeFixture({ mailError: true })
  const request = phoneRequest({ originPage: 'contact', city: 'sydney', suburb: 'Sydney', postcode: '2000', preferredContact: 'email' })
  assert.equal((await saved.post(request)).status, 200)
  await saved.scheduled.shift()()
  const [lead] = saved.stored.values()
  assert.equal(lead.state, 'NSW')
  assert.equal(lead.phone, null)
  assert.match(lead.notes, /Website entry point: Contact/)
  assert.doesNotMatch(lead.notes, /Preferred callback window/)
  assert.equal(saved.errors.length, 1)
  assert.equal(saved.sent.length, 1)
  assert.equal(saved.limiterCalls.some(args => args.p_policy === 'website-callback:phone:day'), false)
  assert.equal((await saved.post(request)).status, 200)
  assert.equal(saved.stored.size, 1)
  assert.deepEqual(saved.scheduled, [])
})
