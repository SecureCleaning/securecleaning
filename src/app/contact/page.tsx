import type { Metadata } from 'next'
import Link from 'next/link'
import CallbackRequestForm from '@/components/contact/CallbackRequestForm'
import { getContentValue, getPublicContentMap } from '@/lib/content'

export const metadata: Metadata = {
  title: 'Contact Secure Cleaning',
  description:
    'Get in touch with Secure Cleaning. We service Melbourne and Sydney businesses.',
  alternates: { canonical: '/contact' },
}

export default async function ContactPage() {
  const content = await getPublicContentMap()
  const email = getContentValue(content, 'contact.email', 'info@securecleaning.com.au')
  const phone = getContentValue(content, 'contact.phone', '1300 850 593').trim() || '1300 850 593'
  const serviceAreas = getContentValue(content, 'contact.service_areas', 'Melbourne & Sydney, Australia')
  const phoneHref = `tel:${phone.replace(/[^+\d]/g, '')}`

  return (
    <div className="min-h-screen bg-gray-50 py-12 sm:py-14">
      <div className="max-w-4xl mx-auto px-4 sm:px-6">
        <div className="text-center mb-8">
          <h1 className="text-4xl font-bold mb-4" style={{ color: '#1a2744' }}>{getContentValue(content, 'contact.hero_title', 'Contact Us')}</h1>
          <p className="text-lg text-gray-600">
            {getContentValue(content, 'contact.hero_subtitle', "Prefer to talk? We're here to help. Or start with a remote quote or site inspection request online.")}
          </p>
        </div>

        <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] lg:items-start">
          <section id="callback" aria-labelledby="callback-heading" tabIndex={-1}
            className="scroll-mt-28 rounded-2xl border border-gray-100 bg-white p-5 shadow-sm sm:p-6">
            <CallbackRequestForm phone={phone} phoneHref={phoneHref} />
          </section>

          <div className="space-y-6">
            <div className="bg-white rounded-2xl border border-gray-100 p-6 shadow-sm">
              <h2 className="text-xl font-bold mb-4" style={{ color: '#1a2744' }}>{getContentValue(content, 'contact.card_title', 'Get in Touch')}</h2>
              <div className="space-y-4">
                <div className="flex items-start gap-4">
                  <span className="text-2xl">📧</span>
                  <div>
                    <p className="font-semibold text-gray-900">{getContentValue(content, 'contact.email_label', 'Email')}</p>
                    <a href={`mailto:${email}`}
                      className="text-green-600 hover:underline text-sm">
                      {email}
                    </a>
                    <p className="text-gray-500 text-xs mt-0.5">{getContentValue(content, 'contact.email_note', 'We aim to respond within 1 business day')}</p>
                  </div>
                </div>
                <div className="flex items-start gap-4">
                  <span className="text-2xl">📍</span>
                  <div>
                    <p className="font-semibold text-gray-900">{getContentValue(content, 'contact.service_areas_label', 'Service Areas')}</p>
                    <p className="text-gray-600 text-sm">{serviceAreas}</p>
                  </div>
                </div>
                <div className="flex items-start gap-4">
                  <span className="text-2xl">🕐</span>
                  <div>
                    <p className="font-semibold text-gray-900">{getContentValue(content, 'contact.hours_label', 'Business Hours')}</p>
                    <p className="text-gray-600 text-sm">{getContentValue(content, 'contact.hours', 'Monday – Friday, 8am – 6pm AEST')}</p>
                    <p className="text-gray-500 text-xs mt-0.5">{getContentValue(content, 'contact.hours_note', 'AI chat available 24/7')}</p>
                  </div>
                </div>
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-gray-100 p-6 shadow-sm">
              <h2 className="text-xl font-bold mb-3" style={{ color: '#1a2744' }}>{getContentValue(content, 'contact.quick_links_title', 'Quick Links')}</h2>
              <div className="space-y-2">
                {[
                  { href: '/quote', label: getContentValue(content, 'contact.quick_link_1', '⚡ Get a remote quote online') },
                  { href: '/faq', label: getContentValue(content, 'contact.quick_link_3', '❓ View frequently asked questions') },
                  { href: '/services', label: getContentValue(content, 'contact.quick_link_4', '🧹 Browse our services') },
                ].map((l) => (
                  <Link key={l.href} href={l.href}
                    className="block text-sm text-gray-700 hover:text-green-600 py-1.5 transition-colors">
                    {l.label}
                  </Link>
                ))}
              </div>
            </div>
          </div>
        </div>

        <div className="mt-8 p-6 rounded-2xl text-center" style={{ backgroundColor: '#1a2744' }}>
          <p className="text-white font-semibold mb-1">{getContentValue(content, 'contact.bottom_banner_title', 'Need an answer right now? 🤖')}</p>
          <p className="text-gray-400 text-sm">
            {getContentValue(content, 'contact.bottom_banner_body', 'Chat with Secure Bot, our AI assistant, for instant answers about services, pricing, and more — available 24/7.')}
          </p>
        </div>
      </div>
    </div>
  )
}
