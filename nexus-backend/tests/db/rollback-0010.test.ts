import fs from 'node:fs'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { beginSync, type Db, freshDb, hasPg, liveCreator, makeAdmin } from './helpers'

const root = path.resolve(__dirname, '../..')
const sql = (f: string) => fs.readFileSync(path.join(root, f), 'utf8')

describe.skipIf(!hasPg)('0010 rolls back cleanly and can be applied again', () => {
  let db: Db
  beforeAll(async () => {
    db = await freshDb()
  })
  afterAll(() => db.close())

  it('down drops the column and the 6-argument function, keeps billing working; up brings both back', async () => {
    const admin = await makeAdmin(db)
    const { creatorId } = await liveCreator(db, admin)
    const fn = async (sig: string) => (await db.root.query('select to_regprocedure($1) is not null as ok', [sig])).rows[0].ok
    const col = async () =>
      (await db.root.query(`select count(*)::int as n from information_schema.columns where table_name = 'creator_billing' and column_name = 'current_period_end'`)).rows[0].n
    const apply6 = async (end: string | null) =>
      (await db.svc.query('select public.apply_billing_state($1, $2, $3, false, $4, $5) as r', [creatorId, `sub_x_${creatorId}`, 'active', await beginSync(db, creatorId), end])).rows[0].r

    await apply6('2030-01-01T00:00:00Z')
    await db.root.query(sql('supabase/rollback/0010_down.sql'))
    expect(await col()).toBe(0)
    expect(await fn('public.apply_billing_state(uuid, text, text, boolean, bigint, timestamptz)')).toBe(false)
    expect(await fn('public.apply_billing_state(uuid, text, text, boolean, bigint)')).toBe(true)
    const priv = await db.root.query(`select has_function_privilege('authenticated', 'public.apply_billing_state(uuid, text, text, boolean, bigint)', 'execute') as a,
      has_function_privilege('service_role', 'public.apply_billing_state(uuid, text, text, boolean, bigint)', 'execute') as s`)
    expect(priv.rows[0]).toEqual({ a: false, s: true })
    const r = (await db.svc.query('select public.apply_billing_state($1, $2, $3, false, $4) as r', [creatorId, `sub_x_${creatorId}`, 'past_due', await beginSync(db, creatorId)])).rows[0].r
    expect(r).toMatchObject({ changed: true, status: 'past_due' })

    await db.root.query(sql('supabase/migrations/0010_period_end.sql'))
    expect(await col()).toBe(1)
    expect(await apply6('2031-02-03T00:00:00Z')).toMatchObject({ changed: true, status: 'active' })
    const end = (await db.root.query('select current_period_end from public.creator_billing where creator_id = $1', [creatorId])).rows[0].current_period_end
    expect((end as Date).toISOString()).toBe('2031-02-03T00:00:00.000Z')
  })
})
