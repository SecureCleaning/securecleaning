import { MACHINE_CLEAN_AREA_LENGTH, MACHINE_CLEAN_LIMIT, type MachineClean } from '@/lib/machineClean'

type Props = {
  offer?: MachineClean
  eligible: boolean
  disabled: boolean
  error: string | null
  onChange: (offer?: MachineClean) => void
}

export default function MachineCleanFields({ offer, eligible, disabled, error, onChange }: Props) {
  if (!eligible && !offer) return null
  const field = 'mt-1 block w-full rounded-lg border border-teal-300 bg-white px-3 py-2.5 font-normal text-gray-900'
  return (
    <fieldset disabled={disabled} className="mt-5 min-w-0 rounded-xl border border-teal-200 bg-teal-50 p-4 text-sm disabled:opacity-75">
      <legend className="sr-only">One-off machine clean</legend>
      <label className="flex cursor-pointer items-start gap-3">
        <input
          type="checkbox"
          className="mt-1 h-4 w-4 shrink-0 accent-teal-700"
          checked={Boolean(offer)}
          onChange={event => onChange(event.target.checked ? { method: 'scrub', sqm: 0 } : undefined)}
        />
        <span>
          <span className="block font-semibold text-teal-950">Include free machine clean</span>
          <span className="mt-1 block text-teal-800">One area up to {MACHINE_CLEAN_LIMIT} m² per new Melbourne site. Adds $0.00 to the quote, scope and email. Regular pricing stays the same.</span>
        </span>
      </label>
      {offer ? (
        <div className="mt-4 grid gap-3 text-teal-950 sm:grid-cols-2">
          <label className="font-medium">Treatment
            <select value={offer.method} onChange={event => onChange({ ...offer, method: event.target.value as MachineClean['method'] })} className={field}>
              <option value="scrub">Hard-floor machine scrub</option>
              <option value="extraction">Carpet extraction</option>
            </select>
          </label>
          <label className="font-medium">Area (m²)
            <input type="number" required inputMode="decimal" min="0.01" step="0.01" max={MACHINE_CLEAN_LIMIT}
              value={offer.sqm || ''} placeholder="Enter up to 100" aria-invalid={Boolean(error)} aria-describedby={error ? 'machine-clean-error' : undefined}
              onChange={event => onChange({ ...offer, sqm: event.target.valueAsNumber || 0 })} className={field} />
          </label>
          <label className="font-medium sm:col-span-2">Area name (optional, shown to client)
            <input type="text" maxLength={MACHINE_CLEAN_AREA_LENGTH} value={offer.area ?? ''} placeholder="e.g. Reception and entry tiles" className={field}
              onChange={event => onChange({ ...offer, area: event.target.value })} />
          </label>
          {error ? <p id="machine-clean-error" role="alert" className="text-red-800 sm:col-span-2">{error}</p> : (
            <p className="text-xs text-teal-800 sm:col-span-2">Confirm this is a new site and check access, surface suitability and availability before offering the clean.</p>
          )}
        </div>
      ) : null}
    </fieldset>
  )
}
