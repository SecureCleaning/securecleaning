// Run after the production build. Synthetic records only, no external network.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
const { build } = await import(pathToFileURL(process.env.ESBUILD_MODULE).href)
const { chromium } = await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href)
const css = readdirSync('.next/static/css').filter(name => name.endsWith('.css'))
  .map(name => readFileSync('.next/static/css/' + name, 'utf8')).join('\n')
const bundle = await build({
  stdin: {
    contents: `import { createRoot } from 'react-dom/client'
      import InvoiceDirectory from './src/components/admin/InvoiceDirectory'
      createRoot(document.getElementById('root')).render(<InvoiceDirectory assigneeId={location.pathname === '/agent' ? 'vic' : ''} />)`,
    resolveDir: process.cwd(), loader: 'tsx',
  },
  bundle: true, write: false, jsx: 'automatic', platform: 'browser',
  plugins: [{ name: 'links', setup(b) {
    b.onResolve({ filter: /^next\/link$/ }, () => ({ path: 'link', namespace: 'test' }))
    b.onLoad({ filter: /.*/, namespace: 'test' }, () => ({
      contents: 'export default function Link(props){return <a {...props} />}',
      loader: 'jsx', resolveDir: process.cwd(),
    }))
  } }],
})

const base = {
  id: 'a', saleId: 'sale-a', saleCode: 'PS-2026-001001', invoiceNumber: 'SCINV-2026-001001',
  purchaser: 'Example Cleaning Services', clientName: 'Riverside Medical Centre', suburb: 'Brunswick',
  totalCents: 440000, paidCents: 50000, pendingCents: 0, status: 'part_paid', dueOn: '2026-12-21',
}
const review = {
  ...base, id: 'b', saleId: 'sale-b', saleCode: 'PS-2026-001002', invoiceNumber: 'SCINV-2026-001002',
  clientName: 'Garden Street Early Learning Centre', suburb: 'South Melbourne', pendingCents: 125000,
}
const paid = {
  ...base, id: 'c', saleId: 'sale-c', saleCode: 'PS-2026-001003', invoiceNumber: 'SCINV-2026-001003',
  purchaser: 'Sample Facility Care', clientName: 'Example Office', suburb: 'Richmond', status: 'paid',
  totalCents: 60000, paidCents: 60000, dueOn: null,
}
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' })
try {
  const page = await browser.newPage()
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', err => errors.push(err.message))
  await page.route('**/*', async route => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.origin !== 'https://invoice.test' || request.method() !== 'GET') return route.abort()
    if (url.pathname === '/app.js') return route.fulfill({ contentType: 'text/javascript', body: bundle.outputFiles[0].text })
    if (url.pathname === '/api/admin/invoices') {
      const invoices = [base, review, paid].filter(i => url.searchParams.get('status') !== 'pending' || i.pendingCents > 0)
      return route.fulfill({ json: { invoices, hasMore: false, assigneeId: page.url().endsWith('/agent') ? 'vic' : null } })
    }
    return route.fulfill({ contentType: 'text/html', body: `<!doctype html><html><head><style>${css}</style></head>
      <body class="bg-gray-50"><main id="root" class="mx-auto max-w-7xl p-4 sm:p-8"></main><script src="/app.js"></script></body></html>` })
  })
  await page.goto('https://invoice.test/')
  const rows = page.getByRole('listitem')
  const highlighted = rows.filter({ hasText: review.clientName })
  await highlighted.getByText('$1,250.00 awaiting confirmation').waitFor()
  assert.equal(await rows.count(), 3)
  assert.equal(await page.locator('li.bg-orange-50').count(), 1)
  assert.match(await highlighted.innerText(), /South Melbourne/)
  assert.match(await highlighted.innerText(), /\$3,900\.00 outstanding/)
  assert.match(await highlighted.innerText(), /Paid \$500\.00/)
  assert.equal(await highlighted.getByRole('link').getAttribute('href'), '/admin/sales?sale=sale-b&invoice=b&tab=invoices')
  for (const width of [1280, 1024, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 820 })
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    assert.equal(await highlighted.evaluate(el => getComputedStyle(el).backgroundColor), 'rgb(255, 247, 237)')
    assert.equal(await page.getByText('Invoice / purchaser', { exact: true }).isVisible(), width >= 1024)
    if (process.env.INVOICE_PREVIEW_DIR) await page.locator('main').screenshot({ path: `${process.env.INVOICE_PREVIEW_DIR}/invoices-${width}.png` })
  }
  await page.getByLabel('Status').selectOption('pending')
  await rows.filter({ hasText: paid.clientName }).waitFor({ state: 'hidden' })
  await highlighted.waitFor()
  assert.equal(await rows.count(), 1)
  review.pendingCents = 0
  review.paidCents = 175000
  await page.getByRole('button', { name: 'Refresh' }).click()
  await page.getByText('No payments are awaiting confirmation.').waitFor()
  await page.getByLabel('Status').selectOption('all')
  await highlighted.getByText('$2,650.00 outstanding').waitFor()
  assert.equal(await page.locator('li.bg-orange-50').count(), 0)
  await page.goto('https://invoice.test/agent')
  assert.equal(await highlighted.getByRole('link').getAttribute('href'), '/availability/sales/vic?sale=sale-b&invoice=b&tab=invoices')
  assert.deepEqual(errors, [])
  console.log('PASS: pending display, invoice links, filter, refresh after clearance, and desktop, tablet and phone layouts.')
} finally {
  await browser.close()
}
