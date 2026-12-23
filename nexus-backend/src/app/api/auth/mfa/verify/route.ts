import type { NextRequest } from 'next/server'
import { isAdminRole, requireUser } from '@/lib/auth'
import { rpc } from '@/lib/db'
import { rateLimit, rateLimitIp } from '@/lib/guards'
import { HttpError, json, readJson, route } from '@/lib/http'
import { report } from '@/lib/observe'
import { mfaVerify } from '@/lib/schemas'
import { serverClient } from '@/lib/supabase-server'

// Checks a 6-digit code from the authenticator app. Used both to finish enrolment and, on later
// sign-ins, to step the session up to aal2 (what admin routes need). On success Supabase issues a new
// session and serverClient() writes its cookies onto this response (httpOnly, see supabase-server.ts).
// Finishing enrolment (the factor was unverified) is for admins only, and emails the account
// "an authenticator app was added" (template mfa_added, once per factor).
// Hard limits: 5 tries a minute and 20 an hour per person, 30 per 10 minutes per network address.
export const POST = route(async (req: NextRequest) => {
  const user = await requireUser()
  const body = await readJson(req, mfaVerify, 1_000)
  await rateLimit(`mfa_verify:user:${user.id}`, 5, 60)
  await rateLimit(`mfa_verify_h:user:${user.id}`, 20, 3600)
  await rateLimitIp(req, 'mfa_verify', 30, 600)
  const supabase = await serverClient()
  const listed = await supabase.auth.mfa.listFactors()
  if (listed.error) throw new Error(`mfa list failed: ${listed.error.message}`)
  const factor = (listed.data?.all ?? []).find((f) => f.id === body.factor_id && f.factor_type === 'totp')
  if (!factor) throw new HttpError(400, 'invalid_code')
  const isNew = factor.status !== 'verified'
  if (isNew && !(await isAdminRole(user.id))) throw new HttpError(403, 'forbidden')
  const { data, error } = await supabase.auth.mfa.challengeAndVerify({ factorId: body.factor_id, code: body.code })
  if (error || !data) throw new HttpError(400, 'invalid_code')
  if (isNew && user.email) {
    try {
      await rpc('enqueue_email', {
        p_to: user.email,
        p_template: 'mfa_added',
        p_payload: { at: new Date().toISOString() },
        p_stream: 'account',
        p_dedupe: `mfa_added:${factor.id}`,
      })
    } catch (e) {
      report(e, 'mfa.added_email') // the app is added either way; never fail the sign-in step over the notice
    }
  }
  return json({ ok: true, level: 'aal2' })
})
