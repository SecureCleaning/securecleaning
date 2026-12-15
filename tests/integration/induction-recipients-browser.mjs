// Local component and service only. No live server, credentials or provider calls.
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import postcss from 'postcss'
import tailwindcss from 'tailwindcss'
import { inductionFixture, owner, staff } from '../fixtures/induction.mjs'
import { checklistFixture, draft, saleId } from '../fixtures/checklist-email.mjs'

const { build } = await import(pathToFileURL(process.env.ESBUILD_MODULE).href)
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href)
const output = await build({
  stdin: { contents: `
    import {createRoot} from 'react-dom/client'
    import Panel from '@/components/admin/ContractSaleInspectionPanel'
    const root = createRoot(document.getElementById('root'))
    window.showPanel = (sale, role = 'agent') => root.render(<Panel key={role} sale={sale} product={null} template={window.template}
      actorRole={role} onRefresh={async () => { window.refreshed = true }} />)
  `, resolveDir: process.cwd(), loader: 'tsx' },
  bundle: true, write: false, outdir: 'out', jsx: 'automatic', platform: 'browser',
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [{ name: 'editor', setup(b) {
    b.onResolve({ filter: /^next\/dynamic$/ }, () => ({ path: 'dynamic', namespace: 'fixture' }))
    b.onLoad({ filter: /.*/, namespace: 'fixture' }, () => ({
      contents: "import Editor from '@/components/admin/RichEmailEditor'; export default () => Editor", resolveDir: process.cwd(),
    }))
  } }],
})
const css = (await postcss([tailwindcss({ content: ['src/components/admin/{ContractSaleInspectionPanel,ContractSaleChecklistEmail,RichEmailEditor,EmailMergeFieldPicker}.tsx', 'src/components/ActionToast.tsx'] })])
  .process('@tailwind base;@tailwind components;@tailwind utilities;', { from: undefined })).css
