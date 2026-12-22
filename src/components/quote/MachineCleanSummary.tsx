import { machineCleanDescription, type MachineClean } from '@/lib/machineClean'

export default function MachineCleanSummary({ offer }: { offer: MachineClean }) {
  return (
    <section className="rounded-xl border border-teal-200 bg-teal-50 p-4 text-teal-950">
      <div className="flex items-baseline justify-between gap-3 font-bold">
        <h3>Free machine clean</h3>
        <span>$0.00</span>
      </div>
      <p className="mt-1 break-words text-sm leading-6">{machineCleanDescription(offer)}</p>
    </section>
  )
}
