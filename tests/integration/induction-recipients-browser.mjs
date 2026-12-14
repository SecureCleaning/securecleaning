// Local component and service only. No live server, credentials or provider calls.
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import postcss from 'postcss'
import tailwindcss from 'tailwindcss'
import { inductionFixture, owner, staff } from '../fixtures/induction.mjs'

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
const css = (await postcss([tailwindcss({ content: ['src/components/admin/{ContractSaleInspectionPanel,RichEmailEditor,EmailMergeFieldPicker}.tsx', 'src/components/ActionToast.tsx'] })])
  .process('@tailwind base;@tailwind components;@tailwind utilities;', { from: undefined })).css
const html = `<!doctype html><html lang="en"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}
  ${output.outputFiles.find(x => x.path.endsWith('.css'))?.text || ''}</style></head>
  <body style="font-family:Arial;background:#f8fafc;padding:12px;color:#101828"><div id="root"></div></body></html>`
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' })
try {
  for (const width of [1360, 390]) {
    let f = inductionFixture(), actor = staff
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
    await page.close()
  }
} finally { await browser.close() }
