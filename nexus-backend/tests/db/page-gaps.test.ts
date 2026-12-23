import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Db, apply, fails, freshDb, hasPg, liveCreator, makeAdmin, makeUser } from './helpers'

const MSG = 'Hello, we are getting married in June and would love a short film of the day.'

describe.skipIf(!hasPg)('page gaps (0008): moderation names, hide notes, thread review state, creator reviews, claims, saved ids', () => {
  let db: Db
  let admin: string
  let creatorA: { userId: string; creatorId: string }
  let creatorB: { userId: string; creatorId: string }

  const one = async (sql: string, args: unknown[]) => (await db.svc.query(sql, args)).rows[0].r
  const inquire = async (client: string, creator: string) =>
    (await db.svc.query(`select public.send_inquiry($1, $2, 'Sam', '2027-06-14', true, '$500', null, null, $3, null) as id`, [client, creator, MSG])).rows[0].id as string
  const reply = (creatorUser: string, inquiry: string) => db.svc.query(`select public.post_message($1, $2, 'Happy to help!')`, [creatorUser, inquiry])
  const age = (inquiry: string, days: number) => db.root.query(`update public.inquiries set created_at = now() - make_interval(days => $2) where id = $1`, [inquiry, days])
  const thread = (user: string, inquiry: string) => one('select public.inquiry_thread($1, $2, null, 50) as r', [user, inquiry])
  const review = (user: string, inquiry: string) => db.svc.query(`select public.submit_review($1, $2, 4, 'Lovely to work with', null) as id`, [user, inquiry])
  const queue = (who: string | null) => one('select public.admin_moderation_queue($1) as r', [who])

  beforeAll(async () => {
    db = await freshDb()
    admin = await makeAdmin(db)
    creatorA = await liveCreator(db, admin)
    creatorB = await liveCreator(db, admin)
    await db.root.query(`update public.creators set display_name = 'Maya Films' where id = $1`, [creatorA.creatorId])
  })
  afterAll(() => db.close())

  it('browsers cannot call any of the new or replaced functions; the server can', async () => {
    for (const fn of [
      'admin_moderation_queue(uuid)',
      'admin_list_creators(uuid, text, text, int, int)',
      'inquiry_thread(uuid, uuid, uuid, int)',
      'creator_reviews(uuid, int, int)',
      'delete_claim(uuid, uuid)',
      'list_saved_ids(uuid)',
    ]) {
      for (const role of ['anon', 'authenticated']) {
        const r = await db.root.query(`select has_function_privilege($1, $2, 'execute') as ok`, [role, `public.${fn}`])
        expect(r.rows[0].ok, `${role} ${fn}`).toBe(false)
      }
      const s = await db.root.query(`select has_function_privilege('service_role', $1, 'execute') as ok`, [`public.${fn}`])
      expect(s.rows[0].ok, `service_role ${fn}`).toBe(true)
    }
  })

  describe('admin_moderation_queue', () => {
    it('refuses anyone who is not an admin', async () => {
      await fails(queue(creatorA.userId), 'forbidden')
      await fails(queue(null), 'forbidden')
      await fails(queue(await makeUser(db)), 'forbidden')
    })

    it('every item names its creator; a report names the creator it is about', async () => {
      const media = (await db.root.query(
        `insert into public.media (creator_id, kind, storage_path) values ($1::uuid, 'image', $2) returning id`,
        [creatorA.creatorId, `${creatorA.creatorId}/${crypto.randomUUID()}.jpg`],
      )).rows[0].id
      const claim = (await db.svc.query(`select public.add_claim($1, 'FAA Part 107') as id`, [creatorA.userId])).rows[0].id
      const client = await makeUser(db, { ageDays: 60 })
      const inq = await inquire(client, creatorA.creatorId)
      await reply(creatorA.userId, inq)
      await age(inq, 10)
      const rev = (await review(client, inq)).rows[0].id
      const msg = (await db.root.query('select id from public.messages where inquiry_id = $1 order by created_at limit 1', [inq])).rows[0].id
      const report = async (type: string, target: string) =>
        (await db.svc.query(`select public.submit_report($1, $2, $3, 'This looks wrong to me') as id`, [client, type, target])).rows[0].id as string
      const rCreator = await report('creator', creatorB.creatorId)
      const rMedia = await report('media', media)
      const rReview = await report('review', rev)
      const rMessage = await report('message', msg)
      const rInquiry = await report('inquiry', inq)
      const rGone = await report('creator', '00000000-0000-4000-8000-000000000000')

      const q = await queue(admin)
      const mine = (list: Array<{ id: string }>, id: string) => list.find((x) => x.id === id) as Record<string, any>
      const nameA = { id: creatorA.creatorId, display_name: 'Maya Films', slug: expect.any(String), status: 'trialing' }
      expect(mine(q.media, media).creator).toEqual(nameA)
      expect(mine(q.media, media).storage_path).toMatch(new RegExp(`^${creatorA.creatorId}/`))
      expect(mine(q.claims, claim).creator).toEqual(nameA)
      expect(mine(q.reviews, rev).creator).toEqual(nameA)
      expect(mine(q.reviews, rev)).toHaveProperty('suspect')
      expect(mine(q.reports, rCreator).creator.id).toBe(creatorB.creatorId)
      for (const r of [rMedia, rReview, rMessage, rInquiry]) expect(mine(q.reports, r).creator.id).toBe(creatorA.creatorId)
      expect(mine(q.reports, rGone).creator).toBeNull()
      // no sign-in emails or reviewer identities in the queue
      expect(JSON.stringify(q)).not.toContain('@')
      expect(JSON.stringify(q)).not.toContain(client)

      // handled items leave the queue
      await db.svc.query(`select public.moderate_media($1, $2, 'approved')`, [admin, media])
      await db.svc.query(`select public.verify_claim($1, $2, true)`, [admin, claim])
      const after = await queue(admin)
      expect(after.media.map((m: { id: string }) => m.id)).not.toContain(media)
      expect(after.claims.map((m: { id: string }) => m.id)).not.toContain(claim)
    })
  })

  describe('admin_list_creators: hide note', () => {
    const row = async (id: string) =>
      (await one('select public.admin_list_creators($1, null, null, 50, 0) as r', [admin])).items.find((i: { id: string }) => i.id === id)

    it('shows the reason typed on the latest hide, only while hidden by an admin', async () => {
      const c = await liveCreator(db, admin)
      expect((await row(c.creatorId)).hidden_note).toBeNull()
      await db.svc.query(`select public.admin_set_hidden($1, $2, true, 'Fake portfolio')`, [admin, c.creatorId])
      await db.svc.query(`select public.admin_set_hidden($1, $2, false, null)`, [admin, c.creatorId])
      await db.svc.query(`select public.admin_set_hidden($1, $2, true, 'Copied images')`, [admin, c.creatorId])
      const hidden = await row(c.creatorId)
      expect(hidden.status).toBe('hidden')
      expect(hidden.hidden_reason).toBe('admin')
      expect(hidden.hidden_note).toBe('Copied images')
      expect(hidden.hidden_at).toBeTruthy()
      await db.svc.query(`select public.admin_set_hidden($1, $2, false, null)`, [admin, c.creatorId])
      expect((await row(c.creatorId)).hidden_note).toBeNull()
      // hidden with no reason typed: null, not an empty string
      await db.svc.query(`select public.admin_set_hidden($1, $2, true, '  ')`, [admin, c.creatorId])
      expect((await row(c.creatorId)).hidden_note).toBeNull()
    })

    it('still refuses non-admins and keeps the 0006 fields', async () => {
      await fails(one('select public.admin_list_creators($1, null, null, 50, 0) as r', [creatorA.userId]), 'forbidden')
      const r = await row(creatorA.creatorId)
      for (const k of ['email', 'status', 'hidden_reason', 'stripe_status', 'trial_ends_at', 'hidden_note', 'hidden_at']) expect(r).toHaveProperty(k)
    })
  })

  describe('inquiry_thread: other.id and review state', () => {
    it('the client sees the creator id; the creator view is unchanged and has no review block', async () => {
      const client = await makeUser(db, { ageDays: 60 })
      const inq = await inquire(client, creatorA.creatorId)
      const asClient = await thread(client, inq)
      expect(asClient.other.id).toBe(creatorA.creatorId)
      const asCreator = await thread(creatorA.userId, inq)
      expect(asCreator.other).toEqual({ name: 'Sam' })
      expect(asCreator.review).toBeNull()
      await fails(thread(await makeUser(db), inq), 'not_found')
    })

    it('matches submit_review: no reply, too early, ready, already reviewed', async () => {
      const client = await makeUser(db, { ageDays: 60 })
      const inq = await inquire(client, creatorA.creatorId)
      expect((await thread(client, inq)).review).toEqual({ already_reviewed: false, status: null, eligible_from: null, can_review_now: false, reason: 'not_eligible' })
      await reply(creatorA.userId, inq)
      await age(inq, 2)
      const early = (await thread(client, inq)).review
      expect(early).toMatchObject({ already_reviewed: false, can_review_now: false, reason: 'too_early' })
      const from = new Date(early.eligible_from).getTime()
      expect(Math.abs(from - (Date.now() + 5 * 86400_000))).toBeLessThan(120_000) // created 2 days ago + 7 days
      await fails(review(client, inq), 'too_early')
      await age(inq, 10)
      expect((await thread(client, inq)).review).toMatchObject({ can_review_now: true, reason: null, already_reviewed: false })
      await review(client, inq)
      expect((await thread(client, inq)).review).toMatchObject({ already_reviewed: true, status: 'pending', can_review_now: false, reason: 'already_reviewed' })
    })

    it('a new account waits 7 days from sign-up, not just from the inquiry', async () => {
      const client = await makeUser(db, { ageDays: 1 })
      const inq = await inquire(client, creatorA.creatorId)
      await reply(creatorA.userId, inq)
      await age(inq, 30)
      const r = (await thread(client, inq)).review
      expect(r.reason).toBe('too_early')
      expect(new Date(r.eligible_from).getTime()).toBeGreaterThan(Date.now() + 5 * 86400_000)
      await fails(review(client, inq), 'too_early')
    })

    it('a blocked client is told not_eligible, never "blocked"', async () => {
      const client = await makeUser(db, { ageDays: 60 })
      const inq = await inquire(client, creatorA.creatorId)
      await reply(creatorA.userId, inq)
      await age(inq, 10)
      await db.svc.query('select public.block_sender($1, $2)', [creatorA.userId, inq])
      const t = await thread(client, inq)
      expect(t.inquiry.status).toBe('closed')
      expect(t.review).toMatchObject({ reason: 'not_eligible', can_review_now: false, eligible_from: null })
      expect(JSON.stringify(t)).not.toContain('blocked')
      await fails(review(client, inq), 'not_eligible')
    })
  })

  describe('creator_reviews', () => {
    const list = (user: string, limit = 20, offset = 0) => one('select public.creator_reviews($1, $2, $3) as r', [user, limit, offset])

    it('only my own reviews, with dispute state and no private fields', async () => {
      const c = await liveCreator(db, admin)
      const other = await liveCreator(db, admin)
      const ids: string[] = []
      for (const target of [c, c, other]) {
        const client = await makeUser(db, { ageDays: 60 })
        const inq = await inquire(client, target.creatorId)
        await reply(target.userId, inq)
        await age(inq, 10)
        ids.push((await review(client, inq)).rows[0].id)
      }
      const r = await list(c.userId)
      expect(r.total).toBe(2)
      expect(r.items.map((i: { id: string }) => i.id).sort()).toEqual([ids[0], ids[1]].sort())
      expect(r.items[0]).toMatchObject({ rating: 4, body: 'Lovely to work with', status: 'pending', client_name: 'Sam', disputed: false, can_dispute: true, dispute_open: false })
      expect(r.items[0]).not.toHaveProperty('suspect')
      expect(r.items[0]).not.toHaveProperty('author_user_id')
      expect(JSON.stringify(r)).not.toContain('@')
      expect(r.published).toEqual({ count: 0, average: null })

      await db.svc.query(`select public.moderate_review($1, $2, 'published')`, [admin, ids[0]])
      await db.svc.query(`select public.dispute_review($1, $2, 'Never worked with this person')`, [c.userId, ids[0]])
      const after = await list(c.userId)
      const d = after.items.find((i: { id: string }) => i.id === ids[0])
      expect(d).toMatchObject({ status: 'published', disputed: true, dispute_open: true, can_dispute: false, dispute_reason: 'Never worked with this person' })
      expect(after.published).toEqual({ count: 1, average: 4 })
      // a second dispute and someone else's review are refused by dispute_review
      await fails(db.svc.query(`select public.dispute_review($1, $2, 'again please')`, [c.userId, ids[0]]), 'not_found')
      await fails(db.svc.query(`select public.dispute_review($1, $2, 'not mine at all')`, [c.userId, ids[2]]), 'not_found')
      // paging is capped at 50
      expect((await list(c.userId, 500, 0)).items.length).toBeLessThanOrEqual(50)
      expect((await list(c.userId, 1, 1)).items).toHaveLength(1)
    })

    it('someone without a creator profile gets not_a_creator; no id means unauthenticated', async () => {
      await fails(list(await makeUser(db)), 'not_a_creator')
      await fails(list(null as unknown as string), 'unauthenticated')
    })
  })

  describe('delete_claim', () => {
    const del = (user: string, id: string) => db.svc.query('select public.delete_claim($1, $2)', [user, id])
    const add = async (user: string, claim: string) => (await db.svc.query('select public.add_claim($1, $2) as id', [user, claim])).rows[0].id as string

    it('deletes only my own claim; others and unknown ids are not_found', async () => {
      const mine = await add(creatorA.userId, 'Licensed drone pilot')
      const theirs = await add(creatorB.userId, 'Licensed drone pilot')
      await fails(del(creatorA.userId, theirs), 'not_found')
      await fails(del(creatorA.userId, '00000000-0000-4000-8000-000000000000'), 'not_found')
      await fails(del(await makeUser(db), mine), 'not_a_creator')
      expect((await db.root.query('select count(*)::int as n from public.creator_claims where id = any($1)', [[mine, theirs]])).rows[0].n).toBe(2)
      await del(creatorA.userId, mine)
      await fails(del(creatorA.userId, mine), 'not_found') // twice
      expect((await db.root.query('select count(*)::int as n from public.creator_claims where id = $1', [theirs])).rows[0].n).toBe(1)
    })

    it('a rejected applicant cannot edit claims', async () => {
      const u = await makeUser(db)
      await apply(db, u)
      const id = await add(u, 'Some claim')
      await db.svc.query(`select public.reject_application($1, (select id from public.creators where user_id = $2), 'Portfolio link broken')`, [admin, u])
      await fails(del(u, id), 'invalid_state')
    })

    it('browsers still cannot delete claims directly', async () => {
      const id = await add(creatorA.userId, 'Another claim')
      await db.asUser(creatorA.userId, async (c) => {
        await fails(c.query('delete from public.creator_claims where id = $1', [id]), /permission denied/)
      })
    })
  })

  describe('list_saved_ids', () => {
    it('only my saves, newest first, capped at 1000 with the true total', async () => {
      const me = await makeUser(db)
      const someone = await makeUser(db)
      await db.svc.query('select public.set_save($1, $2, true)', [me, creatorA.creatorId])
      await db.root.query(`update public.saves set created_at = now() - interval '1 hour' where user_id = $1`, [me])
      await db.svc.query('select public.set_save($1, $2, true)', [me, creatorB.creatorId])
      await db.svc.query('select public.set_save($1, $2, true)', [someone, creatorA.creatorId])
      expect(await one('select public.list_saved_ids($1) as r', [me])).toEqual({ total: 2, ids: [creatorB.creatorId, creatorA.creatorId], truncated: false })
      expect(await one('select public.list_saved_ids($1) as r', [await makeUser(db)])).toEqual({ total: 0, ids: [], truncated: false })
      await fails(one('select public.list_saved_ids($1) as r', [null]), 'unauthenticated')

      // 1005 saves (written directly; set_save itself stops at 500)
      const bulk = await makeUser(db)
      await db.root.query(`
        with u as (
          insert into auth.users (email, email_confirmed_at) select 'bulk' || g || '_' || gen_random_uuid() || '@example.com', now()
            from generate_series(1, 1005) g returning id),
        c as (
          insert into public.creators (user_id, slug, display_name, category_slug, city, status)
          select id, 'bulk-' || replace(id::text, '-', ''), 'Bulk Creator', 'film', 'Austin', 'trialing' from u returning id)
        insert into public.saves (user_id, creator_id) select $1, id from c`, [bulk])
      const big = await one('select public.list_saved_ids($1) as r', [bulk])
      expect(big.total).toBe(1005)
      expect(big.ids).toHaveLength(1000)
      expect(big.truncated).toBe(true)
    })
  })
})
