import './setup-env'
import { describe, expect, it, vi } from 'vitest'

// serverClient() must write every Supabase cookie httpOnly / lax / path=/ (secure in production), whatever
// options the library hands it (sign-in code, Google return, MFA step-up and token refresh all go through it).
const state = vi.hoisted(() => ({ args: null as unknown as unknown[], writes: [] as Array<[string, string, Record<string, unknown>]> }))
vi.mock('next/headers', () => ({
  cookies: async () => ({ getAll: () => [], set: (n: string, v: string, o: Record<string, unknown>) => state.writes.push([n, v, o]) }),
}))
vi.mock('@supabase/ssr', () => ({
  createServerClient: (...a: unknown[]) => {
    state.args = a
    return {}
  },
}))

describe('serverClient cookies', () => {
  it('passes the fixed options to Supabase and forces them on every write', async () => {
    const { serverClient } = await import('@/lib/supabase-server')
    await serverClient()
    const opts = state.args[2] as { cookieOptions: unknown; cookies: { setAll: (l: unknown[]) => void } }
    expect(opts.cookieOptions).toEqual({ httpOnly: true, secure: false, sameSite: 'lax', path: '/' })
    opts.cookies.setAll([{ name: 'sb-x-auth-token', value: 'v', options: { httpOnly: false, sameSite: 'none', path: '/x', maxAge: 10 } }])
    expect(state.writes).toEqual([['sb-x-auth-token', 'v', { httpOnly: true, secure: false, sameSite: 'lax', path: '/', maxAge: 10 }]])
  })
})
