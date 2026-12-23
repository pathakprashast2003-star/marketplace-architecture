import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseDsn, report, scrub, sendToSentry } from '@/lib/observe'

const DSN = 'https://abc123public@o42.ingest.sentry.io/4507'
const flush = () => new Promise((r) => setTimeout(r, 0))

describe('Sentry DSN parsing', () => {
  it('turns a DSN into the envelope endpoint and key', () => {
    expect(parseDsn(DSN)).toEqual({ url: 'https://o42.ingest.sentry.io/api/4507/envelope/', key: 'abc123public' })
    expect(parseDsn('https://k@sentry.example.com:8443/sub/path/12')).toEqual({ url: 'https://sentry.example.com:8443/sub/path/api/12/envelope/', key: 'k' })
  })
  it('refuses malformed DSNs without throwing', () => {
    for (const bad of ['', 'not a url', 'https://o42.ingest.sentry.io/4507', 'https://k@host/', 'https://k@host/abc', 'http://k@host/1', 'javascript:alert(1)', 'ftp://k@host/1']) {
      expect(parseDsn(bad), bad).toBeNull()
    }
  })
})

describe('report() → Sentry', () => {
  let fetchMock: ReturnType<typeof vi.fn>
  beforeEach(() => {
    fetchMock = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetchMock)
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  it('no DSN: logs only, never calls fetch', async () => {
    vi.stubEnv('SENTRY_DSN', '')
    report(new Error('boom'), 'test')
    await flush()
    expect(fetchMock).not.toHaveBeenCalled()
    expect(console.error).toHaveBeenCalledOnce()
  })

  it('invalid DSN: no send, no throw', async () => {
    vi.stubEnv('SENTRY_DSN', 'garbage')
    expect(() => report(new Error('boom'), 'test')).not.toThrow()
    await flush()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sends a scrubbed error event with the right auth, tags and extras, and no personal data', async () => {
    vi.stubEnv('SENTRY_DSN', DSN)
    vi.stubEnv('VERCEL_ENV', 'production')
    vi.stubEnv('VERCEL_GIT_COMMIT_SHA', 'deadbeef')
    const secret = 'sk_live_' + 'A'.repeat(24)
    report(new Error(`charge failed for jane.doe@example.com with ${secret}`), 'POST /api/x', {
      creatorId: 'c-1',
      note: 'contact bob@example.org',
      key: `whsec_${'b'.repeat(20)}`,
      n: 3,
      ok: true,
      none: null,
    })
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://o42.ingest.sentry.io/api/4507/envelope/')
    expect(init.method).toBe('POST')
    expect((init.headers as Record<string, string>)['x-sentry-auth']).toMatch(/^Sentry sentry_version=7, sentry_key=abc123public, /)
    expect(init.signal).toBeInstanceOf(AbortSignal)
    const body = String(init.body)
    expect(body).not.toMatch(/@example\.(com|org)|jane|bob|sk_live|whsec_/)
    const [header, item, eventLine, rest] = body.split('\n')
    expect(rest).toBe('')
    const event = JSON.parse(eventLine!)
    expect(JSON.parse(header!).event_id).toBe(event.event_id)
    expect(JSON.parse(item!)).toEqual({ type: 'event' })
    expect(event).toMatchObject({
      level: 'error',
      exception: { values: [{ type: 'Error', value: 'charge failed for [email] with [secret]' }] },
      tags: { where: 'POST /api/x', env: 'production', release: 'deadbeef' },
      extra: { creatorId: 'c-1', note: 'contact [email]', key: '[secret]', n: 3, ok: true, none: null },
    })
    expect(event.event_id).toMatch(/^[0-9a-f]{32}$/)
    // only these keys: no request, user, server_name, breadcrumbs or stack
    expect(Object.keys(event).sort()).toEqual(['event_id', 'exception', 'extra', 'level', 'platform', 'tags', 'timestamp'])
    // the log line is scrubbed the same way
    const logged = String((console.error as unknown as { mock: { calls: unknown[][] } }).mock.calls[0]![0])
    expect(logged).not.toMatch(/@example\.|sk_live|whsec_/)
  })

  it('without VERCEL_* uses NODE_ENV and leaves release out; non-Error values are reported too', async () => {
    vi.stubEnv('SENTRY_DSN', DSN)
    vi.stubEnv('VERCEL_ENV', '')
    vi.stubEnv('VERCEL_GIT_COMMIT_SHA', '')
    report({ weird: 'object' }, 'cron.x')
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
    const event = JSON.parse(String((fetchMock.mock.calls[0] as [string, RequestInit])[1].body).split('\n')[2]!)
    expect(event.tags).toEqual({ where: 'cron.x', env: process.env.NODE_ENV })
    expect(event.exception.values[0]).toEqual({ type: 'Error', value: '[object Object]' })
  })

  it('every report is sent (no dedupe)', async () => {
    vi.stubEnv('SENTRY_DSN', DSN)
    report(new Error('same'), 'w')
    report(new Error('same'), 'w')
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
  })

  it('fetch failing (rejecting or throwing at once) is swallowed', async () => {
    vi.stubEnv('SENTRY_DSN', DSN)
    fetchMock.mockImplementationOnce(async () => {
      throw new Error('network down')
    })
    fetchMock.mockImplementationOnce((() => {
      throw new TypeError('sync throw')
    }) as never)
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    expect(() => report(new Error('a'), 'w')).not.toThrow()
    expect(() => report(new Error('b'), 'w')).not.toThrow()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
    await flush()
    process.off('unhandledRejection', unhandled)
    expect(unhandled).not.toHaveBeenCalled()
  })

  it('a Sentry that never answers is abandoned after 2 seconds; report() itself returns at once', async () => {
    vi.useFakeTimers()
    let signal: AbortSignal | undefined
    fetchMock.mockImplementation((_u: string, init: RequestInit) => {
      signal = init.signal as AbortSignal
      return new Promise((_, reject) => signal!.addEventListener('abort', () => reject(new Error('aborted'))))
    })
    const p = sendToSentry(DSN, new Error('slow'), 'w', {})
    let done = false
    void p.then(() => (done = true))
    await vi.advanceTimersByTimeAsync(1999)
    expect(done).toBe(false)
    expect(signal?.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(signal?.aborted).toBe(true)
    await expect(p).resolves.toBeUndefined()

    vi.stubEnv('SENTRY_DSN', DSN)
    const t0 = performance.now()
    expect(report(new Error('x'), 'w')).toBeUndefined() // nothing to await: never blocks the response
    expect(performance.now() - t0).toBeLessThan(50)
    await vi.advanceTimersByTimeAsync(2000)
  })

  it('scrub still trims to 500 characters', () => {
    expect(scrub('x'.repeat(900))).toHaveLength(500)
  })
})
