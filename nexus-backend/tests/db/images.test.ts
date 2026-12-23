import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Db, apply, freshDb, hasPg, liveCreator, makeAdmin, makeUser } from './helpers'

// public_image_ok (0007): the only check between the private `media` bucket and GET /api/img/<path>.
describe.skipIf(!hasPg)('public images (0007): public_image_ok', () => {
  let db: Db
  let admin: string
  let a: { userId: string; creatorId: string } // live
  let b: { userId: string; creatorId: string } // live
  let unpublished: string // applied, not approved

  const file = (creatorId: string, ext = 'jpg') => `${creatorId}/${randomUUID()}.${ext}`
  const ok = async (path: string | null | undefined) =>
    (await db.svc.query('select public.public_image_ok($1) as r', [path])).rows[0].r as boolean
  const addMedia = async (creatorId: string, path: string, status: string) =>
    (await db.root.query(`insert into public.media (creator_id, kind, storage_path, status) values ($1, 'image', $2, $3) returning id`,
      [creatorId, path, status])).rows[0].id as string
  // Set directly (the app's update_creator also checks the file exists in storage, which the stub has not).
  // Since 0009 an avatar/cover is always one of the creator's approved gallery images, so each path is also
  // registered as an approved image of this creator (unless the path is already registered elsewhere).
  const setImages = async (creatorId: string, avatar: string | null, cover: string | null) => {
    for (const p of [avatar, cover]) {
      if (p) await db.root.query(`insert into public.media (creator_id, kind, storage_path, status) values ($1, 'image', $2, 'approved') on conflict do nothing`, [creatorId, p])
    }
    await db.root.query('update public.creators set avatar_path = $2, cover_path = $3 where id = $1', [creatorId, avatar, cover])
  }

  beforeAll(async () => {
    db = await freshDb()
    admin = await makeAdmin(db)
    a = await liveCreator(db, admin)
    b = await liveCreator(db, admin)
    unpublished = await apply(db, await makeUser(db))
  })
  afterAll(() => db.close())

  it('a live creator: avatar, cover and approved gallery images are public', async () => {
    const avatar = file(a.creatorId)
    const cover = file(a.creatorId, 'webp')
    const approved = file(a.creatorId, 'png')
    await setImages(a.creatorId, avatar, cover)
    await addMedia(a.creatorId, approved, 'approved')
    expect(await ok(avatar)).toBe(true)
    expect(await ok(cover)).toBe(true)
    expect(await ok(approved)).toBe(true)
  })

  it('pending and removed (rejected) gallery images are not', async () => {
    const pending = file(a.creatorId)
    const removed = file(a.creatorId)
    await addMedia(a.creatorId, pending, 'pending')
    const id = await addMedia(a.creatorId, removed, 'approved')
    expect(await ok(removed)).toBe(true)
    await db.svc.query('select public.moderate_media($1, $2, $3)', [admin, id, 'removed'])
    expect(await ok(pending)).toBe(false)
    expect(await ok(removed)).toBe(false)
  })

  it('a file in the folder but not referenced at all is not public', async () => {
    expect(await ok(file(a.creatorId))).toBe(false)
  })

  it('a hidden creator\'s images stop at once, and come back on unhide', async () => {
    const c = await liveCreator(db, admin)
    const avatar = file(c.creatorId)
    const gallery = file(c.creatorId)
    await setImages(c.creatorId, avatar, null)
    await addMedia(c.creatorId, gallery, 'approved')
    expect(await ok(avatar)).toBe(true)
    await db.svc.query('select public.admin_set_hidden($1, $2, true, $3)', [admin, c.creatorId, 'reported'])
    expect(await ok(avatar)).toBe(false)
    expect(await ok(gallery)).toBe(false)
    await db.svc.query('select public.admin_set_hidden($1, $2, false, null)', [admin, c.creatorId])
    expect(await ok(avatar)).toBe(true)
  })

  it('an unpublished creator (applied, approved-not-paid, rejected, canceled): nothing, not even the avatar', async () => {
    const avatar = file(unpublished)
    const gallery = file(unpublished)
    await setImages(unpublished, avatar, null)
    await addMedia(unpublished, gallery, 'approved')
    for (const status of ['applied', 'approved', 'rejected', 'canceled']) {
      await db.root.query('update public.creators set status = $2 where id = $1', [unpublished, status])
      expect(await ok(avatar), status).toBe(false)
      expect(await ok(gallery), status).toBe(false)
    }
    for (const status of ['trialing', 'active', 'past_due']) {
      await db.root.query('update public.creators set status = $2 where id = $1', [unpublished, status])
      expect(await ok(avatar), status).toBe(true)
    }
    await db.root.query(`update public.creators set status = 'applied' where id = $1`, [unpublished])
  })

  it('another creator\'s path: pointing at it from a live profile does not make it public', async () => {
    const hidden = await liveCreator(db, admin)
    await db.svc.query('select public.admin_set_hidden($1, $2, true, $3)', [admin, hidden.creatorId, 'reported'])
    const theirs = file(hidden.creatorId)
    const theirGallery = file(hidden.creatorId)
    await setImages(hidden.creatorId, theirs, null)
    // live creator B points its avatar at the hidden creator's file, and lists another of its files as approved
    await setImages(b.creatorId, theirs, null)
    await addMedia(b.creatorId, theirGallery, 'approved')
    expect(await ok(theirs)).toBe(false)
    expect(await ok(theirGallery)).toBe(false)
    // B's own file in B's folder still works
    const own = file(b.creatorId)
    await setImages(b.creatorId, own, null)
    expect(await ok(own)).toBe(true)
  })

  it('malformed paths are refused without an error', async () => {
    const good = file(a.creatorId)
    await setImages(a.creatorId, good, null)
    expect(await ok(good)).toBe(true)
    const [folder, name] = good.split('/')
    for (const bad of [
      null, '', folder, `${folder}/`, `${folder}/${name}/x`, `../${good}`, `${folder}/../${name}`,
      good.toUpperCase(), good.replace('.jpg', '.gif'), good.replace('.jpg', '.jpeg'), `${good}.png`, ` ${good}`, `${good}\n`,
      `zzzzzzzz-zzzz-zzzz-zzzz-zzzzzzzzzzzz/${name}`, `${randomUUID()}/${name}`, `${folder}/avatar.jpg`,
    ]) {
      expect(await ok(bad), String(bad)).toBe(false)
    }
  })

  it('the public and signed-in roles cannot call it (server only)', async () => {
    for (const uid of [null, a.userId]) {
      await expect(db.asUser(uid, (c) => c.query('select public.public_image_ok($1)', [file(a.creatorId)]))).rejects.toThrow(/permission denied/)
    }
  })
})
