'use client'

import { useEffect, useRef, useState, type FormEvent } from 'react'

const endpoint = '/api/admin/cleaners/do-not-deal'

type Entry = {
  id: string
  cleaner_id: string | null
  cleaner_display_name: string
  email_normalized: string | null
  reason: string
  created_at: string
}

type Page = { entries: Entry[]; pageCount: number }

function DoNotDealEntries() {
  const [page, setPage] = useState(1)
  const [attempt, setAttempt] = useState(0)
  const [data, setData] = useState<Page | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      try {
        const response = await fetch(`${endpoint}?page=${page}`, { cache: 'no-store', signal: controller.signal })
        const payload = await response.json()
        if (!response.ok) throw new Error(payload.error || 'Unable to load the list.')
        if (!controller.signal.aborted) setData(payload)
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Unable to load the list.')
      }
    }
    void load()
    return () => controller.abort()
  }, [page, attempt])

  function moveTo(nextPage: number) {
    setData(null)
    setError('')
    setPage(nextPage)
    setAttempt((current) => current + 1)
  }

  if (error) return <div role="alert" className="mt-3 text-sm text-red-800">{error} <button type="button" className="font-semibold underline" onClick={() => moveTo(page)}>Retry</button></div>
  if (!data) return <p role="status" className="mt-3 text-sm text-gray-600">Loading the Do not deal list...</p>
  if (!data.entries.length) return <p className="mt-3 text-sm text-gray-600">No cleaners have been added.</p>

  return (
    <>
      <ul className="mt-3 divide-y divide-gray-100 rounded-lg border border-gray-200">
        {data.entries.map((entry) => (
          <li key={entry.id} className="grid gap-2 p-3 text-sm sm:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto]">
            <div className="min-w-0 break-words">
              <p className="font-semibold text-gray-900">{entry.cleaner_display_name}</p>
              <p className="text-gray-600">{entry.email_normalized}</p>
              {!entry.cleaner_id ? <p className="font-medium text-gray-600">Profile deleted</p> : null}
            </div>
            <p className="min-w-0 whitespace-pre-wrap break-words text-gray-800">{entry.reason}</p>
            <time dateTime={entry.created_at} className="text-gray-600">{new Date(entry.created_at).toLocaleDateString('en-AU')}</time>
          </li>
        ))}
      </ul>
      {data.pageCount > 1 ? (
        <div className="mt-3 flex items-center gap-3 text-sm">
          <button type="button" disabled={page <= 1} onClick={() => moveTo(page - 1)} className="rounded-lg border px-3 py-2 disabled:opacity-40">Previous</button>
          <span>Page {page} of {data.pageCount}</span>
          <button type="button" disabled={page >= data.pageCount} onClick={() => moveTo(page + 1)} className="rounded-lg border px-3 py-2 disabled:opacity-40">Next</button>
        </div>
      ) : null}
    </>
  )
}

export function CleanerDoNotDealList({ revision }: { revision: number }) {
  const [open, setOpen] = useState(false)

  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)} className="rounded-xl border border-gray-200 bg-white p-4 shadow-sm">
      <summary className="cursor-pointer font-semibold text-gray-900">Do not deal list</summary>
      <p className="mt-2 text-sm text-gray-600">Open an existing cleaner record to add an entry. Entries stay on the list after a profile is deleted.</p>
      {open ? <DoNotDealEntries key={revision} /> : null}
    </details>
  )
}

export function CleanerDoNotDealForm({ id, name, busy, disabled, onBusyChange, onAdded }: {
  id: string
  name: string
  busy: boolean
  disabled: boolean
  onBusyChange: (busy: boolean) => void
  onAdded: (added: boolean) => void
}) {
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const pending = useRef(false)

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (disabled || busy || pending.current || !reason.trim()) return
    if (!window.confirm(`Add ${name} to the Do not deal list? This blocks app emails and prevents registering the same contact again, even if the cleaner profile is later deleted.`)) return
    pending.current = true
    onBusyChange(true)
    setError('')
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cleanerId: id, reason }),
      })
      const payload = await response.json()
      if (!response.ok || typeof payload.added !== 'boolean') throw new Error(payload.error || 'Unable to add this cleaner.')
      onAdded(payload.added)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Unable to add this cleaner.')
    } finally {
      pending.current = false
      onBusyChange(false)
    }
  }

  return (
    <details className="mb-4 rounded-lg border border-gray-200 bg-gray-50 p-4">
      <summary className="cursor-pointer text-sm font-semibold text-gray-900">Add to Do not deal list</summary>
      <form onSubmit={add} className="mt-3 space-y-3">
        <label className="block text-sm font-medium text-gray-800">Private reason (owner only)
          <textarea required maxLength={500} value={reason} disabled={disabled || busy} onChange={(event) => setReason(event.target.value)} rows={2} className="mt-1 w-full rounded-lg border border-gray-300 bg-white p-3" />
        </label>
        <p className="text-sm text-gray-600">This uses the cleaner&apos;s saved contact details and keeps their profile and history.</p>
        {error ? <p role="alert" className="text-sm text-red-800">{error}</p> : null}
        <button type="submit" disabled={disabled || busy || !reason.trim()} className="rounded-lg border border-red-300 bg-white px-4 py-2 text-sm font-semibold text-red-800 disabled:opacity-60">
          {busy ? 'Adding...' : 'Add to Do not deal list'}
        </button>
      </form>
    </details>
  )
}
