import { requireUser } from '@/lib/auth'
import { json, route } from '@/lib/http'
import { serverClient } from '@/lib/supabase-server'

// Second-factor status for the signed-in person: their authenticator-app factors and whether this
// session has used it (current_level aal2). next_level aal2 + current aal1 = ask for a code now.
export const GET = route(async () => {
  await requireUser()
  const supabase = await serverClient()
  const [factors, aal] = await Promise.all([supabase.auth.mfa.listFactors(), supabase.auth.mfa.getAuthenticatorAssuranceLevel()])
  if (factors.error) throw new Error(`mfa list failed: ${factors.error.message}`)
  if (aal.error) throw new Error(`mfa level failed: ${aal.error.message}`)
  const totp = (factors.data?.all ?? [])
    .filter((f) => f.factor_type === 'totp')
    .map((f) => ({ id: f.id, friendly_name: f.friendly_name ?? null, status: f.status, created_at: f.created_at }))
  return json({
    enrolled: totp.some((f) => f.status === 'verified'),
    factors: totp,
    current_level: aal.data?.currentLevel ?? null,
    next_level: aal.data?.nextLevel ?? null,
  })
})
