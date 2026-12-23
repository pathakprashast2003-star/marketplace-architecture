import { createServerClient } from '@supabase/ssr'
import { cookies } from 'next/headers'
import { env } from './env'

/**
 * How every Supabase session cookie is written: never readable by page scripts (the browser only talks to
 * /api/*), HTTPS-only in production, sent on same-site requests and top-level sign-in returns (lax), whole site.
 */
export function sessionCookieOptions() {
  return { httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' as const, path: '/' }
}

/**
 * A client that acts as the signed-in visitor (cookies), with row-level security applied. Every cookie it
 * writes (sign-in code check, Google return, MFA step-up, token refresh, sign-out) uses sessionCookieOptions().
 */
export async function serverClient() {
  const store = await cookies()
  const fixed = sessionCookieOptions()
  return createServerClient(env().NEXT_PUBLIC_SUPABASE_URL, env().NEXT_PUBLIC_SUPABASE_ANON_KEY, {
    cookieOptions: fixed,
    cookies: {
      getAll: () => store.getAll(),
      setAll: (list) => {
        try {
          // `fixed` last: nothing the library passes can turn httpOnly/secure/sameSite/path off.
          for (const { name, value, options } of list) store.set(name, value, { ...options, ...fixed })
        } catch {
          // called from a place that cannot set cookies (e.g. a server component): safe to ignore
        }
      },
    },
  })
}
