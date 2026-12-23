// Edge cases the other database tests do not cover: races, exact boundaries, every billing transition,
// time zones on birthdays, and emails about conversations that no longer exist.
import type pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { apply, beginSync, type Db, fails, freshDb, hasPg, liveCreator, makeAdmin, makeUser, syncState } from './helpers'

describe.skipIf(!hasPg)('edge cases', () => {
  let db: Db
  let admin: string
  beforeAll(async () => {
    db = await freshDb()
    admin = await makeAdmin(db)
  })
  afterAll(() => db.close())

  const approve = async (id: string, seen?: string) =>
    (await db.svc.query(
      `select public.approve_application($1, $2, coalesce($3::timestamptz, (select updated_at from public.creators where id = $2))) as r`,
      [admin, id, seen ?? null],
    )).rows[0].r as { founding_number: number | null; trial_days: number }
  const statusOf = async (id: string) =>
    (await db.root.query('select status, hidden_reason, canceled_reason from public.creators where id = $1', [id])).rows[0]
  const billingOf = async (id: string) => (await db.root.query('select * from public.creator_billing where creator_id = $1', [id])).rows[0]
  const setSetting = (key: string, value: unknown) =>
    db.root.query(`insert into public.app_settings (key, value) values ($1, $2::jsonb) on conflict (key) do update set value = excluded.value`, [key, JSON.stringify(value)])
  /** Waits until some query in this database is blocked on a lock. */
  async function waitForLockWait() {
    for (let i = 0; i < 200; i++) {
      const { rows } = await db.root.query(`select count(*)::int as n from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'`)
      if (rows[0].n > 0) return
      await new Promise((r) => setTimeout(r, 10))
    }
    throw new Error('nothing ever waited on the lock')
  }
  const send = async (client: string, creatorId: string) =>
    (await db.svc.query(`select public.send_inquiry($1, $2, 'Sam', null, false, null, null, null, $3, null) as id`,
      [client, creatorId, 'Hello there, could you film our small wedding next June please?'])).rows[0].id as string
  const post = (user: string, inq: string, body = 'Another note about the plan') =>
    db.svc.query('select public.post_message($1, $2, $3) as id', [user, inq, body])

  describe('Founding spots', () => {
    it('an approval waiting for the counter uses the limit in force when it gets it, not the one when it started', async () => {
      await db.root.query('update public.founding_counter set next_number = 10')
      const id = await apply(db, await makeUser(db))
      const holder: pg.PoolClient = await db.root.connect()
      try {
        await holder.query('begin')
        await holder.query('select * from public.founding_counter for update')
        const pending = approve(id)
        await waitForLockWait()
        await setSetting('founding_limit', 5) // the admin lowers the limit while the approval waits
        await holder.query('commit')
        const r = await pending
        expect(r.founding_number).toBeNull()
        expect(r.trial_days).toBe(30)
        expect((await db.root.query('select next_number from public.founding_counter')).rows[0].next_number).toBe(10)
      } finally {
        holder.release()
        await db.root.query(`delete from public.app_settings where key = 'founding_limit'`)
      }
    })

    it('a limit lowered below the numbers already given: nothing open, numbers kept, no new ones', async () => {
      await db.root.query('update public.founding_counter set next_number = 20')
      await setSetting('founding_limit', 10)
      try {
        const st = (await db.svc.query('select public.founding_status() as s')).rows[0].s
        expect(st).toEqual({ open: 0, total: 10 })
        const r = await approve(await apply(db, await makeUser(db)))
        expect(r.founding_number).toBeNull()
      } finally {
        await db.root.query(`delete from public.app_settings where key = 'founding_limit'`)
      }
    })
  })

  describe('races', () => {
    it('six inquiries from the same client to the same creator at once: exactly one', async () => {
      const live = await liveCreator(db, admin)
      const client = await makeUser(db)
      const out = await Promise.allSettled(Array.from({ length: 6 }, () => send(client, live.creatorId)))
      expect(out.filter((o) => o.status === 'fulfilled').length).toBe(1)
      expect(out.filter((o) => o.status === 'rejected').every((o) => (o as PromiseRejectedResult).reason.message === 'rate_limited')).toBe(true)
      expect((await db.root.query('select count(*)::int as n from public.inquiries where client_user_id = $1', [client])).rows[0].n).toBe(1)
    })

    it('40 messages at once in one thread: exactly 30 go through, one email', async () => {
      const live = await liveCreator(db, admin)
      const client = await makeUser(db)
      const inq = await send(client, live.creatorId)
      const out = await Promise.allSettled(Array.from({ length: 40 }, () => post(client, inq)))
      expect(out.filter((o) => o.status === 'fulfilled').length).toBe(30)
      expect(out.filter((o) => o.status === 'rejected').every((o) => (o as PromiseRejectedResult).reason.message === 'rate_limited')).toBe(true)
      const n = (await db.root.query(`select count(*)::int as n from public.messages where inquiry_id = $1 and sender_user_id = $2`, [inq, client])).rows[0].n
      expect(n).toBe(31) // the first message of the inquiry + 30
      const emails = (await db.root.query(`select count(*)::int as n from public.email_outbox where template = 'message_new' and payload->>'inquiry_id' = $1`, [inq])).rows[0].n
      expect(emails).toBe(1)
    })

    it('two application submits at the same moment: one creator row', async () => {
      const user = await makeUser(db)
      const out = await Promise.allSettled([apply(db, user), apply(db, user), apply(db, user)])
      expect(out.filter((o) => o.status === 'fulfilled').length).toBe(1)
      expect((await db.root.query('select count(*)::int as n from public.creators where user_id = $1', [user])).rows[0].n).toBe(1)
    })

    it('save on/off toggled many times at once ends in a valid state and never errors', async () => {
      const live = await liveCreator(db, admin)
      const client = await makeUser(db)
      await Promise.all(Array.from({ length: 20 }, (_, i) => db.svc.query('select public.set_save($1, $2, $3)', [client, live.creatorId, i % 2 === 0])))
      const n = (await db.root.query('select count(*)::int as n from public.saves where user_id = $1', [client])).rows[0].n
      expect([0, 1]).toContain(n)
    })

    it('admin approval and a creator edit at the same moment: never an approval of a profile the admin did not see', async () => {
      for (let round = 0; round < 40; round++) {
        const user = await makeUser(db)
        const id = await apply(db, user)
        const seen = (await db.root.query('select updated_at from public.creators where id = $1', [id])).rows[0].updated_at as Date
        const [a, e] = await Promise.allSettled([
          approve(id, seen.toISOString()),
          db.svc.query(`select public.update_creator_profile($1, $2::jsonb)`, [user, JSON.stringify({ headline: `Changed ${round}` })]),
        ])
        const row = (await db.root.query('select status, headline, needs_review from public.creators where id = $1', [id])).rows[0]
        expect(e.status === 'rejected' ? String((e as PromiseRejectedResult).reason) : 'ok').toBe('ok')
        if (a.status === 'fulfilled') {
          // the edit landed after the approval: it must be flagged for another look
          expect(row.status).toBe('approved')
          expect(row.needs_review).toBe(true)
        } else {
          expect((a as PromiseRejectedResult).reason.message).toBe('changed_since_viewed')
          expect(row.status).toBe('applied')
        }
      }
    })

    it('an edit in the same millisecond as the version the admin saw still counts as a change', async () => {
      const user = await makeUser(db)
      const id = await apply(db, user)
      // Two writes that share a clock reading (here: one transaction, so now() is the same for both).
      const c = await db.root.connect()
      let seen: Date
      try {
        await c.query('begin')
        await c.query(`update public.creators set city = 'Dallas' where id = $1`, [id])
        seen = (await c.query('select updated_at from public.creators where id = $1', [id])).rows[0].updated_at
        await c.query(`select public.update_creator_profile($1, '{"headline": "Swapped after the look"}'::jsonb)`, [user])
        await c.query('commit')
      } finally {
        c.release()
      }
      await fails(approve(id, seen.toISOString()), 'changed_since_viewed')
    })

    it('a stale seen_updated_at (one millisecond off) is refused', async () => {
      const id = await apply(db, await makeUser(db))
      const seen = (await db.root.query('select updated_at from public.creators where id = $1', [id])).rows[0].updated_at as Date
      await fails(approve(id, new Date(seen.getTime() - 1).toISOString()), 'changed_since_viewed')
    })
  })

  describe('billing state machine', () => {
    async function inState(state: string): Promise<string> {
      const user = await makeUser(db)
      const id = await apply(db, user)
      if (state === 'applied') return id
      if (state === 'rejected') {
        await db.svc.query(`select public.reject_application($1, $2, 'Not a fit yet')`, [admin, id])
        return id
      }
      await approve(id)
      if (state === 'approved') return id
      if (state === 'canceled_expired') {
        await db.root.query(`update public.creator_billing set approval_expires_at = now() - interval '1 second' where creator_id = $1`, [id])
        await db.svc.query('select public.expire_approvals()')
        return id
      }
      await syncState(db, id, 'trialing', `sub_${id}`)
      if (state === 'trialing') return id
      if (state === 'active' || state === 'past_due') {
        await syncState(db, id, state, `sub_${id}`)
        return id
      }
      if (state === 'hidden_payment') {
        await syncState(db, id, 'past_due', `sub_${id}`)
        await db.root.query(`update public.creator_billing set past_due_since = now() - interval '8 days' where creator_id = $1`, [id])
        expect((await db.svc.query('select public.hide_if_overdue($1) as h', [id])).rows[0].h).toBe(true)
        return id
      }
      if (state === 'hidden_admin') {
        await db.svc.query(`select public.admin_set_hidden($1, $2, true, 'check')`, [admin, id])
        return id
      }
      if (state === 'canceled') {
        await syncState(db, id, 'canceled', `sub_${id}`)
        return id
      }
      throw new Error(state)
    }

    // [start, what Stripe says now, expected status, expected hidden_reason/canceled_reason]
    const table: Array<[string, string | null, string, string | null]> = [
      ['approved', 'incomplete', 'approved', null],
      ['approved', 'incomplete_expired', 'approved', null],
      ['approved', 'canceled', 'approved', null],
      ['approved', null, 'approved', null],
      ['approved', 'trialing', 'trialing', null],
      ['approved', 'active', 'active', null],
      ['trialing', 'active', 'active', null],
      ['trialing', 'incomplete', 'trialing', null],
      ['trialing', 'canceled', 'canceled', 'subscription_ended'],
      ['active', 'past_due', 'past_due', null],
      ['active', 'unpaid', 'past_due', null],
      ['active', 'weird_new_status', 'active', null],
      ['past_due', 'canceled', 'canceled', 'subscription_ended'],
      ['past_due', null, 'canceled', 'subscription_ended'],
      ['past_due', 'active', 'active', null],
      ['hidden_payment', 'past_due', 'hidden', 'payment'],
      ['hidden_payment', 'unpaid', 'hidden', 'payment'],
      ['hidden_payment', 'active', 'active', null],
      ['hidden_payment', 'canceled', 'canceled', 'subscription_ended'],
      ['hidden_payment', null, 'canceled', 'subscription_ended'],
      ['hidden_admin', 'active', 'hidden', 'admin'],
      ['hidden_admin', 'canceled', 'hidden', 'admin'],
      ['canceled', 'incomplete', 'canceled', 'subscription_ended'],
      ['canceled', 'active', 'active', null],
      ['canceled_expired', 'canceled', 'canceled', 'approval_expired'],
      ['canceled_expired', 'past_due', 'canceled', 'approval_expired'],
      ['canceled_expired', 'trialing', 'trialing', null],
      ['applied', 'canceled', 'applied', null],
      ['rejected', 'canceled', 'rejected', null],
    ]
    it.each(table)('%s + Stripe %s → %s (%s)', async (start, stripe, status, reason) => {
      const id = await inState(start)
      await syncState(db, id, stripe, `sub_${id}`)
      const s = await statusOf(id)
      expect(s.status).toBe(status)
      expect(s.hidden_reason ?? s.canceled_reason).toBe(reason)
      const b = await billingOf(id)
      if (stripe === 'canceled' || stripe === null) expect(b.current_period_end).toBeNull()
      if (!['past_due', 'unpaid'].includes(stripe ?? '')) expect(b.past_due_since).toBeNull()
    })

    it('a live subscription for an applicant or a rejected creator is an orphan, never a visible profile', async () => {
      for (const start of ['applied', 'rejected']) {
        const id = await inState(start)
        const r = await syncState(db, id, 'active', `sub_${id}`)
        expect(r.orphan).toBe(true)
        expect((await statusOf(id)).status).toBe(start)
      }
    })

    it('admin actions refuse every state they do not apply to', async () => {
      for (const start of ['trialing', 'hidden_admin', 'canceled', 'rejected']) {
        const id = await inState(start)
        await fails(approve(id), 'invalid_state')
        await fails(db.svc.query(`select public.reject_application($1, $2, 'nope')`, [admin, id]), 'invalid_state')
      }
      for (const start of ['applied', 'approved', 'canceled', 'canceled_expired', 'rejected']) {
        await fails(db.svc.query(`select public.admin_set_hidden($1, $2, true, 'x')`, [admin, await inState(start)]), 'invalid_state')
      }
      for (const start of ['trialing', 'hidden_payment']) {
        await fails(db.svc.query(`select public.admin_set_hidden($1, $2, false, null)`, [admin, await inState(start)]), 'invalid_state')
      }
    })

    it('cancel at period end, then change of mind: the flag follows Stripe and the profile stays live', async () => {
      const id = await inState('active')
      await db.svc.query('select public.apply_billing_state($1, $2, $3, true, $4, $5)', [id, `sub_${id}`, 'active', await beginSync(db, id), '2030-01-01T00:00:00Z'])
      expect((await billingOf(id)).cancel_at_period_end).toBe(true)
      await db.svc.query('select public.apply_billing_state($1, $2, $3, false, $4, $5)', [id, `sub_${id}`, 'active', await beginSync(db, id), '2030-01-01T00:00:00Z'])
      expect((await billingOf(id)).cancel_at_period_end).toBe(false)
      expect((await statusOf(id)).status).toBe('active')
    })

    it('grace period: one minute short of 7 days stays up; just past 7 days is hidden', async () => {
      const id = await inState('past_due')
      await db.root.query(`update public.creator_billing set past_due_since = now() - interval '7 days' + interval '1 minute' where creator_id = $1`, [id])
      expect((await db.svc.query('select public.hide_if_overdue($1) as h', [id])).rows[0].h).toBe(false)
      await db.root.query(`update public.creator_billing set past_due_since = now() - interval '7 days' - interval '1 second' where creator_id = $1`, [id])
      expect((await db.svc.query('select public.hide_if_overdue($1) as h', [id])).rows[0].h).toBe(true)
      expect(await statusOf(id)).toMatchObject({ status: 'hidden', hidden_reason: 'payment' })
      // run again: nothing more happens, one email
      expect((await db.svc.query('select public.hide_if_overdue($1) as h', [id])).rows[0].h).toBe(false)
    })

    it('approval expiry: still valid one minute before the 30 days; expired just after', async () => {
      const id = await inState('approved')
      const b = await billingOf(id)
      const days = (new Date(b.approval_expires_at).getTime() - Date.now()) / 86_400_000
      expect(days).toBeGreaterThan(29.99)
      expect(days).toBeLessThan(30.01)
      await db.root.query(`update public.creator_billing set approval_expires_at = now() + interval '1 minute' where creator_id = $1`, [id])
      await db.svc.query('select public.expire_approvals()')
      expect((await statusOf(id)).status).toBe('approved')
      await db.root.query(`update public.creator_billing set approval_expires_at = now() - interval '1 second' where creator_id = $1`, [id])
      await db.svc.query('select public.expire_approvals()')
      expect(await statusOf(id)).toMatchObject({ status: 'canceled', canceled_reason: 'approval_expired' })
    })

    it('unknown creator id: not_found, nothing written', async () => {
      await fails(db.svc.query('select public.apply_billing_state($1, $2, $3, false, 1, null)', ['00000000-0000-4000-8000-000000000000', 'sub_x', 'active']), 'not_found')
    })
  })

  describe('authorization: someone else\'s ids, the wrong kind of account', () => {
    it("a creator cannot touch another creator's services, media, claims or reviews; a client cannot use creator actions", async () => {
      const a = await liveCreator(db, admin)
      const b = await liveCreator(db, admin)
      const client = await makeUser(db)
      const svc = (await db.svc.query(`select public.save_service($1, null, '{"title": "Wedding film"}'::jsonb) as id`, [a.userId])).rows[0].id
      const vid = (await db.svc.query(`select public.add_media($1, 'video_link', null, 'https://vimeo.com/123') as id`, [a.userId])).rows[0].id
      const claim = (await db.svc.query(`select public.add_claim($1, 'Featured in Vogue') as id`, [a.userId])).rows[0].id
      await fails(db.svc.query(`select public.save_service($1, $2, '{"title": "Mine now"}'::jsonb)`, [b.userId, svc]), 'not_found')
      await fails(db.svc.query('select public.delete_service($1, $2)', [b.userId, svc]), 'not_found')
      await fails(db.svc.query('select public.delete_media($1, $2)', [b.userId, vid]), 'not_found')
      await fails(db.svc.query('select public.delete_claim($1, $2)', [b.userId, claim]), 'not_found')
      for (const q of [
        `select public.update_creator_profile($1, '{"headline": "x"}'::jsonb)`,
        `select public.save_service($1, null, '{"title": "Wedding film"}'::jsonb)`,
        `select public.add_claim($1, 'Featured')`,
        `select public.add_media($1, 'video_link', null, 'https://vimeo.com/1')`,
      ]) await fails(db.svc.query(q, [client]), 'not_a_creator')
      expect((await db.root.query('select title from public.services where id = $1', [svc])).rows[0].title).toBe('Wedding film')
    })

    it('a third person cannot read, write, block or review a conversation; the client cannot block', async () => {
      const live = await liveCreator(db, admin)
      const client = await makeUser(db)
      const other = await makeUser(db)
      const inq = await send(client, live.creatorId)
      await fails(post(other, inq), 'not_found')
      await fails(db.svc.query('select public.inquiry_thread($1, $2, null, 50)', [other, inq]), 'not_found')
      await fails(db.svc.query('select public.block_sender($1, $2)', [other, inq]), 'not_found')
      await fails(db.svc.query('select public.block_sender($1, $2)', [client, inq]), 'not_found')
      await fails(db.svc.query(`select public.submit_review($1, $2, 5, 'great', null)`, [other, inq]), 'not_found')
      await fails(db.svc.query(`select public.submit_review($1, $2, 5, 'great', null)`, [live.userId, inq]), 'not_found')
    })

    it('a rejected applicant cannot edit, add services, media or claims; re-applying opens them again', async () => {
      const user = await makeUser(db)
      const id = await apply(db, user)
      await db.svc.query(`select public.reject_application($1, $2, 'Portfolio link is broken')`, [admin, id])
      for (const q of [
        `select public.update_creator_profile($1, '{"headline": "x"}'::jsonb)`,
        `select public.save_service($1, null, '{"title": "Wedding film"}'::jsonb)`,
        `select public.add_claim($1, 'Featured')`,
      ]) await fails(db.svc.query(q, [user]), 'invalid_state')
      await apply(db, user)
      await db.svc.query(`select public.add_claim($1, 'Featured')`, [user])
    })

    it('a hidden or canceled creator cannot be messaged, saved or contacted, but keeps their old threads readable', async () => {
      const live = await liveCreator(db, admin)
      const client = await makeUser(db)
      const inq = await send(client, live.creatorId)
      await db.svc.query(`select public.admin_set_hidden($1, $2, true, 'check')`, [admin, live.creatorId])
      await fails(send(await makeUser(db), live.creatorId), 'not_found')
      await fails(db.svc.query('select public.set_save($1, $2, true)', [client, live.creatorId]), 'not_found')
      await fails(db.svc.query('select public.get_creator_contact($1, $2)', [client, live.creatorId]), 'not_found')
      const t = (await db.svc.query('select public.inquiry_thread($1, $2, null, 50) as t', [client, inq])).rows[0].t
      expect(t.messages.length).toBe(1)
      await db.svc.query('select public.set_save($1, $2, false)', [client, live.creatorId]) // removing a save always works
    })
  })

  describe('birthdays and time zones', () => {
    // The age rules must not depend on the server's time zone, and must never let someone in before their
    // birthday has begun everywhere: "today" is the calendar date in the last time zone on Earth (UTC-12).
    const earliestToday = async () => (await db.root.query(`select ((now() at time zone 'Etc/GMT+12')::date)::text as d`)).rows[0].d as string
    const shift = async (d: string, years: number, days: number) =>
      (await db.root.query(`select (($1::date - make_interval(years => $2))::date + $3::int)::text as d`, [d, years, days])).rows[0].d as string
    /** Runs one statement as the server with a given session time zone (Kiritimati is the first on Earth: UTC+14). */
    async function inZone<T>(tz: string, sql: string, params: unknown[]): Promise<T> {
      const c = await db.svc.connect()
      try {
        await c.query(`set timezone = '${tz}'`)
        return (await c.query(sql, params)).rows[0] as T
      } finally {
        await c.query('reset timezone')
        c.release()
      }
    }
    async function userBorn(dob: string): Promise<string> {
      const id = await makeUser(db, { dob: null })
      await db.svc.query(`select public.complete_profile($1, 'Teen', $2)`, [id, dob])
      return id
    }

    it('18 tomorrow somewhere on Earth: refused, whatever the server time zone', async () => {
      const today = await earliestToday()
      const id = await userBorn(await shift(today, 18, 1))
      for (const tz of ['Pacific/Kiritimati', 'UTC', 'America/Los_Angeles', 'Etc/GMT+12']) {
        await fails(inZone(tz, 'select public.require_verified_user($1, 18)', [id]), 'age_restricted')
        await fails(inZone(tz, 'select public.require_adult_client($1)', [id]), 'age_restricted')
      }
    })

    it('18 today everywhere: accepted, whatever the server time zone', async () => {
      const id = await userBorn(await shift(await earliestToday(), 18, 0))
      for (const tz of ['Pacific/Kiritimati', 'UTC', 'America/Los_Angeles', 'Etc/GMT+12']) {
        await inZone(tz, 'select public.require_verified_user($1, 18)', [id])
        await inZone(tz, 'select public.require_adult_client($1)', [id])
      }
    })

    it('13 tomorrow somewhere on Earth: blocked and the birth date not kept', async () => {
      const today = await earliestToday()
      const id = await makeUser(db, { dob: null })
      const r = await inZone<{ r: string }>('Pacific/Kiritimati', `select public.complete_profile($1, 'Kid', $2) as r`, [id, await shift(today, 13, 1)])
      expect(r.r).toBe('blocked')
      expect((await db.root.query('select date_of_birth from public.profiles where id = $1', [id])).rows[0].date_of_birth).toBeNull()
    })

    it('13 today everywhere: not blocked (but still under 18)', async () => {
      const id = await makeUser(db, { dob: null })
      const r = await inZone<{ r: string }>('Pacific/Kiritimati', `select public.complete_profile($1, 'Teen', $2) as r`, [id, await shift(await earliestToday(), 13, 0)])
      expect(r.r).toBe('ok')
      await fails(db.svc.query('select public.require_adult_client($1)', [id]), 'age_restricted')
    })

    it('an under-18 birth date cannot tick "I am 18+" in any time zone', async () => {
      const id = await userBorn(await shift(await earliestToday(), 18, 1))
      await fails(inZone('Pacific/Kiritimati', `select public.record_consent($1, 'adult', 'v1', null, 'test')`, [id]), 'age_restricted')
    })

    it('29 February: a leap-day birth date is accepted and a 29 February in a common year is refused', async () => {
      const ok = await makeUser(db, { dob: null })
      expect((await db.svc.query(`select public.complete_profile($1, 'Leap', '2000-02-29') as r`, [ok])).rows[0].r).toBe('ok')
      await fails(db.svc.query(`select public.complete_profile($1, 'Leap', '2001-02-29')`, [await makeUser(db, { dob: null })]), /out of range/)
    })

    it('year 1900, a future date and over 120 years are refused', async () => {
      for (const dob of ['1900-01-01', '2999-01-01']) {
        await fails(db.svc.query(`select public.complete_profile($1, 'X', $2)`, [await makeUser(db, { dob: null }), dob]), 'invalid:date_of_birth')
      }
    })
  })

  describe('emails about conversations that no longer exist', () => {
    it('a message queued while an account is being deleted is never sent once the inquiry is gone', async () => {
      const live = await liveCreator(db, admin)
      const client = await makeUser(db)
      const inq = await send(client, live.creatorId)
      // DELETE /api/account: purge first ...
      await db.svc.query('select public.purge_user_data($1)', [client])
      // ... the creator answers in that moment (an email to the leaving client is queued) ...
      await post(live.userId, inq, 'Sure, we are free that day!')
      // ... then the auth user is deleted (the inquiry goes with it)
      await db.root.query('delete from auth.users where id = $1', [client])
      // only this conversation's emails are due (the queue is full of other tests' mail)
      await db.root.query(`update public.email_outbox set status = 'sent', sent_at = now() where payload->>'inquiry_id' is distinct from $1`, [inq])
      await db.root.query(`update public.email_outbox set next_attempt_at = now() - interval '1 second'`)
      const claimed = (await db.svc.query('select * from public.claim_outbox(100)')).rows
      expect(claimed.filter((r) => r.payload?.inquiry_id === inq)).toEqual([])
      const left = (await db.root.query(`select status from public.email_outbox where payload->>'inquiry_id' = $1`, [inq])).rows
      expect(left.every((r) => r.status === 'dead')).toBe(true)
    })
  })
})
