// Real broadcast workspace and renderer; fictional fixtures, isolated browser, all APIs mocked.
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import postcss from 'postcss'
import tailwindcss from 'tailwindcss'
import {fixture,actor} from '../fixtures/broadcast-offers.mjs'
const {build}=await import(pathToFileURL(process.env.ESBUILD_MODULE).href)
const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href)
const root=process.cwd(),errors=[],calls=[],f=fixture()
const output=await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';import App from '${root}/src/components/admin/ContractProductsWorkspace';createRoot(document.getElementById('root')).render(<App/>);`,resolveDir:root,loader:'tsx'},bundle:true,write:false,jsx:'automatic',platform:'browser',define:{'process.env.NODE_ENV':'"test"','process.env':'{}','process.env.NEXT_PUBLIC_SUPABASE_URL':'"https://example.supabase.test"','process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY':'"fixture-only"'},plugins:[{name:'fixture-components',setup(b){
 b.onResolve({filter:/^(next\/link|@\/components\/admin\/RichEmailComposer)$/},args=>({path:args.path,namespace:'fixture'}))
 b.onLoad({filter:/.*/,namespace:'fixture'},args=>({contents:args.path==='next/link'?"import React from 'react';export default function Link({children,...props}){return <a {...props}>{children}</a>}":"import React from 'react';export default function Editor({label,value,disabled,onChange}){return <label>{label}<textarea disabled={disabled} value={value.text} onChange={e=>onChange({text:e.target.value,html:'<p>'+e.target.value+'</p>',document:null})}/></label>}",loader:'jsx',resolveDir:root}))
}}]})
const css=(await postcss([tailwindcss({content:['src/components/admin/ContractProductsWorkspace.tsx','src/components/admin/BroadcastSpecialPrices.tsx','src/components/admin/AdminPageHeader.tsx','src/components/ActionToast.tsx','src/components/admin/EmailPreviewModal.tsx']})]).process('@tailwind base;@tailwind components;@tailwind utilities;',{from:undefined})).css
const server=createServer((req,res)=>{res.setHeader('Content-Type',req.url==='/app.js'?'text/javascript':'text/html');res.end(req.url==='/app.js'?output.outputFiles[0].text:`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body style="font-family:Arial;background:#f8fafc;padding:20px"><div id="root"></div><script src="/app.js"></script></body></html>`)})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin=`http://127.0.0.1:${server.address().port}`
const browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'})
const context=await browser.newContext({viewport:{width:1360,height:1000}});context.setDefaultTimeout(10000)
context.on('page',p=>p.on('pageerror',e=>{errors.push(e.message);console.error('Browser error:',e.message)}))
const products=f.products.map(p=>({...p,activity:[],interestCount:0,clientDisplayName:'Fictional Client',description:'',descriptionHtml:'',annualValueMethod:'manual',estimatedHoursPerVisit:'1',keyedJob:'unknown',pricingMethod:'manual',pricingNote:'',cleanerScopeSnapshot:{rooms:[]}}))
const data={products,broadcasts:[],templates:[],senders:[actor],actor:{...actor,state:'NSW'},jobsUrl:'https://example.test/jobs'}
await context.route('**/*',async route=>{
 const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort()
 if(!url.pathname.startsWith('/api/'))return route.continue()
 if(url.pathname.startsWith('/api/admin/contract-notes'))return route.fulfill({json:{notes:[]}})
 assert.equal(url.pathname,'/api/admin/contract-products')
 if(req.method()==='GET')return route.fulfill({json:data})
 const input=req.postDataJSON();calls.push(input)
 if(input.action==='broadcast.recipients')return route.fulfill({json:{result:await f.listEligibleContractProductBroadcastCleaners(actor,input)}})
 if(input.action==='broadcast.preview')return route.fulfill({json:{result:await f.previewContractProductBroadcast(actor,input)}})
 if(input.action==='broadcast.send')return route.fulfill({json:{result:await f.sendContractProductBroadcast(actor,input)}})
 if(input.action==='broadcast.status')return route.fulfill({json:{result:{inProgress:false,sentCount:0,failedCount:0}}})
 throw Error(`Unexpected action ${input.action}`)
})
try {
 const page=await context.newPage();await page.goto(origin)
 await page.getByRole('button',{name:'Broadcasts',exact:true}).click()
 const section=page.getByRole('region',{name:'Special pricing for this email'})
 await section.waitFor()
 const first=page.getByRole('checkbox',{name:'Special price for C001021',exact:true}),second=page.getByRole('checkbox',{name:'Special price for C001022',exact:true})
 const preview=page.getByRole('button',{name:'Preview email & confirm recipients',exact:true})
 await first.check();assert.equal(await preview.isDisabled(),true)
 const firstPrice=page.locator('#broadcast-offer-product-1')
 await firstPrice.fill('1750.50');await second.check();await page.locator('#broadcast-offer-product-2').fill('1800')
 assert.equal(await preview.isEnabled(),true)
 await firstPrice.fill('2002');assert.equal(await preview.isDisabled(),true)
 await firstPrice.fill('1750.50')
 await section.screenshot({path:'/tmp/broadcast-offers-editor-desktop.png'})
 await preview.click();const frame=page.frameLocator('iframe[title="Product broadcast email preview"]')
 await frame.getByText('Now $1,750.50 inc GST',{exact:true}).waitFor();await frame.getByText('Now $1,800 inc GST',{exact:true}).waitFor()
 assert.equal(calls.filter(c=>c.action==='broadcast.send').length,0)
 await firstPrice.fill('1700');assert.equal(await page.locator('iframe[title="Product broadcast email preview"]').count(),0)
 // Selecting only the second product removes hidden offers; returning to all cannot resurrect them.
 await page.getByRole('checkbox',{name:/C001022.*Marrickville/}).check();assert.equal(await first.count(),0)
 await page.getByRole('checkbox',{name:/C001022.*Marrickville/}).uncheck();assert.equal(await first.isChecked(),false);assert.equal(await second.isChecked(),true)
 await page.getByRole('combobox',{name:'State or territory'}).selectOption('VIC')
 await page.getByRole('combobox',{name:'State or territory'}).selectOption('NSW');assert.equal(await second.isChecked(),false)
 await first.check();await firstPrice.fill('1750.50');await preview.click();await frame.getByText('Now $1,750.50 inc GST',{exact:true}).waitFor()
 await frame.getByText('Purchase price:',{exact:true}).waitFor()
 const html=await page.locator('iframe[title="Product broadcast email preview"]').getAttribute('srcdoc')
 const email=await context.newPage();await email.setContent(html);await email.screenshot({path:'/tmp/broadcast-offers-email-desktop.png',fullPage:true})
 await page.setViewportSize({width:390,height:844});assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
 await section.screenshot({path:'/tmp/broadcast-offers-editor-mobile.png'})
 await email.setViewportSize({width:390,height:844});assert.ok(await email.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));await email.screenshot({path:'/tmp/broadcast-offers-email-mobile.png',fullPage:true})
 // Exercise queue submission against the mock database only; email provider remains untouched.
 page.on('dialog',dialog=>dialog.accept())
 await page.getByRole('button',{name:/Send this preview to 2 cleaner/}).click()
 await page.getByText('Broadcast queued. Emails will send in the background; you can close this page.',{exact:true}).waitFor()
 assert.equal(calls.filter(c=>c.action==='broadcast.send').length,1)
 assert.equal(f.tables.cleaner_broadcast_campaign_products[0].product_snapshot.offerPriceIncGstCents,175050)
 assert.equal(f.sends.length,0);assert.equal(await first.isChecked(),false)
 assert.deepEqual(errors,[])
 console.log('PASS: real broadcast editor, independent offers, validation, preview invalidation, selection/state reset, regular/offer emails, exact saved queue prices, no automatic reuse, and desktop/mobile layouts. Mock APIs only; no external network or emails.')
} finally {await browser.close();await new Promise(resolve=>server.close(resolve))}
