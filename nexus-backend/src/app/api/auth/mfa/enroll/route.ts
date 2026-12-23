import { randomBytes } from 'node:crypto'
import { isAdminRole, requireUser } from '@/lib/auth'
import { rateLimit } from '@/lib/guards'
import { HttpError, json, route } from '@/lib/http'
import { serverClient } from '@/lib/supabase-server'

// Starts adding an authenticator app: returns a QR code (data URI) and the secret for manual entry.
// Admins only (403 forbidden for everyone else): the app is what admin routes need (requireAdmin: role + aal2).
// The factor only counts once POST /api/auth/mfa/verify accepts a code from it; that step emails the account
// ("an authenticator app was added"). Refused when a verified app already exists (replacing one is a
// support task). The answer is never cached.
export const POST = route(async () => {
  const user = await requireUser()
  if (!(await isAdminRole(user.id))) throw new HttpError(403, 'forbidden')
  await rateLimit(`mfa_enroll:user:${user.id}`, 10, 3600)
  const supabase = await serverClient()
  const listed = await supabase.auth.mfa.listFactors()
  if (listed.error) throw new Error(`mfa list failed: ${listed.error.message}`)
  const totp = (listed.data?.all ?? []).filter((f) => f.factor_type === 'totp')
  if (totp.some((f) => f.status === 'verified')) throw new HttpError(409, 'already_enrolled')
  // Earlier unfinished attempts are removed so they do not pile up (Supabase caps unverified factors).
  for (const f of totp) {
    const { error } = await supabase.auth.mfa.unenroll({ factorId: f.id })
    if (error) throw new Error(`mfa cleanup failed: ${error.message}`)
  }
  const { data, error } = await supabase.auth.mfa.enroll({
    factorType: 'totp',
    issuer: 'Kinlo',
    friendlyName: `Authenticator ${randomBytes(3).toString('hex')}`,
  })
  if (error || !data) throw new Error(`mfa enroll failed: ${error?.message ?? 'no data'}`)
  const qr = data.totp.qr_code
  return json({
    factor_id: data.id,
    qr_code: qr.startsWith('data:') ? qr : `data:image/svg+xml;utf-8,${encodeURIComponent(qr)}`,
    secret: data.totp.secret,
    uri: data.totp.uri,
  })
})
