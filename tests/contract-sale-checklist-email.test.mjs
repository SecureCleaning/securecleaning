import test from 'node:test'
import assert from 'node:assert/strict'
import { checklistFixture, draft, saleId } from './fixtures/checklist-email.mjs'
import { owner, staff } from './fixtures/induction.mjs'
import { buildContractSaleChecklistPdf } from '../src/lib/contractSaleChecklistPdf.ts'

const pdfText = p => Buffer.from(p.attachment.content, 'base64').toString('latin1')

test('paper fields round-trip on save, older editors preserve the new answers, and overlong notes do not get silently cut off', async () => {
  const f = checklistFixture()
  const save = checklist => f.sales.saveContractSaleChecklist(owner, { saleId, checklist })
  await save({ ...draft, clientInstructions: 'New instruction' })
  const { scopeReviewed, clientInstructions, ...old } = draft
  await save(old)
  const saved = f.data.contract_sale_site_checklists.checklist_data
  assert.equal(saved.scopeReviewed, scopeReviewed)
  assert.equal(saved.clientInstructions, 'New instruction')
  const paper = buildContractSaleChecklistPdf({ saleCode: 'PS-1', productCode: 'C001', checklist: saved }).toString('latin1')
  assert.match(paper, /\/Count 1\b/)
  assert.match(paper, /New instruction/)
  assert.match(paper, /Walked through/)
  await assert.rejects(save({ ...draft, notes: 'x'.repeat(5001) }), /too long/)
  f.data.contract_sale_site_checklists.status = 'uploaded'
  await assert.rejects(save(draft), /already archived/)
  assert.equal(f.sends.length, 0)
})

test('the saved completed PDF can be reviewed and sent before handover, without an inspection, deposit or signed agreement', async () => {
  const f = checklistFixture()
  f.data.contract_sale_inspections = null
  const p = await f.preview()
  assert.equal(p.to, draft.cleanerEmail)
  assert.equal(p.replyTo, staff.email)
  assert.match(p.html, /Completed site checklist/)
  assert.match(p.html, /Hi Casey,/)
  assert.doesNotMatch(p.html, /Site visit confirmed|SECRET ALARM|PRIVATE KEYHOLDER|STAFF ONLY|accounts@example/)
  assert.match(pdfText(p), /%PDF-1.4[^]*Completed copy[^]*Example Health[^]*Walked through[^]*Leave the reception[^]*Call the office/)
  assert.doesNotMatch(pdfText(p), /SECRET ALARM|PRIVATE KEYHOLDER|STAFF ONLY|HIDDEN|SCOPE OF WORKS/)
  assert.equal(f.sends.length + f.ledger.size + f.writes.length + f.audit.length, 0)
  const id = crypto.randomUUID()
  await f.send(p, { requestId: id })
  assert.equal(f.sends.length, 1)
  assert.equal(f.sends[0].to, draft.cleanerEmail)
  assert.equal(f.sends[0].cc, undefined)
  assert.equal(f.sends[0].bcc, undefined)
  assert.equal(f.sends[0].html, p.html)
  assert.equal(f.sends[0].attachments.length, 1)
  assert.equal(f.sends[0].attachments[0].content, p.attachment.content)
  assert.equal(f.ledger.get(id).attachments[0].content, p.attachment.content)
  assert.equal(f.ledger.get(id).status, 'sent')
  assert.equal(f.audit[0][2], 'contract_sale.cleaner_checklist_email.requested')
  assert.equal(f.deliveryKeys[0], `cleaner-checklist-${id}`)
  assert.equal(f.receipts.length + f.events.length + f.writes.length, 0)
  assert.equal(f.data.contract_product_sales.status, 'deposit_due')
})

