import { after, type NextRequest } from 'next/server'
import { requireAdmin } from '@/lib/auth'
import { rpc } from '@/lib/db'
import { flushSoon } from '@/lib/email'
import { rateLimit } from '@/lib/guards'
import { json, readJson, route } from '@/lib/http'
import { adminUser } from '@/lib/schemas'

// Admin support action: someone typed the wrong birth year and the age gate stopped them.
// Only for people who were blocked or entered an under-18 date. A reason is required and logged.
export const POST = route(async (req: NextRequest) => {
  const admin = await requireAdmin()
  const body = await readJson(req, adminUser)
  await rateLimit(`admin_user:${admin.id}`, 30, 3600)
  await rpc('admin_reset_age_gate', { p_admin_id: admin.id, p_email: body.email, p_reason: body.reason })
  after(flushSoon)
  return json({ ok: true })
})
