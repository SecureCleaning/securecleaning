import type { CleanerScopeSnapshotV1 } from '@/lib/contractProductPolicy'
import { cleanerScopeEntries } from '@/lib/cleanerScopeSections'

export function cleanerScopeUserText(value: unknown) {
  if (!value || typeof value !== 'object') return ''
  const scope = value as Partial<CleanerScopeSnapshotV1>
  const scopeText = Array.isArray(scope.rooms)
    ? cleanerScopeEntries({ rooms: scope.rooms, sectionTitles: scope.sectionTitles }).flatMap(entry => {
      if (entry.kind === 'section') return [entry.label]
      const { room } = entry
      return [room.label, room.description, ...(room.tasks ?? []).map(task => typeof task === 'string' ? task : task.label), ...(room.selectedOptions ?? [])]
    })
    : []
  return [scope.summary, ...scopeText, ...(Array.isArray(scope.selectedOptions) ? scope.selectedOptions : [])]
    .filter((item): item is string => typeof item === 'string')
    .join(' ')
}

// Scan the entire rendered scope, including long room/task lists.
function normalize(value: unknown) {
  return String(value ?? '').trim().toLowerCase()
    .replace(/[^a-z0-9@.]+/g, ' ')
    .replace(/\bstreet\b/g, 'st').replace(/\broad\b/g, 'rd').replace(/\bavenue\b/g, 'ave')
    .replace(/\bdrive\b/g, 'dr').replace(/\bboulevard\b/g, 'blvd').replace(/\bhighway\b/g, 'hwy')
    .replace(/\bproprietary limited\b/g, 'pty ltd')
    .replace(/\s+/g, ' ').trim()
}
export function containsSourceIdentity(text: string, identities: unknown[], phone: unknown) {
  const normalized = normalize(text)
  const phoneDigits = String(phone ?? '').replace(/[^0-9]/g, '')
  return identities.map(normalize).filter(value => value.length >= 4).some(value => normalized.includes(value))
    || (phoneDigits.length >= 8 && text.replace(/[^0-9]/g, '').includes(phoneDigits))
}