test('long answers flow onto labelled continuation pages before the optional unabridged scope', async () => {
  const f = checklistFixture()
  const saved = f.data.contract_sale_site_checklists
  saved.status = 'uploaded'
  saved.checklist_data.accessInstructions = 'Use the rear entrance.\n'.repeat(75) + 'FINAL ACCESS DETAIL'
  saved.checklist_data.notes = 'Line\n'.repeat(161) + 'FINAL NOTE ' + 'W'.repeat(165) + ' END'
  f.scope.rooms[0].tasks.push('Task description '.repeat(40) + 'FINAL TASK')
  const opts = { includeSecurity: true, includeScope: true }
  const p = await f.preview(opts, owner)
  const pdf = pdfText(p)
  const printed = [...pdf.matchAll(/ Tm \((.*)\) Tj ET/g)].map(m => m[1].trim()).join(' ')
  assert.match(printed, /FINAL ACCESS DETAIL[^]*SECRET ALARM[^]*PRIVATE KEYHOLDER[^]*FINAL NOTE[^]*SCOPE OF WORKS[^]*Ground floor[^]*FINAL TASK/)
  assert.match(pdf, /Checklist page 3 of/)
  assert.equal(pdf.match(/\(Line\)/g)?.length, 161)
  assert.doesNotMatch(pdf, /HIDDEN|STAFF ONLY|W{75}/)
  await f.send(p, opts, owner)
  assert.equal(f.sends[0].attachments[0].content, p.attachment.content)
  await assert.rejects(checklistFixture('private').preview(opts), /Private scope/)
})

test('a stale preview, recipient substitution, cross-region actor and cancelled sale fail closed', async () => {
  for (const actor of [{ ...staff, role: 'viewer' }, { ...staff, productState: 'VIC' }]) {
    const f = checklistFixture()
    await assert.rejects(f.preview({}, actor), /not found/)
    await assert.rejects(f.send(await f.preview(), {}, actor), /not found/)
    assert.equal(f.sends.length, 0)
  }
  for (const mutate of [
    f => { f.data.contract_product_sales.status = 'cancelled' },
    f => { f.data.contract_sale_site_checklists = null },
    f => { f.data.contract_sale_site_checklists.updated_at = 'later' },
    f => { f.data.contract_sale_site_checklists.checklist_data.notes = 'Updated' },
    f => { f.data.cleaners.email = '' },
    f => { f.data.cleaners.email = 'other@example.test' },
    f => { f.data.contract_product_sales.cleaner_id = 'another' },
    f => { f.data.clients.email = draft.cleanerEmail },
    f => { f.scope.rooms[0].label = 'Changed' },
  ]) {
    const f = checklistFixture()
    const p = await f.preview({ includeScope: true })
    mutate(f)
    await assert.rejects(f.send(p, { includeScope: true }))
    assert.equal(f.sends.length + f.ledger.size, 0)
  }
  const f = checklistFixture(), p = await f.preview()
  for (const input of [{ to: 'other@example.test' }, { cc: 'other@example.test' }, { checklist: {} }, { attachment: {} },
    { includeScope: 'true' }, { includeScope: true }, { includeSecurity: true }, { fingerprint: null }, { requestId: 'bad' }]) {
    await assert.rejects(f.send(p, input))
  }
  await assert.rejects(f.send(p, {}, owner))
  assert.equal(f.sends.length + f.ledger.size, 0)
})

test('replay and two concurrent requests do not double-send, a reviewed resend is explicit even from another staff account', async () => {
  const f = checklistFixture()
  const p = await f.preview()
  const results = await Promise.allSettled([f.send(p), f.send(p)])
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  await assert.rejects(f.send(p), /history has changed/)
  const again = await f.preview({}, owner)
  assert.ok(again.lastSentAt)
  await assert.rejects(f.send(again, {}, owner), /history has changed/)
  assert.equal(f.sends.length, 1)
  await f.send(again, { resend: true }, owner)
  assert.equal(f.sends.length, 2)
})

test('an intervening accepted send before the pending row is claimed prevents duplicate delivery', async () => {
  const f = checklistFixture('just-sent')
  await assert.rejects(f.send(await f.preview()), /just sent/)
  assert.equal(f.sends.length, 0)
  assert.deepEqual([...f.ledger.values()].map(item => item.status), ['sent', 'failed'])
})

test('a rejected, unknown or unrecorded checklist delivery is never presented as sent', async () => {
  for (const failure of ['rejected', 'unknown', 'archive']) {
    const f = checklistFixture(failure)
    const p = await f.preview()
    await assert.rejects(f.send(p), /rejected|uncertain/)
    assert.equal([...f.ledger.values()][0].status, { rejected: 'failed', unknown: 'unknown', archive: 'pending' }[failure])
    if (failure !== 'rejected') await assert.rejects(f.send(p), /pending|uncertain/)
    assert.equal(f.sends.length, 1)
  }
})
