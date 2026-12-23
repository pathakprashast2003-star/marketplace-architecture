import type { NextRequest } from 'next/server'
import { requireUser } from '@/lib/auth'
import { rateLimit, rateLimitIp } from '@/lib/guards'
import { HttpError, json, readJson, route } from '@/lib/http'
import { mfaVerify } from '@/lib/schemas'
import { serverClient } from '@/lib/supabase-server'

// Checks a 6-digit code from the authenticator app. Used both to finish enrolment and, on later
// sign-ins, to step the session up to aal2 (what admin routes need). On success Supabase issues a new
// session and serverClient() writes its cookies onto this response (same as /api/auth/verify).
// Hard limits: 5 tries a minute and 20 an hour per person, 30 per 10 minutes per network address.
export const POST = route(async (req: NextRequest) => {
  const user = await requireUser()
  const body = await readJson(req, mfaVerify, 1_000)
  await rateLimit(`mfa_verify:user:${user.id}`, 5, 60)
  await rateLimit(`mfa_verify_h:user:${user.id}`, 20, 3600)
  await rateLimitIp(req, 'mfa_verify', 30, 600)
  const supabase = await serverClient()
  const { data, error } = await supabase.auth.mfa.challengeAndVerify({ factorId: body.factor_id, code: body.code })
  if (error || !data) throw new HttpError(400, 'invalid_code')
  return json({ ok: true, level: 'aal2' })
})
