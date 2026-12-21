'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'
import Link from 'next/link'
import LocalityAutocomplete from '@/components/shared/LocalityAutocomplete'
import Button from '@/components/ui/Button'
import Input from '@/components/ui/Input'
import Select from '@/components/ui/Select'
import { callbackContactOptions, callbackWindowOptions } from '@/lib/callbackRequestPolicy'
import { publicPremisesOptions, publicServiceOptions } from '@/lib/publicServiceOptions'

type CallbackCity = (typeof publicServiceOptions)[number]['value']
type PreferredContact = (typeof callbackContactOptions)[number]['value']
type CallbackWindow = (typeof callbackWindowOptions)[number]['value']

type CallbackDetails = {
  city: CallbackCity | ''
  suburb: string
  postcode: string
  premisesType: string
  contactName: string
  email: string
  phone: string
  preferredContact: PreferredContact
  callbackWindow: CallbackWindow | ''
  website: string
}

const initialDetails: CallbackDetails = {
  city: '', suburb: '', postcode: '', premisesType: '', contactName: '', email: '', phone: '',
  preferredContact: 'phone', callbackWindow: '', website: '',
}

const contactLinkClass = 'inline-flex min-h-11 items-center rounded-lg border border-teal-200 px-3 py-2 font-semibold text-teal-800 hover:bg-teal-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-teal-700'

