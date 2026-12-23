import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Db, apply, fails, freshDb, hasPg, liveCreator, makeAdmin, makeUser } from './helpers'

// 0009_hardening.sql: avatar/cover moderation, rejected uploads, message throttles, founding total,
// submitted_at, signup_intent; and its rollback.
const root = path.resolve(__dirname, '../..')
const sql = (f: string) => fs.readFileSync(path.join(root, f), 'utf8')

describe.skipIf(!hasPg)('0009 hardening', () => {
  let db: Db
  let admin: string
  beforeAll(async () => {
    db = await freshDb()
    admin = await makeAdmin(db)
  })
  afterAll(() => db.close())

  const file = (creatorId: string) => `${creatorId}/${randomUUID()}.jpg`
  const putFile = (name: string) => db.root.query(`insert into storage.objects (bucket_id, name) values ('media', $1)`, [name])
  const addMedia = async (userId: string, name: string) => {
    await putFile(name)
    return (await db.svc.query(`select public.add_media($1, 'image', $2, null) as id`, [userId, name])).rows[0].id as string
  }
  const moderate = (id: string, status: string) => db.svc.query('select public.moderate_media($1, $2, $3)', [admin, id, status])
  const patch = (userId: string, p: object) => db.svc.query('select public.update_creator_profile($1, $2)', [userId, JSON.stringify(p)])
  const imgOk = async (p: string) => (await db.svc.query('select public.public_image_ok($1) as r', [p])).rows[0].r as boolean
  const anonSees = async (p: string) =>
    (await db.asUser(null, (c) => c.query(`select 1 from storage.objects where bucket_id = 'media' and name = $1`, [p]))).rowCount

  describe('avatar / cover', () => {
    it('only an approved gallery image of the same creator can be the avatar or cover', async () => {
      const live = await liveCreator(db, admin)
      const other = await liveCreator(db, admin)
      const pendingPath = file(live.creatorId)
      const pendingId = await addMedia(live.userId, pendingPath)
      // pending: refused, and nothing is public
      await fails(patch(live.userId, { avatar_path: pendingPath }), 'image_not_approved')
      await fails(patch(live.userId, { cover_path: pendingPath }), 'image_not_approved')
      // a file that exists in the own folder but is not a gallery image: refused
      const loose = file(live.creatorId)
      await putFile(loose)
      await fails(patch(live.userId, { avatar_path: loose }), 'image_not_approved')
      // another creator's approved image: refused
      const theirs = file(other.creatorId)
      await moderate(await addMedia(other.userId, theirs), 'approved')
      await fails(patch(live.userId, { avatar_path: theirs }), 'image_not_approved')
      // approved: accepted, public
      await moderate(pendingId, 'approved')
      await patch(live.userId, { avatar_path: pendingPath, cover_path: pendingPath })
      const row = (await db.root.query('select avatar_path, cover_path from public.creators where id = $1', [live.creatorId])).rows[0]
      expect(row).toEqual({ avatar_path: pendingPath, cover_path: pendingPath })
      expect(await imgOk(pendingPath)).toBe(true)
      expect(await anonSees(pendingPath)).toBe(1)
      // null removes
      await patch(live.userId, { cover_path: null })
      expect((await db.root.query('select cover_path from public.creators where id = $1', [live.creatorId])).rows[0].cover_path).toBeNull()
    })

    it('a path set behind the API (not an approved image) is never served', async () => {
      const live = await liveCreator(db, admin)
      const sneaky = file(live.creatorId)
      await putFile(sneaky)
      await db.root.query('update public.creators set avatar_path = $2, cover_path = $2 where id = $1', [live.creatorId, sneaky])
      expect(await imgOk(sneaky)).toBe(false)
      expect(await anonSees(sneaky)).toBe(0)
    })

    it('removing the image (moderation or the creator) takes it off the profile and stops serving it', async () => {
      const live = await liveCreator(db, admin)
      const a = file(live.creatorId)
      const aId = await addMedia(live.userId, a)
      await moderate(aId, 'approved')
      await patch(live.userId, { avatar_path: a })
      // creator deletes the gallery image: avatar cleared, file handed back for deletion
      const del = (await db.svc.query('select public.delete_media($1, $2) as p', [live.userId, aId])).rows[0].p
      expect(del).toBe(a)
      expect((await db.root.query('select avatar_path from public.creators where id = $1', [live.creatorId])).rows[0].avatar_path).toBeNull()
      expect(await imgOk(a)).toBe(false)
      // moderation removal
      const b = file(live.creatorId)
      const bId = await addMedia(live.userId, b)
      await moderate(bId, 'approved')
      await patch(live.userId, { cover_path: b })
      await moderate(bId, 'removed')
      expect((await db.root.query('select cover_path from public.creators where id = $1', [live.creatorId])).rows[0].cover_path).toBeNull()
      expect(await imgOk(b)).toBe(false)
    })

    it('a different creator deleting media cannot touch someone else\'s avatar', async () => {
      const a = await liveCreator(db, admin)
      const b = await liveCreator(db, admin)
      const p = file(a.creatorId)
      const id = await addMedia(a.userId, p)
      await moderate(id, 'approved')
      await patch(a.userId, { avatar_path: p })
      await fails(db.svc.query('select public.delete_media($1, $2)', [b.userId, id]), 'not_found')
      expect((await db.root.query('select avatar_path from public.creators where id = $1', [a.creatorId])).rows[0].avatar_path).toBe(p)
    })
  })

  describe('storage uploads', () => {
    it('a rejected creator cannot upload; after re-applying they can', async () => {
      const user = await makeUser(db)
      const creatorId = await apply(db, user)
      const put = (name: string) => db.asUser(user, (c) => c.query(`insert into storage.objects (bucket_id, name) values ('media', $1)`, [name]))
      await put(`${creatorId}/before.png`)
      await db.svc.query(`select public.reject_application($1, $2, 'Not yet')`, [admin, creatorId])
      await fails(put(`${creatorId}/after.png`), /row-level security/)
      await apply(db, user)
      await put(`${creatorId}/again.png`)
      // the helper only answers about the caller's own creator
      const other = await makeUser(db)
      const ask = (uid: string) => db.asUser(uid, async (c) => (await c.query('select public.creator_can_upload($1) as ok', [creatorId])).rows[0].ok)
      expect(await ask(user)).toBe(true)
      expect(await ask(other)).toBe(false)
    })
  })

  describe('messages', () => {
    const send = async (client: string, creatorId: string) =>
      (await db.svc.query(`select public.send_inquiry($1, $2, 'Sam', null, false, null, null, null, $3, null) as id`,
        [client, creatorId, 'Hello there, could you film our small wedding next June please?'])).rows[0].id as string
    const post = (user: string, inq: string, body = 'Another note about the plan') =>
      db.svc.query('select public.post_message($1, $2, $3) as id', [user, inq, body])
    const notes = async (inq: string) =>
      Number((await db.root.query(`select count(*) from public.email_outbox where template = 'message_new' and payload->>'inquiry_id' = $1`, [inq])).rows[0].count)

    it('one "new message" email per thread per recipient every 15 minutes', async () => {
      const live = await liveCreator(db, admin)
      const client = await makeUser(db)
      const inq = await send(client, live.creatorId)
      for (let i = 0; i < 5; i++) await post(client, inq)
      expect(await notes(inq)).toBe(1)
      // the other direction has its own slot
      await post(live.userId, inq)
      await post(live.userId, inq)
      expect(await notes(inq)).toBe(2)
      // 15 minutes later the next message notifies again
      await db.root.query(`update public.message_notify set last_sent_at = now() - interval '16 minutes' where inquiry_id = $1`, [inq])
      await post(client, inq)
      expect(await notes(inq)).toBe(3)
      // a second thread to the same recipient is separate
      const client2 = await makeUser(db)
      const inq2 = await send(client2, live.creatorId)
      await post(client2, inq2)
      expect(await notes(inq2)).toBe(1)
    })

    it('parallel messages still send one email', async () => {
      const live = await liveCreator(db, admin)
      const client = await makeUser(db)
      const inq = await send(client, live.creatorId)
      await Promise.all(Array.from({ length: 8 }, () => post(client, inq)))
      expect(await notes(inq)).toBe(1)
    })

    it('at most 30 messages an hour from one person in one thread', async () => {
      const live = await liveCreator(db, admin)
      const client = await makeUser(db)
      const inq = await send(client, live.creatorId)
      for (let i = 0; i < 30; i++) await post(client, inq)
      await fails(post(client, inq), 'rate_limited')
      // the creator in the same thread is not affected
      await post(live.userId, inq)
    })
  })

  describe('founding_status', () => {
    it('returns open and the real total (founding_limit capped at 100)', async () => {
      const r = async () => (await db.svc.query('select public.founding_status() as r')).rows[0].r
      const open = (await db.svc.query('select public.founding_spots_open() as n')).rows[0].n
      expect(await r()).toEqual({ open, total: 100 })
      await db.root.query(`insert into public.app_settings (key, value) values ('founding_limit', '50') on conflict (key) do update set value = excluded.value`)
      const s = await r()
      expect(s.total).toBe(50)
      expect(s.open).toBe((await db.svc.query('select public.founding_spots_open() as n')).rows[0].n)
      await db.root.query(`update public.app_settings set value = '500' where key = 'founding_limit'`)
      expect((await r()).total).toBe(100)
      await db.root.query(`delete from public.app_settings where key = 'founding_limit'`)
      const priv = await db.root.query(`select has_function_privilege('anon', 'public.founding_status()', 'execute') as ok`)
      expect(priv.rows[0].ok).toBe(false)
    })
  })

  describe('submitted_at', () => {
    it('is set on the first application and again on every re-application', async () => {
      const user = await makeUser(db)
      const id = await apply(db, user)
      const at = async () => (await db.root.query('select submitted_at, created_at from public.creators where id = $1', [id])).rows[0]
      const first = await at()
      expect(first.submitted_at).toBeInstanceOf(Date)
      await db.root.query(`update public.creators set submitted_at = now() - interval '3 days' where id = $1`, [id])
      // other updates leave it alone
      await patch(user, { headline: 'New headline' })
      const old = (await at()).submitted_at as Date
      expect(Date.now() - old.getTime()).toBeGreaterThan(2 * 86400_000)
      await db.svc.query(`select public.reject_application($1, $2, 'Not yet')`, [admin, id])
      expect((await at()).submitted_at.getTime()).toBe(old.getTime())
      await apply(db, user)
      expect(Date.now() - (await at()).submitted_at.getTime()).toBeLessThan(60_000)
      // the creator can read it with their own permissions
      const own = await db.asUser(user, (c) => c.query('select submitted_at from public.creators where id = $1', [id]))
      expect(own.rows[0].submitted_at).toBeInstanceOf(Date)
    })
  })

  describe('signup_intent', () => {
    it('is stored, readable by its owner only, and validated', async () => {
      const u = await makeUser(db)
      const set = (intent: string | null) => db.svc.query('select public.set_signup_intent($1, $2)', [u, intent])
      await set('creator')
      const read = () => db.asUser(u, (c) => c.query('select signup_intent from public.profiles where id = $1', [u]))
      expect((await read()).rows[0].signup_intent).toBe('creator')
      await set('client')
      expect((await read()).rows[0].signup_intent).toBe('client')
      await fails(set('admin'), 'invalid:intent')
      await fails(set(null), 'invalid:intent')
      const priv = await db.root.query(`select has_function_privilege('authenticated', 'public.set_signup_intent(uuid, text)', 'execute') as ok`)
      expect(priv.rows[0].ok).toBe(false)
      const other = await makeUser(db)
      const peek = await db.asUser(other, (c) => c.query('select signup_intent from public.profiles where id = $1', [u]))
      expect(peek.rowCount).toBe(0)
    })
  })

  describe('message_notify is server only', () => {
    it('clients cannot read it', async () => {
      const u = await makeUser(db)
      await fails(db.asUser(u, (c) => c.query('select * from public.message_notify')), /permission denied/)
    })
  })
})

