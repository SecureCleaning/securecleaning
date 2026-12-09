import { redirect } from 'next/navigation'
import PaymentPlanDirectory from '@/components/admin/PaymentPlanDirectory'
import { getAdminSessionIdentityFromCookies } from '@/lib/adminAuth'
import { getMenuSettingsActor } from '@/lib/menuSettingsAuth'

export const dynamic = 'force-dynamic'
export default async function PaymentPlansPage() {
  const actor = await getMenuSettingsActor(await getAdminSessionIdentityFromCookies())
  if (actor?.role === 'agent' && actor.availabilityAssigneeId) redirect(`/availability/invoices/${encodeURIComponent(actor.availabilityAssigneeId)}/payment-plans`)
  if (!actor || !['owner', 'manager'].includes(actor.role)) return <p className="rounded-xl border bg-white p-6">Owner or manager access is required.</p>
  return <PaymentPlanDirectory />
}