const html = `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}
  ${output.outputFiles.find(x => x.path.endsWith('.css'))?.text || ''}</style></head>
  <body style="font-family:Arial;background:#f8fafc;padding:12px;color:#101828"><div id="root"></div></body></html>`
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' })
try {
  for (const width of [1360, 390]) {
    let f = inductionFixture(), actor = staff
    const cf = checklistFixture()
    const errors = [], requests = []
    const page = await browser.newPage({ viewport: { width, height: 1000 } })
    page.setDefaultTimeout(9000)
    page.on('pageerror', e => errors.push(e.message))
    await page.route('**/*', async route => {
      const request = route.request()
      if (request.url() === 'https://induction.test/') return route.fulfill({ contentType: 'text/html', body: html })
      if (request.url() !== 'https://induction.test/api/admin/contract-sales') return route.abort()
      const body = request.postDataJSON()
      requests.push(body)
      if (body.action === 'inspection-checklist.save') return route.fulfill({ json: { result: await cf.sales.saveContractSaleChecklist(actor, body) } })
      if (body.action.startsWith('checklist-email.')) return route.fulfill({ json: { result: await cf.request(body, actor) } })
      if (body.action === 'inspection-confirmations.preview') return route.fulfill({ json: { result: await f.preview(body, actor) } })
      assert.equal(body.action, 'inspection.schedule')
      return route.fulfill({ json: { result: await f.schedule(body, actor) } })
    })
    await page.goto('https://induction.test/')
    await page.addScriptTag({ content: output.outputFiles.find(x => x.path.endsWith('.js')).text })
    const sale = {
      id: 'sale', invoices: [{ invoiceType: 'sale', paidCents: 50000, depositRequiredIncGstCents: 50000 }],
      agreement: { status: 'signed' }, siteAddress: 'Example Street', clientEmail: 'client@example.test', cleanerEmail: 'cleaner@example.test',
    }
    await page.evaluate(({ template, sale }) => { window.template = template; window.showPanel(sale) }, { template: f.template, sale })
    const panel = page.locator('section').filter({ hasText: '2. Confirm the appointment' })
    const both = panel.getByRole('radio', { name: 'Client and cleaner' })
    const only = panel.getByRole('radio', { name: 'Cleaner only' })
    const send = panel.getByRole('button', { name: 'Schedule & send to cleaner only' })
    const preview = panel.getByRole('button', { name: 'Preview cleaner confirmation' })
    assert.ok(await both.isChecked())
    await panel.locator('input[type=date]').fill('2099-01-12')
    await panel.getByRole('button', { name: 'Preview both confirmations' }).click()
    await panel.locator('iframe').nth(1).waitFor()
    const editorsFit = () => panel.locator('[contenteditable=true]').evaluateAll(nodes =>
      nodes.length > 0 && nodes.every(el => el.scrollWidth <= el.clientWidth + 1))
    assert.ok(await editorsFit(), 'Both email drafts wrap inside their editors')
    await only.check()
    assert.equal(await panel.locator('iframe').count(), 0)
    assert.equal(await panel.getByText('Client confirmation', { exact: true }).count(), 0)
    assert.ok(await send.isDisabled())
    await panel.locator('[data-rich-email-editor] [contenteditable=true]').first().waitFor()
    await preview.click()
    await panel.locator('iframe').waitFor()
    assert.equal(await panel.locator('iframe').count(), 1)
    assert.ok((await panel.innerText()).includes('cleaner@example.test'))
    assert.ok(!(await panel.innerText()).includes('client@example.test'))
    await panel.getByLabel('Subject').fill('Your induction at <<site_name>>')
    assert.ok(await send.isDisabled())
    await preview.click()
    await panel.locator('iframe').waitFor()
    await both.check()
    assert.ok(await panel.getByRole('button', { name: 'Schedule & send separate invites' }).isDisabled())
    await only.check()
    assert.equal(await panel.getByLabel('Subject').inputValue(), 'Your induction at <<site_name>>')
    await preview.click()
    await panel.locator('iframe').waitFor()
    assert.ok(await send.isEnabled())
    assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    await panel.frameLocator('iframe').getByText('Hi Casey,', { exact: true }).waitFor()
    await panel.screenshot({ path: `/tmp/sc-induction-${width}.png` })
    assert.ok(await editorsFit(), 'Cleaner-only draft wraps inside its editor')
    await send.click()
    await page.waitForFunction(() => window.refreshed)
    assert.deepEqual(f.sends.map(x => x.to), ['cleaner@example.test', staff.email])
    assert.equal(f.receipts.length, 0)
    assert.equal(requests.filter(x => x.action === 'inspection.schedule').length, 1)
    for (const request of requests.slice(1)) {
      assert.equal(request.recipientMode, 'cleaner_only')
      assert.ok(!Object.keys(request).some(key => key.startsWith('client')))
    }
    await page.evaluate(sale => window.showPanel({ ...sale, inspection: {
      startsAt: '2099-01-11T23:00:00Z', timeZone: 'Australia/Sydney', recipientMode: 'cleaner_only', calendarStatus: 'created',
      inviteStatus: 'sent', status: 'scheduled',
    } }), sale)
    await panel.getByText('Cleaner only · sent', { exact: false }).first().waitFor()
    assert.ok(await only.isChecked())
    assert.ok(await send.isDisabled())

    // Reproduce an issued invoice, no allocations, and an agreement sent but not signed.
    f = inductionFixture()
    f.data.contract_sale_payment_allocations = []
    f.data.contract_sale_agreements.status = 'sent'
    f.data.contract_product_sales.status = 'deposit_due'
    const earlySale = { ...sale, status: 'deposit_due', agreement: { status: 'sent' },
      invoices: [{ invoiceType: 'sale', status: 'issued', paidCents: 0, depositRequiredIncGstCents: 50000 }] }
    const override = panel.getByRole('checkbox', { name: /Admin override/ })
    await page.evaluate(record => { window.refreshed = false; window.showPanel(record) }, earlySale)
    await panel.getByText(/Only the owner can book early/).waitFor()
    await only.check()
    assert.equal(await override.count(), 0)
    assert.ok(await send.isDisabled())
    actor = owner
    await page.evaluate(record => window.showPanel(record, 'owner'), earlySale)
    await panel.getByText(/Select Cleaner only to book early/).waitFor()
    await only.check()
    await override.waitFor()
    await panel.locator('input[type=date]').fill('2099-01-12')
    assert.equal(await panel.locator('input[type=date]').inputValue(), '2099-01-12')
    assert.ok(!await override.isChecked())
    await preview.click()
    await panel.locator('iframe').waitFor()
    assert.ok(await send.isDisabled())
    await override.check()
    assert.equal(await panel.locator('iframe').count(), 0)
    await preview.click()
    await panel.locator('iframe').waitFor()
    assert.ok(await send.isEnabled())
    await both.check()
    assert.equal(await override.count(), 0)
    assert.ok(await panel.getByRole('button', { name: 'Schedule & send separate invites' }).isDisabled())
    await only.check()
    assert.ok(!await override.isChecked())
    await override.check()
    await preview.click()
    await panel.frameLocator('iframe').getByText('Hi Casey,', { exact: true }).waitFor()
    await panel.locator('input[type=time]').fill('12:30')
    assert.ok(await send.isDisabled())
    await preview.click()
    await panel.frameLocator('iframe').getByText('Hi Casey,', { exact: true }).waitFor()
    await panel.getByText(/Admin override active/).waitFor()
    assert.ok(await panel.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    await panel.screenshot({ path: `/tmp/sc-induction-override-${width}.png` })
    await send.click()
    await page.waitForFunction(() => window.refreshed)
    assert.ok(!await override.isChecked())
    assert.ok(await send.isDisabled())
    assert.equal(requests.at(-1).adminOverride, true)
    assert.equal(requests.at(-1).recipientMode, 'cleaner_only')
    assert.deepEqual(f.sends.map(x => x.to), ['cleaner@example.test', owner.email])
    assert.equal(f.receipts.length, 0)
    assert.equal(f.events.length, 1)
    assert.equal(f.events[0].startsAt.toISOString(), '2099-01-12T01:30:00.000Z')
    assert.equal(f.audit.at(-1)[3].adminOverride, true)
    assert.deepEqual(errors, [])
    console.log(`${width}px passed. Standard and early invitations reached the simulated cleaner and staff only. No client SMS.`)
    const showChecklist = async () => {
      const saved = cf.data.contract_sale_site_checklists
      const record = { ...earlySale, id: saleId, checklist: {
        id: saved.id, updatedAt: saved.updated_at, data: saved.checklist_data, status: 'draft', uploads: [],
      } }
      await page.evaluate(s => { window.refreshed = false; window.showPanel(s, 'owner') }, record)
    }
    await showChecklist()
    const checklist = page.locator('section').filter({ hasText: '3. New site checklist' })
    const notes = checklist.getByRole('textbox', { name: /Additional notes/ })
    const review = checklist.getByRole('button', { name: 'Email checklist to cleaner' })
    await checklist.getByRole('link', { name: 'Print checklist PDF' }).waitFor()
    assert.equal(await notes.inputValue(), draft.notes)
    const transcribed = 'Empty the bins before mopping.\nUse the rear entrance.'
    await notes.fill(transcribed)
    assert.ok(await review.isDisabled())
    assert.equal(await checklist.getByRole('link', { name: 'Print checklist PDF' }).count(), 0)
    await checklist.getByLabel(/Attach the full scope/).check()
    await checklist.getByRole('button', { name: 'Save checklist' }).click()
    await page.waitForFunction(() => window.refreshed)
    assert.equal(cf.data.contract_sale_site_checklists.checklist_data.notes, transcribed)
    await showChecklist()
    await checklist.getByRole('link', { name: 'Print checklist PDF' }).waitFor()
    assert.ok(!await checklist.getByLabel(/Include alarm/).isChecked())
    assert.ok(await checklist.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    await review.click()
    const dialog = page.getByRole('dialog')
    const sendPdf = dialog.getByRole('button', { name: 'Send PDF to cleaner' })
    await dialog.locator('iframe[title="Completed checklist PDF"]').waitFor()
    assert.match(await dialog.innerText(), /cleaner@example\.test/)
    assert.match(await dialog.innerText(), /Full scope attached/)
    assert.match(await dialog.getByRole('link').getAttribute('href'), /^blob:/)
    assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1))
    await dialog.getByRole('button', { name: 'Email message' }).click()
    await dialog.frameLocator('iframe[title="Checklist email message"]').getByText('Hi Casey,', { exact: true }).waitFor()
    await dialog.screenshot({ path: `/tmp/sc-checklist-review-${width}.png` })
    await dialog.getByRole('button', { name: 'Back to edit' }).click()
    assert.equal(cf.sends.length, 0)
    await review.click()
    await sendPdf.click()
    await checklist.getByText(/Checklist emailed to cleaner@example.test/).waitFor()
    assert.deepEqual(cf.sends.map(x => x.to), [draft.cleanerEmail])
    const printed = Buffer.from(cf.sends[0].attachments[0].content, 'base64').toString('latin1')
    assert.match(printed, /Use the rear entrance/)
    assert.match(printed, /Clean the front doors/)
    assert.ok(!printed.includes(draft.alarmSecurity))
    await review.click()
    await dialog.getByText(/already emailed/).waitFor()
    assert.ok(await sendPdf.isDisabled())
    await dialog.getByRole('checkbox').check()
    assert.ok(await sendPdf.isEnabled())
    await page.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(cf.sends.length, 1)
    assert.equal(cf.receipts.length, 0)
    assert.equal(cf.events.length, 0)
    assert.deepEqual(errors, [])
    console.log(`${width}px passed. Checklist transcription, save, scope, review, simulated delivery and resend guard.`)
    await page.close()
  }
} finally { await browser.close() }