describe.skipIf(!hasPg)('0009 backfill and rollback', () => {
  let db: Db
  beforeAll(async () => {
    db = await freshDb()
  })
  afterAll(() => db.close())

  it('the backfill registers unapproved avatars as pending media and takes them off; down + up work', async () => {
    const admin = await makeAdmin(db)
    const live = await liveCreator(db, admin)
    // put the database back to 0008, then create the pre-0009 state: an avatar that never went through moderation
    await db.root.query(sql('supabase/rollback/0009_down.sql'))
    const exists = async (fn: string) => (await db.root.query(`select to_regprocedure($1) is not null as ok`, [`public.${fn}`])).rows[0].ok
    expect(await exists('founding_status()')).toBe(false)
    expect((await db.root.query(`select to_regclass('public.message_notify') as t`)).rows[0].t).toBeNull()
    const avatar = `${live.creatorId}/${randomUUID()}.jpg`
    await db.root.query(`insert into storage.objects (bucket_id, name) values ('media', $1)`, [avatar])
    await db.svc.query('select public.update_creator_profile($1, $2)', [live.userId, JSON.stringify({ avatar_path: avatar })])
    expect((await db.svc.query('select public.public_image_ok($1) as r', [avatar])).rows[0].r).toBe(true) // the old hole
    const before = (await db.root.query('select updated_at from public.creators where id = $1', [live.creatorId])).rows[0].updated_at

    await db.root.query(sql('supabase/migrations/0009_hardening.sql'))
    const c = (await db.root.query('select avatar_path, updated_at, submitted_at, created_at from public.creators where id = $1', [live.creatorId])).rows[0]
    expect(c.avatar_path).toBeNull()
    expect(c.updated_at.getTime()).toBe(before.getTime())
    expect(c.submitted_at.getTime()).toBe(c.created_at.getTime())
    const m = await db.root.query('select status from public.media where storage_path = $1', [avatar])
    expect(m.rows).toEqual([{ status: 'pending' }])
    expect((await db.svc.query('select public.public_image_ok($1) as r', [avatar])).rows[0].r).toBe(false)
    expect(await exists('founding_status()')).toBe(true)
  })
})
