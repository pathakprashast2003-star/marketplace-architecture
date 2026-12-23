import type { NextRequest } from 'next/server'
import { env } from '@/lib/env'
import { rateLimitIp } from '@/lib/guards'
import { HttpError } from '@/lib/http'
import { report } from '@/lib/observe'
import { nextForIntent } from '@/lib/redirects'
import { serverClient } from '@/lib/supabase-server'

// Starts Google sign-in. The return address is fixed here; it never comes from the visitor.
// This is a link people click, so every failure goes back to the sign-in page as /login?error=<code>
// (rate_limited, sign_in_unavailable) instead of a JSON body.
export async function GET(req: NextRequest): Promise<Response> {
  const base = env().APP_URL.replace(/\/$/, '')
  const fail = (code: string) => Response.redirect(`${base}/login?error=${code}`, 302)
  try {
    await rateLimitIp(req, 'oauth', 20, 600)
    const raw = new URL(req.url).searchParams.get('intent')
    const intent = raw === 'creator' || raw === 'client' ? raw : null
    const next = nextForIntent(intent)
    // `intent` rides along only when the visitor chose one, so the callback can remember it (profiles.signup_intent).
    const back = `${base}/auth/callback?next=${encodeURIComponent(next)}${intent ? `&intent=${intent}` : ''}`
    const supabase = await serverClient()
    const { data, error } = await supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: back } })
    if (error || !data.url) {
      if (error) report(error, 'auth.google')
      return fail('sign_in_unavailable')
    }
    return Response.redirect(data.url, 302)
  } catch (e) {
    if (e instanceof HttpError && e.code === 'rate_limited') return fail('rate_limited')
    report(e, 'auth.google')
    return fail('sign_in_unavailable')
  }
}