export default function CallbackRequestForm({ phone, phoneHref }: { phone: string; phoneHref: string }) {
  const [details, setDetails] = useState(initialDetails)
  const [localityErrors, setLocalityErrors] = useState<{ suburb?: string; postcode?: string }>({})
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [error, setError] = useState('')
  const [reference, setReference] = useState('')
  const startedAt = useRef(Date.now())
  const submission = useRef<{ payload: string; id: string } | null>(null)
  const submitting = useRef(false)
  const confirmation = useRef<HTMLHeadingElement>(null)

  useEffect(() => {
    if (reference) confirmation.current?.focus()
  }, [reference])

  function update(patch: Partial<CallbackDetails>) {
    setDetails(current => ({ ...current, ...patch }))
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitting.current) return
    setError('')

    const suburb = details.suburb.trim()
    const postcode = details.postcode.trim()
    const suburbError = suburb ? undefined : 'Enter your suburb.'
    const postcodeError = /^\d{4}$/.test(postcode) ? undefined : 'Enter a four-digit postcode.'
    setLocalityErrors({ suburb: suburbError, postcode: postcodeError })
    if (suburbError || postcodeError) {
      const fieldId = suburbError ? 'callback-suburb' : 'callback-postcode'
      event.currentTarget.querySelector<HTMLInputElement>(`#${fieldId}`)?.focus()
      return
    }

    const byPhone = details.preferredContact === 'phone'
    const payload = {
      formStartedAt: startedAt.current,
      website: details.website,
      originPage: new URLSearchParams(window.location.search).get('from') === 'quote' ? 'quote' : 'contact',
      city: details.city,
      suburb,
      postcode,
      premisesType: details.premisesType,
      contactName: details.contactName.trim(),
      email: details.email.trim(),
      preferredContact: details.preferredContact,
      ...(byPhone ? { phone: details.phone.trim(), callbackWindow: details.callbackWindow } : {}),
    }
    const serialized = JSON.stringify(payload)

    submitting.current = true
    setIsSubmitting(true)
    try {
      const attempt = submission.current?.payload === serialized
        ? submission.current
        : { payload: serialized, id: window.crypto.randomUUID() }
      submission.current = attempt
      const response = await fetch('/api/contact/callback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, requestId: attempt.id }),
      })
      const result = await response.json().catch(() => null)
      if (response.ok && result?.success === true && typeof result.reference === 'string' && result.reference) {
        setReference(result.reference)
        return
      }
      setError(typeof result?.error === 'string' && result.error ? result.error : 'We could not submit your request. Please try again.')
    } catch {
      setError('We could not submit your request. Please try again or call us.')
    } finally {
      submitting.current = false
      setIsSubmitting(false)
    }
  }

  if (reference) {
    return (
      <div className="space-y-4">
        <div className="rounded-xl border border-teal-200 bg-teal-50 p-4">
          <h2 id="callback-heading" tabIndex={-1} ref={confirmation} className="text-xl font-bold text-navy-900">Request received</h2>
          <p className="mt-2 text-sm text-gray-700">We&apos;ll follow up by {details.preferredContact === 'phone' ? 'phone' : 'email'}. Your reference is <strong>{reference}</strong>.</p>
        </div>
        <div className="flex flex-wrap gap-2 text-sm">
          <Link href="/booking" className={contactLinkClass}>Book a site inspection</Link>
          <a href={phoneHref} className={contactLinkClass}>Call {phone}</a>
        </div>
      </div>
    )
  }

  return (
    <>
      <h2 id="callback-heading" className="text-xl font-bold text-navy-900">Request a callback</h2>
      <p className="mt-1 text-sm text-gray-600">Tell us where you need cleaning and how to reach you.</p>
      <div className="mt-4 flex flex-wrap gap-2 text-sm">
        <a href={phoneHref} className={contactLinkClass}>Call {phone}</a>
        <Link href="/booking" className={contactLinkClass}>Book a site inspection</Link>
      </div>

      <form className="mt-5" onSubmit={submit} aria-label="Callback request" aria-busy={isSubmitting}>
        <fieldset className="min-w-0 space-y-4" disabled={isSubmitting}>
          <Select id="callback-city" label="State" placeholder="Select a state" className="text-sm" options={[...publicServiceOptions]}
            value={details.city} onChange={event => {
              update({ city: event.target.value as CallbackCity, suburb: '', postcode: '' })
              setLocalityErrors({})
            }} required />

          <LocalityAutocomplete idPrefix="callback" city={details.city || undefined} suburb={details.suburb}
            postcode={details.postcode} suburbError={localityErrors.suburb} postcodeError={localityErrors.postcode}
            required onChange={({ suburb, postcode }) => {
              update({ suburb, postcode })
              setLocalityErrors({})
            }} />

          <Select id="callback-premises" label="Premises type" placeholder="Select a type" options={[...publicPremisesOptions]}
            value={details.premisesType} onChange={event => update({ premisesType: event.target.value })} required />

          <div className="grid gap-4 sm:grid-cols-2">
            <Input id="callback-name" label="Your name" autoComplete="name" maxLength={120} required
              value={details.contactName} onChange={event => update({ contactName: event.target.value })} />
            <Input id="callback-email" label="Email" type="email" autoComplete="email" className="text-sm" maxLength={254} required
              value={details.email} onChange={event => update({ email: event.target.value })} />
          </div>

          <Select id="callback-contact" label="Preferred contact" options={[...callbackContactOptions]} required
            value={details.preferredContact} onChange={event => update({ preferredContact: event.target.value as PreferredContact })} />

          {details.preferredContact === 'phone' && (
            <div className="space-y-4">
              <Input id="callback-phone" label="Phone number" type="tel" autoComplete="tel" maxLength={40} required
                value={details.phone} onChange={event => update({ phone: event.target.value })} />
              <Select id="callback-window" label="Best weekday time to call" placeholder="Choose a time" className="text-sm" options={[...callbackWindowOptions]}
                value={details.callbackWindow} onChange={event => update({ callbackWindow: event.target.value as CallbackWindow })} required />
            </div>
          )}

          <input name="website" type="text" className="hidden" aria-hidden="true" tabIndex={-1} autoComplete="off"
            value={details.website} onChange={event => update({ website: event.target.value })} />

          <p className="text-xs leading-5 text-gray-600">
            We use these details to respond to your enquiry. <Link href="/privacy" className="font-semibold text-teal-800 underline">Privacy policy</Link>
          </p>
          {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
          <Button type="submit" fullWidth>{isSubmitting ? 'Submitting request…' : 'Send request'}</Button>
        </fieldset>
      </form>
    </>
  )
}
