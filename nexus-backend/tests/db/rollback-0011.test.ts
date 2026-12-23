import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { apply, type Db, freshDb, hasPg, makeAdmin, makeUser } from './helpers'

const root = path.resolve(__dirname, '../..')
const sql = (f: string) => fs.readFileSync(path.join(root, f), 'utf8')

describe.skipIf(!hasPg)('0011 rolls back cleanly and can be applied again', () => {
  let db: Db
  beforeAll(async () => {
    db = await freshDb()
  })
  afterAll(() => db.close())

  it('down removes the time zone setting and keeps approvals and the outbox working; up puts it back', async () => {
    const admin = await makeAdmin(db)
    const tz = async () =>
      (await db.root.query(`select coalesce(array_to_string(proconfig, ','), '') as c from pg_proc where proname = 'require_verified_user'`)).rows[0].c as string
    const approve = async () => {
      const id = await apply(db, await makeUser(db))
      return (await db.svc.query('select public.approve_application($1, $2, (select updated_at from public.creators where id = $2)) as r', [admin, id])).rows[0].r
    }
    expect(await tz()).toContain('TimeZone=Etc/GMT+12')
    await db.root.query(sql('supabase/rollback/0011_down.sql'))
    expect(await tz()).not.toContain('TimeZone')
    expect(await approve()).toMatchObject({ founding_number: 1 })
    await db.svc.query('select * from public.claim_outbox(10)')
    await db.root.query(sql('supabase/migrations/0011_edge_fixes.sql'))
    expect(await tz()).toContain('TimeZone=Etc/GMT+12')
    expect(await approve()).toMatchObject({ founding_number: 2 })
    const priv = await db.root.query(`select has_function_privilege('authenticated', 'public.claim_outbox(int)', 'execute') as a,
      has_function_privilege('service_role', 'public.approve_application(uuid, uuid, timestamptz)', 'execute') as s`)
    expect(priv.rows[0]).toEqual({ a: false, s: true })
  })
})
