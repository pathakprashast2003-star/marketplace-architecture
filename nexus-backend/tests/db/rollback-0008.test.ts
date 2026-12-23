import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type Db, freshDb, hasPg, liveCreator, makeAdmin, makeUser } from './helpers'

const root = path.resolve(__dirname, '../..')
const sql = (f: string) => fs.readFileSync(path.join(root, f), 'utf8')

describe.skipIf(!hasPg)('0008 rolls back cleanly and can be applied again', () => {
  let db: Db
  beforeAll(async () => {
    db = await freshDb()
  })
  afterAll(() => db.close())

  it('down removes the new functions and restores the 0006 thread; up brings them back', async () => {
    const admin = await makeAdmin(db)
    const { creatorId } = await liveCreator(db, admin)
    const client = await makeUser(db)
    const inq = (await db.svc.query(`select public.send_inquiry($1, $2, 'Sam', null, false, null, null, null, $3, null) as id`,
      [client, creatorId, 'Hello there, could you film our small wedding next June please?'])).rows[0].id
    const thread = async () => (await db.svc.query('select public.inquiry_thread($1, $2, null, 50) as r', [client, inq])).rows[0].r
    const exists = async (fn: string) => (await db.root.query(`select to_regprocedure($1) is not null as ok`, [`public.${fn}`])).rows[0].ok

    expect((await thread()).other.id).toBe(creatorId)
    await db.root.query(sql('supabase/rollback/0008_down.sql'))
    for (const fn of ['admin_moderation_queue(uuid)', 'creator_reviews(uuid,int,int)', 'delete_claim(uuid,uuid)', 'list_saved_ids(uuid)']) {
      expect(await exists(fn), fn).toBe(false)
    }
    const old = await thread()
    expect(old.other).not.toHaveProperty('id')
    expect(old).not.toHaveProperty('review')
    const priv = await db.root.query(`select has_function_privilege('authenticated', 'public.inquiry_thread(uuid, uuid, uuid, int)', 'execute') as ok`)
    expect(priv.rows[0].ok).toBe(false)
    expect((await db.svc.query('select public.admin_list_creators($1, null, null, 50, 0) as r', [admin])).rows[0].r.items[0]).not.toHaveProperty('hidden_note')

    await db.root.query(sql('supabase/migrations/0008_page_gaps.sql'))
    expect((await thread()).other.id).toBe(creatorId)
    expect(await exists('list_saved_ids(uuid)')).toBe(true)
  })
})
