import type { CleanerScopeSnapshotV1 } from '@/lib/contractProductPolicy'

type CleanerScopeSection = { kind: 'section'; label: string }
type CleanerScopeEntry = CleanerScopeSection | {
  kind: 'room'; room: CleanerScopeSnapshotV1['rooms'][number]; roomIndex: number
}

export function cleanerScopeEntries(scope: Pick<CleanerScopeSnapshotV1, 'rooms' | 'sectionTitles'>): CleanerScopeEntry[] {
  const titlesByRoom = new Map<number, CleanerScopeSection[]>()
  for (const title of Array.isArray(scope.sectionTitles) ? scope.sectionTitles : []) {
    const label = typeof title?.label === 'string' ? title.label.trim() : ''
    const beforeRoomIndex = title?.beforeRoomIndex
    if (!label || !Number.isInteger(beforeRoomIndex) || beforeRoomIndex < 0 || beforeRoomIndex > scope.rooms.length) continue
    const entry: CleanerScopeSection = { kind: 'section', label }
    const existing = titlesByRoom.get(beforeRoomIndex)
    if (existing) existing.push(entry)
    else titlesByRoom.set(beforeRoomIndex, [entry])
  }

  const entries = scope.rooms.flatMap<CleanerScopeEntry>((room, roomIndex) => [
    ...(titlesByRoom.get(roomIndex) ?? []),
    { kind: 'room', room, roomIndex },
  ])
  entries.push(...(titlesByRoom.get(scope.rooms.length) ?? []))
  return entries
}
