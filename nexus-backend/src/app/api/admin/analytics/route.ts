import { requireAdmin } from '@/lib/auth'
import { rpc } from '@/lib/db'
import { json, route } from '@/lib/http'

// Dashboard numbers: creators by status, Founding spots, trials ending, past due, estimated MRR
// ($19.99 × active + past_due unless app_settings.monthly_price_cents says otherwise), inquiries, renewals.
export const GET = route(async () => {
  const admin = await requireAdmin()
  return json(await rpc('admin_analytics', { p_admin_id: admin.id }))
})
