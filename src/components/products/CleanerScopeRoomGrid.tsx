import type { CleanerScopeSnapshotV1 } from '@/lib/contractProductPolicy'
import { cleanerScopeEntries } from '@/lib/cleanerScopeSections'
import type { RoomTaskCadence } from '@/lib/roomTypeConfig'

function previewCadenceLabel(cadence: RoomTaskCadence) {
  return cadence.replaceAll('_', ' ').replace(/^\w/, (letter) => letter.toUpperCase())
}

export default function CleanerScopeRoomGrid({ scope, preview = false, formatCadence = previewCadenceLabel }: {
  scope: CleanerScopeSnapshotV1
  preview?: boolean
  formatCadence?: (cadence: RoomTaskCadence) => string
}) {
  const SectionHeading = preview ? 'h4' : 'h3'
  let insideSection = false

  return (
    <div className="mt-4 grid gap-3 sm:grid-cols-2">
      {cleanerScopeEntries(scope).map((entry, index) => {
        if (entry.kind === 'section') {
          insideSection = true
          return (
            <SectionHeading key={`section-${index}`} className="col-span-full min-w-0 break-words rounded-lg border border-teal-100 bg-teal-50 px-4 py-2.5 font-semibold text-teal-900">
              {entry.label}
            </SectionHeading>
          )
        }

        const { room, roomIndex } = entry
        const RoomHeading = insideSection ? (preview ? 'h5' : 'h4') : SectionHeading
        return (
          <div key={`room-${roomIndex}`} className="rounded-xl border border-gray-200 p-4">
            <RoomHeading className={preview ? 'font-semibold' : 'font-bold'}>{room.label} &middot; Qty {room.quantity}</RoomHeading>
            <p className="mt-1 text-xs text-gray-500">{room.size > 0 ? `${room.size} sqm each · ` : ''}Floor {room.floor}</p>
            {room.description ? <p className="mt-2 text-sm text-gray-600">{room.description}</p> : null}
            <ul className="mt-2 space-y-1 text-sm text-gray-600">
              {room.tasks.map((task, taskIndex) => {
                const label = typeof task === 'string' ? task : task.label
                const cadence = typeof task === 'string' ? 'Every clean' : formatCadence(task.cadence)
                return <li key={`${label}-${taskIndex}`} className="flex justify-between gap-3"><span>{label}</span><strong className="shrink-0 text-xs">{cadence}</strong></li>
              })}
            </ul>
            {room.selectedOptions?.length ? (
              <div className="mt-3 border-t border-gray-100 pt-2 text-xs text-gray-600">
                <strong className="uppercase text-gray-500">Selected for this area</strong>
                <ul className="mt-1 list-disc pl-4">{room.selectedOptions.map((option) => <li key={option}>{option}</li>)}</ul>
              </div>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}
