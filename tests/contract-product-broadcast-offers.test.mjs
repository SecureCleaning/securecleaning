import test from 'node:test'
import assert from 'node:assert/strict'
import {parseBroadcastOfferAmount,parseBroadcastProductOffers,applyBroadcastProductOffers,broadcastOffersFromSnapshots,broadcastOfferDraft} from '../src/lib/contractProductBroadcastOffers.ts'
import {fixture,actor,draft,key,offer} from './fixtures/broadcast-offers.mjs'

test('offer amounts use integer cents and reject invalid, duplicate or non-discount prices',()=>{
 assert.equal(parseBroadcastOfferAmount('1750.50'),175050)
 assert.equal(parseBroadcastOfferAmount('0.01'),1)
 for(const value of ['', '0','-1','1.001','1e3','0x10','NaN','1,750','9007199254740991'])assert.equal(parseBroadcastOfferAmount(value),null,value)
 for(const value of [null,{},[null],[offer,offer],[{...offer,offerPriceIncGstCents:0}],[{...offer,offerPriceIncGstCents:200200}],[{...offer,offerPriceIncGstCents:200201}],[{...offer,offerPriceIncGstCents:1.2}],[{...offer,offerPriceIncGstCents:'175050'}],Array.from({length:51},(_,n)=>({...offer,productId:String(n)}))])assert.throws(()=>parseBroadcastProductOffers(value))
 assert.deepEqual(parseBroadcastProductOffers(undefined),[])
})
test('offer copies leave product values unchanged; hidden, zero and fractional drafts cannot leak into a send',()=>{
 const products=[{id:'product-1',purchasePriceIncGstCents:200200,annualValueIncGstCents:400400},{id:'product-2',purchasePriceIncGstCents:200200,annualValueIncGstCents:400400}]
 const before=structuredClone(products);const result=applyBroadcastProductOffers(products,[offer]);assert.deepEqual(products,before)
 assert.equal(result[0].offerPriceIncGstCents,175050);assert.equal(result[0].purchasePriceIncGstCents,200200);assert.equal(result[0].annualValueIncGstCents,400400);assert.equal(result[1].offerPriceIncGstCents,undefined)
 assert.deepEqual(broadcastOffersFromSnapshots(result),[offer])
 assert.throws(()=>applyBroadcastProductOffers(products,[{...offer,productId:'hidden'}]),/not included/)
 assert.throws(()=>applyBroadcastProductOffers(products,[{...offer,originalPriceIncGstCents:220000}]),/price has changed/)
 const valid=broadcastOfferDraft(products,{'product-1':'1750.50',hidden:'1'});assert.deepEqual(valid.offers,[offer]);assert.deepEqual(valid.errors,{})
 const invalid=broadcastOfferDraft(products,{'product-1':'0','product-2':'10.001'});assert.equal(invalid.offers.length,0);assert.equal(Object.keys(invalid.errors).length,2)
})
test('real preview mixes regular and special prices, exact cents, saving, disclosure and unsubscribe without writes',async()=>{
 const f=fixture(),before=structuredClone(f.products);const p=await f.previewContractProductBroadcast(actor,draft)
 assert.match(p.emailPreview.html,/<s[^>]*>\$2,002<\/s>/);assert.match(p.emailPreview.html,/Now \$1,750.5(?:0)? inc GST/)
 assert.match(p.emailPreview.html,/Save \$251.5(?:0)? \(12.6%\)/);assert.match(p.emailPreview.html,/<strong>Purchase price:<\/strong> \$2,002 inc GST/)
 assert.equal((p.emailPreview.html.match(/\$4,004/g)||[]).length,2);assert.match(p.emailPreview.html,/available-jobs page shows standard prices/);assert.match(p.emailPreview.html,/Unsubscribe/)
 assert.deepEqual(f.products,before);assert.equal(f.writes.length,0);assert.equal(f.sends.length,0);assert.equal(f.rpcs.length,0)
 const normal=await f.previewContractProductBroadcast(actor,{...draft,productOffers:[]});assert.doesNotMatch(normal.emailPreview.html,/Special offer|<s /)
})
test('unselected, unavailable, unauthorized and wrong-state offer products are rejected',async()=>{
 const f=fixture()
 await assert.rejects(f.previewContractProductBroadcast(actor,{...draft,productIds:['product-2']}),/not included/)
 f.products[0].status='sold';await assert.rejects(f.previewContractProductBroadcast(actor,draft),/not included/);f.products[0].status='available'
 const agent={...actor,id:'other-agent',role:'agent',productState:'NSW'}
 await assert.rejects(f.previewContractProductBroadcast(agent,{...draft,productIds:['product-1']}),/no available products/)
 await assert.rejects(f.previewContractProductBroadcast({...actor,role:'agent',productState:'VIC'},draft),/assigned state/)
 await assert.rejects(f.previewContractProductBroadcast(actor,{...draft,productOffers:[{...offer,originalPriceIncGstCents:300000}]}),/price has changed/)
 assert.equal(f.rpcs.length,0);assert.equal(f.sends.length,0)
})
test('offer edits invalidate preview and price changes after preview block creation',async()=>{
 const f=fixture(),p=await f.previewContractProductBroadcast(actor,draft)
 for(const productOffers of [[],[{...offer,offerPriceIncGstCents:160000}],[{...offer,originalPriceIncGstCents:210000}]])await assert.rejects(f.sendContractProductBroadcast(actor,{...draft,productOffers,idempotencyKey:key,previewFingerprint:p.previewFingerprint}),/changed since it was previewed/)
 f.products[0].purchasePriceExGstCents=100000
 await assert.rejects(f.sendContractProductBroadcast(actor,{...draft,idempotencyKey:key,previewFingerprint:p.previewFingerprint}),/price has changed/)
 assert.equal(f.writes.length,0);assert.equal(f.rpcs.length,0);assert.equal(f.sends.length,0)
})
test('queued special prices survive later product edits and repeat runs without resending; history is exact',async()=>{
 const f=fixture(),before=structuredClone(f.products);const {preview,request}=await f.queue()
 assert.equal(f.sends.length,0);assert.equal(f.enqueues.length,1);assert.deepEqual(f.products,before)
 const saved=f.tables.cleaner_broadcast_campaign_products[0].product_snapshot
 assert.equal(saved.purchasePriceIncGstCents,200200);assert.equal(saved.offerPriceIncGstCents,175050)
 f.products[0].purchasePriceExGstCents=999999;f.products[0].heading='Changed';f.products[0].status='sold'
 await f.continueContractProductBroadcast(actor,{idempotencyKey:key},true)
 assert.equal(f.sends.length,2);assert.match(f.sends[0].payload.html,/Now \$1,750.5(?:0)? inc GST/)
 assert.match(f.sends[0].payload.text,/Original purchase price: \$2,002 inc GST\nNow \$1,750.5(?:0)? inc GST/)
 assert.equal(f.sends[0].payload.html.replace(/https:\/\/example.test\/cleaner-email-preferences\/unsubscribe\?token=token-1/g,'#email-preview-unsubscribe'),preview.emailPreview.html)
 assert.equal(f.sends[0].settings.idempotencyKey,'cleaner-broadcast/recipient-0');assert.ok(f.sends[0].payload.headers['List-Unsubscribe'])
 await f.continueContractProductBroadcast(actor,{idempotencyKey:key},true);await f.sendContractProductBroadcast(actor,request);assert.equal(f.sends.length,2)
 const history=await f.getContractProductBroadcastHistoryPreview(actor,{campaignId:'campaign'});assert.equal(history.html,f.sends[0].payload.html)
 assert.ok(f.writes.every(w=>['cleaner_broadcast_campaigns','cleaner_broadcast_recipients'].includes(w.table)))
})
test('an existing request cannot acquire, lose or change its locked offers, even with a new preview',async()=>{
 const f=fixture();await f.queue()
 for(const productOffers of [[],[{...offer,offerPriceIncGstCents:160000}]]){
  const changed={...draft,productOffers};const p=await f.previewContractProductBroadcast(actor,changed)
  await assert.rejects(f.sendContractProductBroadcast(actor,{...changed,idempotencyKey:key,previewFingerprint:p.previewFingerprint}),/saved prices cannot be changed/)
 }
 assert.equal(f.enqueues.length,1);assert.equal(f.sends.length,0)
})
test('concurrent creation cannot queue different prices over another request snapshot',async()=>{
 const f=fixture({raceOffer:true})
 await assert.rejects(f.queue(),/saved prices cannot be changed/)
 assert.equal(f.enqueues.length,0);assert.equal(f.writes.length,0);assert.equal(f.sends.length,0)
 assert.equal(f.tables.cleaner_broadcast_campaign_products[0].product_snapshot.offerPriceIncGstCents,160000)
})
