import * as ics from '../src/lib/ics.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import vm from 'node:vm'
import * as ts from 'typescript'
const require = createRequire(import.meta.url)
const source = ts.transpileModule(readFileSync(new URL('../src/lib/email.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
const calendar = {}
vm.runInNewContext(ts.transpileModule(readFileSync(new URL('../src/lib/calendarInvite.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText, { exports: calendar, require: name => name === '@/lib/ics' ? ics : {} })
const registry = { blocked: new Set(), lookups: [], unavailable: false }
const policy = {}
const policySource = ts.transpileModule(readFileSync(new URL('../src/lib/emailRecipientPolicy.ts', import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText
vm.runInNewContext(policySource, { exports: policy, require: name => name !== './supabase' ? {} : { getAdminSupabase: () => ({ from(table) {
  assert.equal(table, 'cleaner_do_not_deal')
  return { select(columns) {
    assert.equal(columns, 'id')
    return { in(field, addresses) {
      assert.equal(field, 'email_normalized')
      registry.lookups.push([...addresses])
      return { async limit(limit) {
        assert.equal(limit, 1)
        return registry.unavailable ? { error: { message: 'PRIVATE REGISTRY ERROR' } }
          : { data: addresses.some(address => registry.blocked.has(address)) ? [{ id: 'matched' }] : [] }
      } }
    } }
  } }
} }) } })
const email = {}
vm.runInNewContext(source, {
  exports: email,
  require: name => name === './emailRecipientPolicy' ? policy : name === 'resend' ? require('resend') : name === './siteUrl' ? { getSiteUrl: () => 'https://example.test' } : name === './inspectionSms' ? { bookingSmsSnapshot: () => ({}), recordInspectionEmailSms: async () => {} } : name === './calendarInvite' ? calendar : name === './availability' ? { getAvailabilityConfig: async () => ({}), getAvailabilityAssignee: (_, id) => ({ email: `${id}@example.test` }) } : name === '@/lib/htmlEscape' ? { escapeHtml: value => String(value ?? '') } : {},
  Buffer, Headers,
  process: { env: { RESEND_API_KEY: 're_synthetic_test_key' } }, console,
})
test('both email helpers send reply-to through the installed SDK using the provider field name', async () => {
  const saved = globalThis.fetch
  try {
    for (const send of [email.sendEmailOrThrow, email.sendEmailWithResult]) {
      let sent
      globalThis.fetch = async (url, options) => {
        assert.equal(String(url), 'https://api.resend.com/emails')
        sent = JSON.parse(options.body)
        return new Response(JSON.stringify({ id: 'test-provider-id' }), { headers: { 'Content-Type': 'application/json' } })
      }
      const input = { from: 'quotes@example.test', to: 'cleaner@example.test', cc: 'agent@example.test', replyTo: 'agent@example.test', subject: 'Test', html: '<p>Test</p>', attachments: [{ filename: 'invite.ics', content: 'test' }] }
      assert.equal((await send(input)).id, 'test-provider-id')
      assert.equal(sent.reply_to, 'agent@example.test')
      assert.equal('replyTo' in sent, false)
      assert.equal(sent.cc, input.cc)
      assert.deepEqual(sent.attachments, input.attachments)
      assert.equal(input.replyTo, 'agent@example.test')
    }
  } finally { globalThis.fetch = saved }
})
test('explicit provider reply-to takes precedence without changing other headers', async () => {
  const saved = globalThis.fetch
  try {
    let sent
    globalThis.fetch = async (_, options) => { sent = JSON.parse(options.body); return new Response('{"id":"test"}', { headers: { 'Content-Type': 'application/json' } }) }
    await email.sendEmailOrThrow({ to: 'client@example.test', replyTo: 'legacy@example.test', reply_to: ['explicit@example.test'], headers: { 'X-Test': 'yes' } })
    assert.deepEqual(sent.reply_to, ['explicit@example.test'])
    assert.deepEqual(sent.headers, { 'X-Test': 'yes' })
  } finally { globalThis.fetch = saved }
})
test('provider rejection retains the definitive-rejection error used by send reconciliation', async () => {
  const saved = globalThis.fetch
  try {
    globalThis.fetch = async () => new Response('{"message":"Rejected test","name":"validation_error"}', { status: 422, headers: { 'Content-Type': 'application/json' } })
    await assert.rejects(email.sendEmailOrThrow({ to: 'client@example.test', replyTo: 'agent@example.test' }), error => error instanceof email.EmailProviderRejectedError && error.outcome === 'provider_rejected')
  } finally { globalThis.fetch = saved }
})

test('the same exact normalized registry block applies to every delivery recipient and every attempt', async () => {
  const saved = globalThis.fetch
  let sends = 0
  globalThis.fetch = async () => { sends++; return new Response('{"id":"allowed"}', { headers: { 'Content-Type': 'application/json' } }) }
  const payload = { to: 'allowed@example.test', cc: ['helper@example.test'], bcc: 'allowed@example.test', replyTo: 'blocked@example.test' }
  registry.blocked.add('blocked@example.test')
  const expectNotSent = (error) => error instanceof email.EmailProviderRejectedError && error.outcome === 'not_sent'
    && error.providerErrorName === undefined && error.message === 'The email could not be sent.'
  try {
    for (const field of ['to', 'cc', 'bcc']) {
      await assert.rejects(email.sendEmailOrThrow({ ...payload, [field]: ['allowed@example.test', ' "Example, Cleaner" < BLOCKED@Example.Test > '] }), expectNotSent)
      assert.ok(registry.lookups.at(-1).includes('blocked@example.test'))
    }
    assert.equal(sends, 0)
    assert.equal((await email.sendEmailOrThrow(payload)).id, 'allowed')
    assert.deepEqual(registry.lookups.at(-1), ['allowed@example.test', 'helper@example.test'])
    registry.blocked.add('helper@example.test')
    await assert.rejects(email.sendEmailOrThrow(payload), expectNotSent)
    assert.equal(sends, 1)
  } finally { globalThis.fetch = saved; registry.blocked.clear() }
})

test('ambiguous mailboxes and a failed registry check never reach the provider', async () => {
  const saved = globalThis.fetch
  let sends = 0
  globalThis.fetch = async () => { sends++; throw Error('unexpected provider request') }
  try {
    for (const to of ['allowed@example.test, Blocked <blocked@example.test>', 'allowed@example.test\r\nBcc: blocked@example.test', '"blocked"@example.test']) {
      await assert.rejects(email.sendEmailOrThrow({ to }), error => error.outcome === 'not_sent')
    }
    registry.unavailable = true
    await assert.rejects(email.sendEmailOrThrow({ to: 'allowed@example.test' }), error => error.outcome === 'not_sent' && !/PRIVATE|@/.test(error.message))
    assert.equal(sends, 0)
  } finally { globalThis.fetch = saved; registry.unavailable = false }
})

test('booking email attachment survives provider Base64 decoding with correct calendar time and type', async () => {
  const saved = globalThis.fetch
  const sent = []
  try {
    globalThis.fetch = async (_, options) => { sent.push(JSON.parse(options.body)); return new Response('{"id":"test"}', { headers: { 'Content-Type': 'application/json' } }) }
    await email.sendBookingConfirmationEmail('BK-TEST-ENCODING', {
      city: 'sydney', businessName: 'Test Company', contactName: 'Test Contact', email: 'test@example.test', phone: '0400000000',
      address: 'Test address', suburb: 'Alexandria', postcode: '2015', frequency: '2x_week', timePreference: 'business_hours',
      preferredStartDate: '2026-10-20', preferredInspectionStartTime: '11:00', preferredInspectionEndTime: '11:10',
      notes: 'TEST ONLY',
    })
    const attachment = sent[0].attachments[0]
    const decoded = Buffer.from(attachment.content, 'base64').toString('utf8')
    assert.equal(attachment.filename, 'BK-TEST-ENCODING.ics')
    assert.equal(attachment.content_type, 'text/calendar')
    assert.equal('contentType' in attachment, false)
    assert.ok(decoded.startsWith('BEGIN:VCALENDAR\r\n'))
    assert.ok(decoded.endsWith('END:VCALENDAR\r\n'))
    assert.match(decoded, /Booking reference: BK-TEST-ENCODING/)
    assert.match(decoded, /DTSTART:20261020T000000Z/)
    assert.match(decoded, /DTEND:20261020T001000Z/)
    assert.equal(sent.length, 2)
    assert.doesNotMatch(decoded, /TEST ONLY|Notes:/)
    assert.doesNotMatch(sent[0].html, /TEST ONLY|Internal appointment notes/)
    assert.match(sent[1].html, /Internal appointment notes:<\/strong><br>TEST ONLY/)
    assert.match(sent[0].subject, /Site Inspection Request Received/)
    assert.match(sent[0].html, /Our team reviews your inspection request/)
    assert.match(sent[0].html, /calendar invite is provisional until we confirm it/)
    assert.doesNotMatch(sent[0].html, /Your site inspection is confirmed|Confirmed inspection date/)
    assert.match(decoded.replace(/\r\n[ \t]/g, ''), /This is a provisional inspection appointment/)
  } finally { globalThis.fetch = saved }
})

for (const inspectionBookingSource of ['crm_manual', 'partner']) {
  test(`${inspectionBookingSource} confirmation explains the visit and emailed quote in both email and calendar`, async () => {
    const saved = globalThis.fetch
    const sent = []
    try {
      globalThis.fetch = async (_, options) => { sent.push(JSON.parse(options.body)); return new Response('{"id":"test"}', { headers: { 'Content-Type': 'application/json' } }) }
      await email.sendBookingConfirmationEmail('BK-CONFIRMED', {
        city: 'sydney', businessName: 'Example Company', contactName: 'Casey', email: 'client@example.test', phone: '0400000000',
        address: '10 Example Street', suburb: 'Sydney', postcode: '2000', frequency: 'weekly', timePreference: 'after_hours',
        preferredStartDate: '2026-12-03', preferredInspectionStartTime: '14:00', preferredInspectionEndTime: '15:00',
        preferredInspectionSlotLabel: 'Thursday 3 December 2026, 2:00 pm-3:00 pm', preferredInspectionAssigneeId: 'assigned-agent',
        inspectionBookingSource, notes: 'PRIVATE STAFF NOTE',
      })
      assert.equal(sent.length, 2)
      const client = sent[0]
      const invitation = Buffer.from(client.attachments[0].content, 'base64').toString('utf8').replace(/\r\n[ \t]/g, '').replace(/\\,/g, ',')
      assert.match(client.subject, /Site Inspection Confirmed/)
      assert.equal(client.to, 'client@example.test')
      assert.equal(client.reply_to, 'assigned-agent@example.test')
      assert.match(client.html, /Appointment details/)
      assert.match(client.html, /Confirmed inspection date: 2026-12-03/)
      assert.match(client.html, /Confirmed inspection time: Thursday 3 December 2026, 2:00 pm-3:00 pm/)
      for (const content of [client.html, invitation]) {
        assert.match(content, /A member of the Secure Cleaning team will attend your premises/)
        assert.match(content, /After the visit, we will prepare your quote and scope of works and email them to you for review/)
        assert.doesNotMatch(content, /Our team reviews your inspection request|A site inspection is arranged|provisional|PRIVATE STAFF NOTE/)
      }
      assert.doesNotMatch(client.html, /Preferred inspection date|Inspection Request Reference/)
      assert.match(client.html, /reply to this email if you need to change the appointment/)
      assert.match(invitation, /UID:bk-confirmed@securecleaning\.com\.au/)
      assert.match(invitation, /DTSTART:20261203T030000Z/)
      assert.match(invitation, /DTEND:20261203T040000Z/)
      assert.match(invitation, /STATUS:CONFIRMED/)
      assert.match(sent[1].html, /PRIVATE STAFF NOTE/)
      assert.deepEqual(sent[1].to, ['info@securecleaning.com.au', 'assigned-agent@example.test'])
    } finally { globalThis.fetch = saved }
  })
}


test('SDK network failures are uncertain rather than definitive rejections', async () => {
  const saved = globalThis.fetch
  try {
    globalThis.fetch = async () => { throw new Error('synthetic timeout') }
    await assert.rejects(email.sendEmailOrThrow({to:'test@example.test'}), error => !(error instanceof email.EmailProviderRejectedError) && /uncertain/.test(error.message))
  } finally { globalThis.fetch = saved }
})

test('idempotency transport header preserves auth and stays out of email headers', async () => {
  const saved = globalThis.fetch
  try {
    globalThis.fetch = async (_, options) => {
      const headers = new Headers(options.headers)
      assert.equal(headers.get('Authorization'), 'Bearer re_synthetic_test_key')
      assert.equal(headers.get('Idempotency-Key'), 'cleaner-email/reserved-id')
      assert.equal(JSON.parse(options.body).headers, undefined)
      return new Response('{"id":"test"}', { headers: { 'Content-Type': 'application/json' } })
    }
    await email.sendEmailOrThrow({ to: 'test@example.test' }, { idempotencyKey: 'cleaner-email/reserved-id' })
  } finally { globalThis.fetch = saved }
})
