import type { NextRequest } from 'next/server'
import { acceptTermsOnSignIn, rememberSignupIntent } from '@/lib/consent'
import { env } from '@/lib/env'
import { clientIp, hashIp } from '@/lib/http'
import { safeNext } from '@/lib/redirects'
import { serverClient } from '@/lib/supabase-server'

// Google sends people back here. The one-time code is exchanged for a session (PKCE).
export async function GET(req: NextRequest) {
  const url = new URL(req.url)
  const base = env().APP_URL.replace(/\/$/, '')
  const code = url.searchParams.get('code')
  const next = safeNext(url.searchParams.get('next')) // exact allow-list, never an outside address
  if (!code || code.length > 512) return Response.redirect(`${base}/login?error=sign_in_failed`, 302)
  const supabase = await serverClient()
  const { data, error } = await supabase.auth.exchangeCodeForSession(code)
  if (error) return Response.redirect(`${base}/login?error=sign_in_failed`, 302)
  if (data.user) {
    await acceptTermsOnSignIn(data.user.id, hashIp(clientIp(req)), 'google')
    // Only 'creator' / 'client' are stored (set by /api/auth/google from the visitor's choice).
    await rememberSignupIntent(data.user.id, url.searchParams.get('intent'))
  }
  return Response.redirect(`${base}${next}`, 302)
}
