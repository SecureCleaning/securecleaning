'use client'

import { broadcastMoney, broadcastOfferDraft, broadcastOfferSavings } from '@/lib/contractProductBroadcastOffers'

type OfferProduct = { id: string; productCode: string; heading: string; suburb: string; purchasePriceIncGstCents: number }

export default function BroadcastSpecialPrices({ products, drafts, onChange }: {
  products: OfferProduct[]
  drafts: Record<string, string>
  onChange: (drafts: Record<string, string>) => void
}) {
  const { offers, errors } = broadcastOfferDraft(products, drafts)
  return <section aria-labelledby="broadcast-special-prices" className="mt-4 rounded-xl border border-teal-200 bg-teal-50/50 p-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h4 id="broadcast-special-prices" className="font-semibold text-teal-950">Special pricing for this email</h4>
      <span className="text-xs font-medium text-teal-800">Optional</span>
    </div>
    <p className="mt-1 text-sm text-gray-600">Choose an offer price for any included contract. The email will show the original price crossed out, the new price and the saving.</p>
    <p className="mt-2 text-xs text-gray-600">All prices include GST. Saved product prices and annual contract values stay unchanged. Offers are not saved in reusable email templates.</p>
    <div className="mt-3 space-y-3">
      {products.map((product) => {
        const enabled = Object.prototype.hasOwnProperty.call(drafts, product.id)
        const offer = offers.find((item) => item.productId === product.id)
        const inputId = `broadcast-offer-${product.id}`
        return <div key={product.id} className={`rounded-lg border bg-white p-3 ${enabled ? 'border-teal-400' : 'border-gray-200'}`}>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={enabled} aria-label={`Special price for ${product.productCode}`} onChange={(event) => {
              const next = { ...drafts }
              if (event.target.checked) next[product.id] = ''
              else delete next[product.id]
              onChange(next)
            }} />
            <span><strong>{product.productCode} · {product.suburb}</strong><span className="block text-xs text-gray-600">{product.heading}</span></span>
          </label>
          <p className="mt-2 text-sm text-gray-600">Original purchase price: <strong>{broadcastMoney(product.purchasePriceIncGstCents)} inc GST</strong></p>
          {enabled ? <div className="mt-3 grid items-start gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor={inputId} className="text-sm font-medium">Offer price (inc GST)</label>
              <input id={inputId} type="text" inputMode="decimal" maxLength={16} value={drafts[product.id]} placeholder="e.g. 1750.00"
                aria-invalid={Boolean(errors[product.id])} aria-describedby={errors[product.id] ? `${inputId}-error` : `${inputId}-saving`}
                onChange={(event) => onChange({ ...drafts, [product.id]: event.target.value })}
                className="mt-1 w-full rounded-lg border border-gray-300 px-3 py-2.5" />
              {errors[product.id] ? <p id={`${inputId}-error`} className="mt-1 text-xs text-red-700">{errors[product.id]}</p> : null}
            </div>
            {offer ? <div id={`${inputId}-saving`} className="rounded-lg bg-teal-50 p-3 text-sm" aria-live="polite">
              <span className="text-xs font-bold uppercase text-teal-800">Special offer</span>
              <p className="mt-1 text-gray-600"><s>{broadcastMoney(product.purchasePriceIncGstCents)}</s> inc GST</p>
              <p className="text-lg font-bold text-teal-800">Now {broadcastMoney(offer.offerPriceIncGstCents)} inc GST</p>
              <p className="mt-1 text-xs text-teal-800">Save {broadcastOfferSavings(product.purchasePriceIncGstCents, offer.offerPriceIncGstCents)}</p>
            </div> : null}
          </div> : null}
        </div>
      })}
    </div>
    {products.length === 0 ? <p className="mt-3 text-sm text-gray-500">Select available products to add special prices.</p> : null}
    {offers.length > 0 ? <p className="mt-3 text-sm font-semibold text-teal-900">{offers.length} special price{offers.length === 1 ? '' : 's'} in this email. Preview again after any change.</p> : null}
  </section>
}
