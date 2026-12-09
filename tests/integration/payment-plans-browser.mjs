// Real component, isolated browser and fictional finances. External network is blocked; all API calls are mocked.
import assert from 'node:assert/strict'
import {createServer} from 'node:http'
import {readFileSync} from 'node:fs'
import {pathToFileURL} from 'node:url'
import {groupPaymentPlans} from '../../src/lib/paymentPlanPolicy.ts'
import {paymentPlanStatementEmail} from '../../src/lib/paymentPlanStatementEmail.ts'
import postcss from 'postcss'
import tailwindcss from 'tailwindcss'
const {build}=await import(pathToFileURL(process.env.ESBUILD_MODULE).href)
const {chromium}=await import(pathToFileURL(process.env.PLAYWRIGHT_MODULE).href)
const root=process.cwd(),errors=[],sends=[],previews=[]
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const record=(n,extra={})=>({id:id(n),version:1,status:'active',saleId:id(n+10),saleCode:`PS-TEST-${n}`,saleStatus:'active_payment_plan',cleanerId:id(30),cleanerName:'Example Commercial Cleaning',contactName:'Casey',email:'cleaner@example.test',productCode:`C-${n}`,suburb:'Parramatta',state:'NSW',siteName:'Example Office',invoiceId:id(n+100),invoiceNumber:`INV-${n}`,invoiceStatus:'part_paid',invoiceTotalCents:350000,openingPaidCents:50000,confirmedPaidCents:170000,pendingCents:0,instalments:[{sequenceNumber:1,dueOn:'2026-12-01',amountCents:100000},{sequenceNumber:2,dueOn:'2026-12-09',amountCents:100000},{sequenceNumber:3,dueOn:'2026-12-16',amountCents:100000}],...extra})
const report={asOf:'2026-12-09',assigneeId:null,cleaners:groupPaymentPlans([record(1),record(2,{siteName:'Example Medical Centre',confirmedPaidCents:75000}),record(3,{status:'awaiting_acceptance'}),record(4,{cleanerId:id(31),cleanerName:'Second Cleaner',contactName:'Alex'}),record(5,{cleanerId:id(32),cleanerName:'Review Cleaner',invoiceTotalCents:360000})],'2026-12-09')}
const output=await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';import App from '${root}/src/components/admin/PaymentPlanDirectory';createRoot(document.getElementById('root')).render(<App/>);`,resolveDir:root,loader:'tsx'},bundle:true,write:false,jsx:'automatic',platform:'browser',define:{'process.env.NODE_ENV':'"test"'},plugins:[{name:'link',setup(b){b.onResolve({filter:/^next\/link$/},()=>({path:'link',namespace:'fixture'}));b.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:"import React from 'react';export default function Link({children,...props}){return <a {...props}>{children}</a>}",loader:'jsx',resolveDir:root}))}}]})
const js=output.outputFiles[0].text
const css=(await postcss([tailwindcss({content:[{raw:readFileSync('src/components/admin/PaymentPlanDirectory.tsx','utf8'),extension:'tsx'}]})]).process('@tailwind base;@tailwind components;@tailwind utilities;',{from:undefined})).css
const server=createServer((req,res)=>{res.setHeader('Content-Type',req.url==='/app.js'?'text/javascript':'text/html');res.end(req.url==='/app.js'?js:`<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body style="font-family:Arial;background:#f8fafc;padding:20px"><div id="root"></div><script src="/app.js"></script></body></html>`)})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));const origin=`http://127.0.0.1:${server.address().port}`
const browser=await chromium.launch({headless:true,executablePath:'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'})
const context=await browser.newContext({viewport:{width:1360,height:1000}})
context.setDefaultTimeout(10000)
context.on('page',p=>p.on('pageerror',e=>errors.push(e.message)))
let fail=false
await context.route('**/*',async route=>{
 const req=route.request(),url=new URL(req.url());if(url.origin!==origin)return route.abort()
 if(!url.pathname.startsWith('/api/'))return route.continue()
 assert.equal(url.pathname,'/api/admin/payment-plans')
 if(req.method()==='GET')return route.fulfill({json:report})
 const body=req.postDataJSON();const group=report.cleaners.find(g=>g.id===body.cleanerId);assert.ok(group)
 if(body.action==='email-options')return route.fulfill({json:{ccAgents:[{id:id(70),name:'Regional Agent',email:'regional@example.test',state:'NSW'}]}})
 if(body.action==='history')return route.fulfill({json:{history:sends.map((row,index)=>({id:id(index+500),status:fail?'review_required':'sent',recipient:group.email,created_at:'2026-12-09T02:00:00Z',as_of:report.asOf}))}})
 if(body.action==='preview'){previews.push(body);return route.fulfill({json:{...paymentPlanStatementEmail(group,report.asOf,'Kind regards,\nExample Agent\nSecure Cleaning',body),to:group.email,from:'Example Agent <agent@example.test>',replyTo:'agent@example.test',cc:['agent@example.test',...(body.ccAgentIds.includes(id(70))?['regional@example.test']:[])],fingerprint:'fixture',asOf:report.asOf}})}
 assert.equal(body.action,'send');assert.equal(body.reviewed,true);assert.equal(body.fingerprint,'fixture');assert.match(body.requestId,/^[0-9a-f-]{36}$/);assert.equal(body.subject,previews.at(-1).subject);assert.equal(body.message,previews.at(-1).message);assert.deepEqual(body.ccAgentIds,previews.at(-1).ccAgentIds);sends.push(body)
 return fail?route.fulfill({status:502,json:{error:'Delivery needs review. Check statement history before sending again.'}}):route.fulfill({json:{sent:true,alreadySent:sends.length>1}})
})
try {
 const page=await context.newPage();await page.goto(origin)
 await page.getByRole('heading',{name:'Payment plans',exact:true}).waitFor()
 await page.getByRole('heading',{name:'Example Commercial Cleaning',exact:true}).waitFor()
 assert.equal(await page.locator('article').count(),3)
 await page.getByText('Example Medical Centre · C-2',{exact:true}).waitFor()
 await page.screenshot({path:'/tmp/payment-plans-desktop.png',fullPage:true})
 await page.getByRole('combobox',{name:'Show payment plans',exact:true}).selectOption('today')
 await page.getByLabel('Find cleaner or site').fill('Second Cleaner')
 await page.getByRole('heading',{name:'Second Cleaner',exact:true}).waitFor()
 await page.getByLabel('Find cleaner or site').fill('')
 await page.getByRole('button',{name:/Example Commercial Cleaning/}).click()
 const previewButton=page.getByRole('button',{name:'Preview email statement',exact:true})
 const subject=page.getByLabel('Email subject',{exact:true}),message=page.getByLabel('Message to cleaner',{exact:true}),agentCc=page.getByRole('checkbox',{name:/CC Regional Agent/})
 await subject.fill('');assert.equal(await previewButton.isDisabled(),true)
 await subject.fill('Your payment schedule');await message.fill('');assert.equal(await previewButton.isDisabled(),true)
 await message.fill('Thanks Casey.\n\nPlease review the dates below and let me know if you have any questions.')
 assert.equal(await agentCc.isChecked(),false);await agentCc.check()
 await page.getByRole('button',{name:/Second Cleaner/}).click();assert.notEqual(await subject.inputValue(),'Your payment schedule');assert.equal(await agentCc.isChecked(),false)
 await page.getByRole('button',{name:/Example Commercial Cleaning/}).click();assert.equal(await subject.inputValue(),'Your payment schedule');assert.equal(await agentCc.isChecked(),true)
 await page.locator('fieldset').screenshot({path:'/tmp/statement-wording-editor-desktop.png'})
 await previewButton.click();const dialog=page.getByRole('dialog');await dialog.waitFor()
 const confirm=page.getByRole('button',{name:'Confirm & send statement',exact:true})
 assert.equal(await confirm.isDisabled(),true)
 const frame=page.frameLocator('iframe');await frame.getByText('Thanks Casey.',{exact:false}).waitFor();await dialog.getByText(/CC: agent@example.test, regional@example.test/).waitFor();await frame.getByRole('heading',{name:'C-1 - Parramatta, NSW',exact:true}).waitFor()
 await frame.getByRole('heading',{name:'C-2 - Parramatta, NSW',exact:true}).waitFor()
 assert.equal(await frame.getByText('Example Medical Centre',{exact:false}).count(),0)
 assert.equal(await frame.getByRole('heading',{name:'C-3 - Parramatta, NSW',exact:true}).count(),0)
 await page.screenshot({path:'/tmp/payment-plans-email.png',fullPage:true})
 await page.getByRole('button',{name:'Close',exact:true}).focus();await page.keyboard.press('Escape');await dialog.waitFor({state:'detached'});assert.equal(await previewButton.evaluate(el=>el===document.activeElement),true);assert.equal(sends.length,0)
 await message.fill('Updated reminder.\nPlease review your payment schedule.');await agentCc.uncheck()
 await previewButton.click();assert.equal(await confirm.isDisabled(),true);await frame.getByText('Updated reminder.',{exact:false}).waitFor()
 assert.ok(!(await dialog.innerText()).includes('regional@example.test'))
 await page.getByRole('button',{name:'Back to editing',exact:true}).click();await agentCc.check()
 await previewButton.click();await page.getByLabel('I have reviewed the cleaner, payment schedule and recipient.').check();await confirm.click()
 assert.deepEqual(sends[0].ccAgentIds,[id(70)]);assert.equal(sends[0].subject,'Your payment schedule')
 await page.getByText('Payment plan statement sent to cleaner@example.test.',{exact:true}).waitFor()
 await previewButton.click();await page.getByLabel('I have reviewed the cleaner, payment schedule and recipient.').check();await confirm.click()
 await page.getByText('This statement was already sent. No duplicate email was sent.',{exact:true}).waitFor()
 fail=true;await previewButton.click();await page.getByLabel('I have reviewed the cleaner, payment schedule and recipient.').check();await confirm.click()
 await page.getByText('Delivery needs review. Check statement history before sending again.',{exact:true}).waitFor()
 await previewButton.waitFor();assert.equal(await page.getByText('Delivery needs review. Check statement history before sending again.',{exact:true}).count(),1)
 await page.getByText('Statement email history',{exact:true}).click();await page.getByText('Delivery check required',{exact:true}).first().waitFor()
 await page.getByRole('button',{name:'View flagged plans',exact:true}).click();await page.getByRole('heading',{name:'Review Cleaner',exact:true}).waitFor();assert.equal(await previewButton.isDisabled(),true)
 await page.getByRole('combobox',{name:'Show payment plans',exact:true}).selectOption('outstanding');await page.setViewportSize({width:390,height:844})
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1))
 assert.ok(await page.getByLabel('Find cleaner or site').evaluate(el=>el.getBoundingClientRect().width>280))
 await page.screenshot({path:'/tmp/payment-plans-mobile.png',fullPage:true});await page.locator('fieldset').screenshot({path:'/tmp/statement-wording-editor-mobile.png'})
 await previewButton.click();await dialog.waitFor();assert.equal(await dialog.evaluate(el=>el.getBoundingClientRect().width<=window.innerWidth),true)
 // The customer email must fit a phone screen without losing the amount or date columns.
 assert.ok(await frame.locator('html').evaluate(el=>el.scrollWidth<=window.innerWidth+1))
 await page.screenshot({path:'/tmp/payment-plans-email-mobile.png',fullPage:true})
 const emailPage=await context.newPage();await emailPage.setViewportSize({width:390,height:844});await emailPage.setContent(paymentPlanStatementEmail(report.cleaners[0],report.asOf,'Kind regards,\nExample Agent\nSecure Cleaning').html);await emailPage.screenshot({path:'/tmp/payment-plans-customer-email.png',fullPage:true})
 assert.deepEqual(errors,[])
 console.log('PASS: editable subject/message, per-cleaner draft isolation, optional agent CC in preview/send, fresh review after edits, grouping, filters, two-site statement, private-site omission, preview review gate, keyboard focus/Escape, duplicate and uncertain delivery feedback, history, flagged-plan block and mobile layouts. All API calls mocked; no external requests/messages.')
} catch(error) { console.error('Browser errors:',errors);console.error(await context.pages()[0]?.locator('fieldset').evaluate(el=>el.outerHTML));throw error } finally {await browser.close();await new Promise(resolve=>server.close(resolve))}
