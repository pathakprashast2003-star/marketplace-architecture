import type { NextRequest } from 'next/server'
import { requireUser } from '@/lib/auth'
import { rpc } from '@/lib/db'
import { rateLimit, rateLimitIp } from '@/lib/guards'
import { json, readJson, route } from '@/lib/http'
import { consentCreate } from '@/lib/schemas'

// Records that the signed-in person accepted the Terms (or confirmed they are 18+), with the
// exact version they were shown and when. Called right after sign-up and whenever the Terms change.
// An out-of-date version is refused (409 terms_outdated) so the page reloads the current Terms.
export const POST = route(async (req: NextRequest) => {
  const user = await requireUser()
  const body = await readJson(req, consentCreate)
  const ipHash = await rateLimitIp(req, 'consent', 60, 3600)
  await rateLimit(`consent:user:${user.id}`, 20, 3600)
  await rpc('record_consent', { p_user_id: user.id, p_kind: body.kind, p_version: body.version, p_ip_hash: ipHash, p_source: 'form' })
  return json({ ok: true })
})
