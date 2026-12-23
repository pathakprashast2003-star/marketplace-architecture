import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Db, fails, freshDb, hasPg, liveCreator, makeAdmin, makeUser, apply } from './helpers'

const MSG = 'Hi! We are planning a small wedding and love your films. Are you free?'

describe.skipIf(!hasPg)('reads (0006): inbox, thread, saves, admin tables', () => {
  let db: Db
  let admin: string
  let creatorA: { userId: string; creatorId: string }
  let creatorB: { userId: string; creatorId: string }
  let clientA: string
  let clientB: string
  let inqA: string // clientA -> creatorA
  let inqB: string // clientB -> creatorB

  const send = async (user: string, creator: string, budget: string | null = '$500') =>
    (await db.svc.query(`select public.send_inquiry($1, $2, 'Sam', '2027-06-14', true, $4, '555-0100', 40, $3, null) as id`, [user, creator, MSG, budget])).rows[0].id as string
  const call = async (sql: string, args: unknown[]) => (await db.svc.query(sql, args)).rows[0].r
  const inbox = (user: string, as: string | null = null, status: string | null = null, limit = 20, offset = 0) =>
    call('select public.list_inquiries($1, $2, $3, $4, $5) as r', [user, as, status, limit, offset])
  const thread = (user: string, id: string, before: string | null = null, limit = 50) =>
    call('select public.inquiry_thread($1, $2, $3, $4) as r', [user, id, before, limit])

  beforeAll(async () => {
    db = await freshDb()
    admin = await makeAdmin(db)
    creatorA = await liveCreator(db, admin)
    creatorB = await liveCreator(db, admin)
    clientA = await makeUser(db, { email: 'alice.client@example.com' })
    clientB = await makeUser(db)
    inqA = await send(clientA, creatorA.creatorId)
    inqB = await send(clientB, creatorB.creatorId)
  })
  afterAll(() => db.close())

  describe('list_inquiries', () => {
    it('a client sees only the inquiries they sent, with the creator as the other party', async () => {
      const r = await inbox(clientA)
      expect(r.as).toBe('client')
      expect(r.total).toBe(1)
      expect(r.items.map((i: { id: string }) => i.id)).toEqual([inqA])
      const it0 = r.items[0]
      expect(it0.status).toBe('new')
      expect(it0.other.slug).toMatch(/^[a-z0-9-]+$/)
      expect(it0.other.name).toBe('Test Creator')
      expect(it0.brief).toEqual({ event_date: '2027-06-14', date_flexible: true, budget: '$500', people_count: 40 })
      expect(it0.last_message).toEqual({ preview: MSG, from: 'me' })
      expect(JSON.stringify(r)).not.toContain('@') // no email of anyone
      expect(JSON.stringify(r)).not.toContain('555-0100') // phone only inside the thread
    })

    it('a creator sees only inquiries sent to them, with the client name only', async () => {
      const r = await inbox(creatorA.userId)
      expect(r.as).toBe('creator')
      expect(r.items.map((i: { id: string }) => i.id)).toEqual([inqA])
      expect(r.items[0].other).toEqual({ name: 'Sam' })
      expect(r.items[0].last_message.from).toBe('them')
      const other = await inbox(creatorB.userId)
      expect(other.items.map((i: { id: string }) => i.id)).toEqual([inqB])
    })

    it('a creator can also read the inquiries they sent as a client, and nobody else\'s', async () => {
      const id = await send(creatorB.userId, creatorA.creatorId)
      const asClient = await inbox(creatorB.userId, 'client')
      expect(asClient.items.map((i: { id: string }) => i.id)).toEqual([id])
      const asCreator = await inbox(creatorB.userId, 'creator')
      expect(asCreator.items.map((i: { id: string }) => i.id)).toEqual([inqB])
      await db.root.query('delete from public.inquiries where id = $1', [id])
    })

    it('someone with no creator profile cannot list as a creator', async () => {
      await fails(inbox(clientA, 'creator'), 'not_a_creator')
      await fails(inbox(clientA, 'admin'), 'invalid:as')
      await fails(inbox(clientA, null, 'archived'), 'invalid:status')
      await fails(inbox(null as unknown as string), 'unauthenticated')
    })

    it('previews are cut to 140 characters and the latest message wins', async () => {
      const long = 'x'.repeat(400)
      await db.svc.query('select public.post_message($1, $2, $3)', [creatorA.userId, inqA, long])
      const r = await inbox(clientA)
      expect(r.items[0].last_message.preview).toHaveLength(140)
      expect(r.items[0].last_message.from).toBe('them')
      expect(r.items[0].status).toBe('replied')
    })

    it('a blocked inquiry shows as blocked to the creator and closed to the client', async () => {
      const c = await makeUser(db)
      const id = await send(c, creatorB.creatorId)
      await db.svc.query('select public.block_sender($1, $2)', [creatorB.userId, id])
      const mine = await inbox(c)
      expect(mine.items[0].status).toBe('closed')
      expect((await inbox(c, null, 'blocked')).total).toBe(0)
      expect((await inbox(c, null, 'closed')).total).toBe(1)
      const theirs = await inbox(creatorB.userId, null, 'blocked')
      expect(theirs.items.map((i: { id: string }) => i.id)).toEqual([id])
      expect((await thread(c, id)).inquiry.status).toBe('closed')
      expect((await thread(c, id)).can_reply).toBe(false)
      expect((await thread(creatorB.userId, id)).inquiry.status).toBe('blocked')
    })

    it('pages never exceed 50 rows and report the true total', async () => {
      const ids: string[] = []
      for (let k = 0; k < 55; k++) {
        const { rows } = await db.root.query(
          `insert into public.inquiries (creator_id, client_user_id, client_name, created_at)
           values ($1, $2, 'Bulk', now() - make_interval(mins => $3)) returning id`,
          [creatorA.creatorId, clientB, k + 1],
        )
        ids.push(rows[0].id)
      }
      const r = await inbox(creatorA.userId, null, null, 500, 0)
      expect(r.items).toHaveLength(50)
      expect(r.total).toBe(56)
      const past = await inbox(creatorA.userId, null, null, 20, 1000)
      expect(past.items).toEqual([])
      expect(past.total).toBe(56)
      await db.root.query('delete from public.inquiries where id = any($1)', [ids])
    })
  })

  describe('inquiry_thread', () => {
    it('both parties can read it; messages say me/them, oldest first', async () => {
      const asClient = await thread(clientA, inqA)
      expect(asClient.as).toBe('client')
      expect(asClient.messages.map((m: { sender: string }) => m.sender)).toEqual(['me', 'them'])
      expect(asClient.messages[0].body).toBe(MSG)
      expect(asClient.other.name).toBe('Test Creator')
      expect(asClient.other.available).toBe(true)
      const asCreator = await thread(creatorA.userId, inqA)
      expect(asCreator.as).toBe('creator')
      expect(asCreator.messages.map((m: { sender: string }) => m.sender)).toEqual(['them', 'me'])
      expect(asCreator.other).toEqual({ name: 'Sam' })
      expect(asCreator.inquiry.brief.phone).toBe('555-0100')
      expect(JSON.stringify(asCreator)).not.toContain('@')
    })

    it('anyone else gets not_found, exactly like an id that does not exist', async () => {
      for (const who of [clientB, creatorB.userId, admin]) await fails(thread(who, inqA), 'not_found')
      await fails(thread(clientA, '00000000-0000-0000-0000-000000000000'), 'not_found')
      await fails(thread(null as unknown as string, inqA), 'unauthenticated')
    })

    it('pages backwards with a message cursor from the same thread only', async () => {
      const c = await makeUser(db)
      const id = await send(c, creatorB.creatorId)
      for (let k = 1; k <= 7; k++) {
        await db.root.query(
          `insert into public.messages (inquiry_id, sender_user_id, body, created_at) values ($1, $2, $3, now() + make_interval(secs => $4))`,
          [id, k % 2 ? creatorB.userId : c, `m${k}`, k],
        )
      }
      const p1 = await thread(c, id, null, 3)
      expect(p1.messages.map((m: { body: string }) => m.body)).toEqual(['m5', 'm6', 'm7'])
      expect(p1.has_more).toBe(true)
      const p2 = await thread(c, id, p1.next_before, 3)
      expect(p2.messages.map((m: { body: string }) => m.body)).toEqual(['m2', 'm3', 'm4'])
      const p3 = await thread(c, id, p2.next_before, 3)
      expect(p3.messages.map((m: { body: string }) => m.body)).toEqual([MSG, 'm1'])
      expect(p3.has_more).toBe(false)
      expect(p3.next_before).toBeNull()
      // a cursor from another conversation is refused (it could leak that message's time)
      const foreign = (await thread(clientA, inqA)).messages[0].id
      await fails(thread(c, id, foreign, 3), 'invalid:before')
      // the limit is capped at 50
      expect((await thread(c, id, null, 5000)).messages).toHaveLength(8)
    })
  })

  describe('list_saves', () => {
    it('returns only my saves, as search cards; an unlisted creator keeps only id, slug, name', async () => {
      await db.svc.query('select public.set_save($1, $2, true)', [clientA, creatorA.creatorId])
      await db.svc.query('select public.set_save($1, $2, true)', [clientA, creatorB.creatorId])
      await db.svc.query('select public.set_save($1, $2, true)', [clientB, creatorB.creatorId])
      await db.svc.query('select public.admin_set_hidden($1, $2, true, $3)', [admin, creatorB.creatorId, 'test'])
      const r = await call('select public.list_saves($1, $2, $3) as r', [clientA, 24, 0])
      expect(r.total).toBe(2)
      const byId = Object.fromEntries(r.items.map((i: { id: string }) => [i.id, i]))
      expect(byId[creatorA.creatorId].available).toBe(true)
      expect(Object.keys(byId[creatorA.creatorId]).sort()).toEqual(
        ['available', 'avatar_path', 'category_slug', 'city', 'cover_path', 'display_name', 'founding_number', 'headline', 'id', 'price_on_request', 'region', 'saved_at', 'slug', 'starting_price_cents', 'tags', 'works_remote'].sort(),
      )
      expect(Object.keys(byId[creatorB.creatorId]).sort()).toEqual(['available', 'display_name', 'id', 'saved_at', 'slug'])
      expect(byId[creatorB.creatorId].available).toBe(false)
      const theirs = await call('select public.list_saves($1, $2, $3) as r', [clientB, 24, 0])
      expect(theirs.items.map((i: { id: string }) => i.id)).toEqual([creatorB.creatorId])
      await db.svc.query('select public.admin_set_hidden($1, $2, false, null)', [admin, creatorB.creatorId])
    })
  })

  describe('row-level security (what a browser could read directly)', () => {
    const ids = (rows: Array<{ id?: string; creator_id?: string }>) => rows.map((r) => r.id ?? r.creator_id)

    it("client A cannot read client B's inquiries, messages or saves", async () => {
      await db.asUser(clientA, async (c) => {
        expect(ids((await c.query('select id from public.inquiries')).rows)).toEqual([inqA])
        expect((await c.query('select id from public.inquiries where id = $1', [inqB])).rows).toEqual([])
        expect((await c.query('select id from public.messages where inquiry_id = $1', [inqB])).rows).toEqual([])
        const saves = (await c.query('select user_id from public.saves')).rows
        expect(saves.every((s) => s.user_id === clientA)).toBe(true)
        expect(saves.length).toBeGreaterThan(0)
      })
    })

    it("a creator cannot read another creator's inquiries or messages", async () => {
      await db.asUser(creatorB.userId, async (c) => {
        expect((await c.query('select id from public.inquiries where id = $1', [inqA])).rows).toEqual([])
        expect((await c.query('select id from public.messages where inquiry_id = $1', [inqA])).rows).toEqual([])
      })
      await db.asUser(creatorA.userId, async (c) => {
        expect((await c.query('select id from public.inquiries where id = $1', [inqA])).rows).toHaveLength(1)
        expect((await c.query('select id from public.messages where inquiry_id = $1', [inqA])).rows.length).toBeGreaterThan(0)
      })
    })

    it('browsers cannot call any of the new read functions', async () => {
      for (const fn of [
        'list_inquiries(uuid, text, text, int, int)',
        'inquiry_thread(uuid, uuid, uuid, int)',
        'list_saves(uuid, int, int)',
        'admin_list_creators(uuid, text, text, int, int)',
        'admin_creator_detail(uuid, uuid)',
        'admin_analytics(uuid)',
      ]) {
        for (const role of ['anon', 'authenticated']) {
          const r = await db.root.query(`select has_function_privilege($1, $2, 'execute') as ok`, [role, `public.${fn}`])
          expect(r.rows[0].ok, `${role} ${fn}`).toBe(false)
        }
        const s = await db.root.query(`select has_function_privilege('service_role', $1, 'execute') as ok`, [`public.${fn}`])
        expect(s.rows[0].ok, `service_role ${fn}`).toBe(true)
      }
      await fails(db.asUser(clientA, (c) => c.query('select public.list_inquiries($1, null, null, 20, 0)', [clientB])), /permission denied/)
    })
  })

  describe('admin reads', () => {
    it('refuse anyone who is not an admin', async () => {
      await fails(call('select public.admin_list_creators($1, null, null, 50, 0) as r', [clientA]), 'forbidden')
      await fails(call('select public.admin_creator_detail($1, $2) as r', [creatorA.userId, creatorA.creatorId]), 'forbidden')
      await fails(call('select public.admin_analytics($1) as r', [null]), 'forbidden')
    })

    it('list every creator, searchable by name, slug or email, filterable by status', async () => {
      const applicant = await makeUser(db, { email: 'Pending.Person@Example.com' })
      const appliedId = await apply(db, applicant, { name: 'Pending Person' })
      const all = await call('select public.admin_list_creators($1, null, null, 50, 0) as r', [admin])
      expect(all.total).toBe(3)
      const byEmail = await call('select public.admin_list_creators($1, $2, null, 50, 0) as r', [admin, 'pending.person@example'])
      expect(byEmail.items.map((i: { id: string }) => i.id)).toEqual([appliedId])
      expect(byEmail.items[0].email).toBe('pending.person@example.com')
      for (const k of ['status', 'hidden_reason', 'founding_number', 'approved_at', 'stripe_status', 'trial_ends_at', 'past_due_since']) {
        expect(byEmail.items[0]).toHaveProperty(k)
      }
      const applied = await call('select public.admin_list_creators($1, null, $2, 50, 0) as r', [admin, 'applied'])
      expect(applied.items.map((i: { id: string }) => i.id)).toEqual([appliedId])
      // wildcards are plain text, not patterns
      expect((await call('select public.admin_list_creators($1, $2, null, 50, 0) as r', [admin, '%'])).total).toBe(0)
      await fails(call('select public.admin_list_creators($1, null, $2, 50, 0) as r', [admin, 'gone']), 'invalid:status')
      expect((await call('select public.admin_list_creators($1, null, null, 500, 0) as r', [admin])).items.length).toBeLessThanOrEqual(50)
    })

    it('detail returns everything for review, and its updated_at is accepted by approve', async () => {
      const applicant = await makeUser(db, { email: 'detail.person@example.com' })
      const id = await apply(db, applicant)
      // the API passes the JSON value through untouched, so test exactly that string
      const d = await call('select public.admin_creator_detail($1, $2) as r', [admin, id])
      expect(d.email).toBe('detail.person@example.com')
      expect(d.creator.status).toBe('applied')
      expect(d.creator).not.toHaveProperty('portfolio_key')
      expect(Array.isArray(d.services) && Array.isArray(d.media) && Array.isArray(d.claims) && Array.isArray(d.history)).toBe(true)
      await fails(call('select public.admin_creator_detail($1, $2) as r', [admin, '00000000-0000-0000-0000-000000000000']), 'not_found')
      await db.svc.query('select public.approve_application($1, $2, $3::timestamptz)', [admin, id, d.creator.updated_at])
      const after = await call('select public.admin_creator_detail($1, $2) as r', [admin, id])
      expect(after.history.map((h: { action: string }) => h.action)).toContain('approve')
    })

    it('analytics counts what is really there', async () => {
      await db.root.query(
        `update public.creator_billing set trial_ends_at = now() + interval '3 days' where creator_id = $1`,
        [creatorA.creatorId],
      )
      await db.root.query(
        `update public.creator_billing set trial_ends_at = now() + interval '10 days' where creator_id = $1`,
        [creatorB.creatorId],
      )
      const a = await call('select public.admin_analytics($1) as r', [admin])
      expect(a.creators_by_status.trialing).toBe(2)
      expect(a.founding.claimed).toBeGreaterThanOrEqual(3)
      expect(a.founding.total).toBe(100)
      expect(a.trials_ending_7d).toBe(1)
      expect(a.renewals_14d.count).toBe(2)
      expect(a.renewals_14d.items[0].id).toBe(creatorA.creatorId)
      expect(a.mrr).toEqual({ paying_creators: 0, price_cents: 1999, estimated_cents: 0 })
      expect(a.inquiries.last_7d).toBeGreaterThanOrEqual(3)
      expect(a.applications_7d).toBeGreaterThanOrEqual(4)
      await db.root.query(`update public.creators set status = 'active' where id = $1`, [creatorA.creatorId])
      await db.root.query(`insert into public.app_settings (key, value) values ('monthly_price_cents', '2499')`)
      const b = await call('select public.admin_analytics($1) as r', [admin])
      expect(b.mrr).toEqual({ paying_creators: 1, price_cents: 2499, estimated_cents: 2499 })
    })
  })
})
