import { after } from 'next/server'

// Error reporting: the one funnel for every server error. Never put personal data (emails, names, message
// text, request bodies, IPs, cookies) in what is reported; every string goes through scrub() anyway.
// With SENTRY_DSN set, each report is also sent to Sentry's envelope endpoint (no SDK; server only).
type Extra = Record<string, string | number | boolean | null>

export function report(error: unknown, where: string, extra: Extra = {}) {
  const e = error instanceof Error ? error : new Error(String(error))
  const clean = scrubExtra(extra)
  console.error(JSON.stringify({ level: 'error', where: scrub(where), name: e.name, message: scrub(e.message), ...clean }))
  const dsn = process.env.SENTRY_DSN
  if (!dsn) return
  try {
    const sending = sendToSentry(dsn, e, where, clean)
    try {
      after(sending) // keeps the function alive until the send ends (2 s at most), after the response is out
    } catch {
      // outside a request (scripts, tests): the send is already running on its own
    }
  } catch {
    // reporting must never break the caller
  }
}

export function scrub(s: string): string {
  return s
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
    .replace(/\b(sk|rk|whsec|re)_[A-Za-z0-9_]{8,}/g, '[secret]')
    .slice(0, 500)
}

function scrubExtra(extra: Extra): Extra {
  const out: Extra = {}
  for (const [k, v] of Object.entries(extra)) out[scrub(k)] = typeof v === 'string' ? scrub(v) : v
  return out
}

/** https://<key>@<host>[/<path>]/<project> → where envelopes go and the key that signs them. Null if malformed. */
export function parseDsn(dsn: string): { url: string; key: string } | null {
  try {
    const u = new URL(dsn)
    const parts = u.pathname.split('/').filter(Boolean)
    const project = parts.pop()
    if (u.protocol !== 'https:' || !u.username || !project || !/^\d+$/.test(project)) return null
    const prefix = parts.length ? `/${parts.join('/')}` : ''
    return { url: `https://${u.host}${prefix}/api/${project}/envelope/`, key: decodeURIComponent(u.username) }
  } catch {
    return null
  }
}

/** One error event to Sentry. Never throws (the promise always resolves) and gives up after 2 s. */
export async function sendToSentry(dsn: string, e: Error, where: string, extra: Extra): Promise<void> {
  const target = parseDsn(dsn)
  if (!target) return
  const ctrl = new AbortController()
  const timer = setTimeout(() => ctrl.abort(), 2000)
  try {
    const eventId = crypto.randomUUID().replace(/-/g, '')
    const tags: Record<string, string> = { where: scrub(where).slice(0, 200), env: process.env.VERCEL_ENV || process.env.NODE_ENV || 'unknown' }
    if (process.env.VERCEL_GIT_COMMIT_SHA) tags.release = process.env.VERCEL_GIT_COMMIT_SHA
    const event = {
      event_id: eventId,
      timestamp: Date.now() / 1000,
      platform: 'node',
      level: 'error',
      exception: { values: [{ type: scrub(e.name), value: scrub(e.message) }] },
      tags,
      extra: scrubExtra(extra),
    }
    const body = `${JSON.stringify({ event_id: eventId, sent_at: new Date().toISOString() })}\n{"type":"event"}\n${JSON.stringify(event)}\n`
    await fetch(target.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-sentry-envelope',
        'x-sentry-auth': `Sentry sentry_version=7, sentry_key=${target.key}, sentry_client=kinlo-observe/1.0`,
      },
      body,
      signal: ctrl.signal,
    })
  } catch {
    // Sentry down or slow: the console line above is still there
  } finally {
    clearTimeout(timer)
  }
}
