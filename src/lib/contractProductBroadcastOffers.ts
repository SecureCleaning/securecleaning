export type BroadcastProductOffer = {
  productId: string
  originalPriceIncGstCents: number
  offerPriceIncGstCents: number
}

type PricedProduct = {
  id: string
  purchasePriceIncGstCents: number
  offerPriceIncGstCents?: number
}

export function broadcastMoney(cents: number) {
  return new Intl.NumberFormat('en-AU', { style: 'currency', currency: 'AUD', minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2 }).format(cents / 100)
}

export function parseBroadcastOfferAmount(value: string): number | null {
  if (!/^\d+(?:\.\d{1,2})?$/.test(value.trim())) return null
  const [whole, fraction = ''] = value.trim().split('.')
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null
}

export function parseBroadcastProductOffers(value: unknown): BroadcastProductOffer[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 50) throw new Error('Select up to 50 special prices for this email.')
  const seen = new Set<string>()
  return value.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('Check the special prices for this email.')
    const { productId, originalPriceIncGstCents, offerPriceIncGstCents } = item
    if (typeof productId !== 'string' || !productId.trim() || productId.length > 100 || seen.has(productId)) {
      throw new Error('Each special price must belong to a different selected contract.')
    }
    if (!Number.isSafeInteger(originalPriceIncGstCents) || !Number.isSafeInteger(offerPriceIncGstCents)
      || offerPriceIncGstCents <= 0 || offerPriceIncGstCents >= originalPriceIncGstCents) {
      throw new Error('Each special price must be greater than $0 and lower than the original purchase price.')
    }
    seen.add(productId)
    return { productId, originalPriceIncGstCents, offerPriceIncGstCents } as BroadcastProductOffer
  }).sort((a, b) => a.productId.localeCompare(b.productId))
}

/** Apply only to the email copy, after product access and state have been checked. */
export function applyBroadcastProductOffers<T extends PricedProduct>(products: T[], offers: BroadcastProductOffer[]): T[] {
  for (const offer of offers) {
    const product = products.find((item) => item.id === offer.productId)
    if (!product) throw new Error('A special price belongs to a contract that is not included in this email.')
    if (product.purchasePriceIncGstCents !== offer.originalPriceIncGstCents) {
      throw new Error('A product price has changed. Refresh the page and review your special prices before sending.')
    }
  }
  return products.map((product) => {
    const offer = offers.find((item) => item.productId === product.id)
    return offer ? { ...product, offerPriceIncGstCents: offer.offerPriceIncGstCents } : { ...product }
  })
}

export function broadcastOffersFromSnapshots(products: PricedProduct[]): BroadcastProductOffer[] {
  return parseBroadcastProductOffers(products.filter((product) => product.offerPriceIncGstCents !== undefined).map((product) => ({
    productId: product.id,
    originalPriceIncGstCents: product.purchasePriceIncGstCents,
    offerPriceIncGstCents: product.offerPriceIncGstCents,
  })))
}

export function broadcastOfferSavings(original: number, offer: number) {
  return `${broadcastMoney(original - offer)} (${new Intl.NumberFormat('en-AU', { maximumFractionDigits: 1 }).format((original - offer) / original * 100)}%)`
}

export function broadcastPurchasePriceHtml(product: PricedProduct) {
  if (product.offerPriceIncGstCents === undefined) return `<strong>Purchase price:</strong> ${broadcastMoney(product.purchasePriceIncGstCents)} inc GST`
  return `<span style="display:inline-block;background:#ccfbf1;color:#115e59;border-radius:4px;padding:4px 8px;margin:10px 0 6px;font-size:12px;font-weight:700;">Special offer</span><br>
    <span style="color:#475569;">Original purchase price: <s style="text-decoration:line-through;">${broadcastMoney(product.purchasePriceIncGstCents)}</s> inc GST</span><br>
    <strong style="display:inline-block;color:#0f766e;font-size:22px;margin:4px 0;">Now ${broadcastMoney(product.offerPriceIncGstCents)} inc GST</strong><br>
    <span style="color:#115e59;">Save ${broadcastOfferSavings(product.purchasePriceIncGstCents, product.offerPriceIncGstCents)}</span>`
}

export function broadcastPurchasePriceText(product: PricedProduct) {
  if (product.offerPriceIncGstCents === undefined) return `Purchase price: ${broadcastMoney(product.purchasePriceIncGstCents)} inc GST`
  return `Special offer\nOriginal purchase price: ${broadcastMoney(product.purchasePriceIncGstCents)} inc GST\nNow ${broadcastMoney(product.offerPriceIncGstCents)} inc GST\nSave ${broadcastOfferSavings(product.purchasePriceIncGstCents, product.offerPriceIncGstCents)}`
}

export function broadcastOfferDraft(products: PricedProduct[], drafts: Record<string, string>) {
  const offers: BroadcastProductOffer[] = []
  const errors: Record<string, string> = {}
  for (const product of products) {
    if (!Object.prototype.hasOwnProperty.call(drafts, product.id)) continue
    const amount = parseBroadcastOfferAmount(drafts[product.id])
    if (amount === null || amount >= product.purchasePriceIncGstCents) {
      errors[product.id] = `Enter a price above $0 and below ${broadcastMoney(product.purchasePriceIncGstCents)}, with up to two decimal places.`
    } else {
      offers.push({ productId: product.id, originalPriceIncGstCents: product.purchasePriceIncGstCents, offerPriceIncGstCents: amount })
    }
  }
  return { offers, errors }
}
