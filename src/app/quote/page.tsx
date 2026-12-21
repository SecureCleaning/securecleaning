import type { Metadata } from 'next'
import Link from 'next/link'
import QuoteForm from '@/components/quote/QuoteForm'
import { getContentValue, getPublicContentMap } from '@/lib/content'

export const metadata: Metadata = {
  title: 'Get an Instant Commercial Cleaning Quote',
  description:
    'Answer a few questions about your premises and get an instant estimate for commercial cleaning in Melbourne or Sydney. No obligation.',
  alternates: { canonical: '/quote' },
}

export default async function QuotePage() {
  const content = await getPublicContentMap()

  return (
    <div className="min-h-screen bg-gray-50 py-12">
      <div className="max-w-3xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="text-center mb-10">
          <h1 className="text-4xl font-bold mb-3" style={{ color: '#1a2744' }}>
            {getContentValue(content, 'quote.hero_title', 'Get an Instant Quote')}
          </h1>
          <p className="text-lg text-gray-600 max-w-xl mx-auto">
            {getContentValue(content, 'quote.hero_subtitle', 'Takes under 2 minutes. Get an instant estimate sent to your email — no waiting for a callback.')}
          </p>
        </div>

        <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-teal-100 bg-teal-50 px-4 py-3 text-sm">
          <p className="text-gray-700">Prefer to discuss your cleaning needs first?</p>
          <Link href="/contact?from=quote#callback" className="font-semibold text-teal-800 underline underline-offset-4 hover:text-teal-950">
            Request a callback
          </Link>
        </div>

        <QuoteForm />
      </div>
    </div>
  )
}
