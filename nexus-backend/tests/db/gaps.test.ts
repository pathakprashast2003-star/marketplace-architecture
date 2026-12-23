// Migration 0005: terms consent record, adult confirmation for clients, admin reset of a wrong
// birth date, gear/specialty tags and Vimeo/YouTube links.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { acceptTerms, apply, currentTerms, type Db, fails, freshDb, hasPg, liveCreator, makeAdmin, makeUser } from './helpers'

const MSG = 'Hello, we are getting married in June and would love a short film of the day.'
const yearsAgo = (y: number) => new Date(Date.now() - y * 365.25 * 86400e3).toISOString().slice(0, 10)

describe.skipIf(!hasPg)('terms, adult confirmation, birth-date reset, tags', () => {
  let db: Db
  let admin: string
  beforeAll(async () => {
    db = await freshDb()
    admin = await makeAdmin(db)
  })
  afterAll(() => db.close())

  const inquire = (user: string | null, creator: string) =>
    db.svc.query(`select public.send_inquiry($1, $2, 'Sam', '2027-06-14', true, null, null, null, $3, null) as id`, [user, creator, MSG])
  const consent = (user: string | null, kind: string, version: string) =>
    db.svc.query(`select public.record_consent($1, $2, $3, 'iphash', 'test')`, [user, kind, version])
  const emailOf = async (id: string) => (await db.root.query('select email from auth.users where id = $1', [id])).rows[0].email as string
  const reset = (by: string, email: string, reason = 'Typed 2016 instead of 2006, sent ID') =>
    db.svc.query('select public.admin_reset_age_gate($1, $2, $3)', [by, email, reason])
  const patch = (user: string, p: object) => db.svc.query('select public.update_creator_profile($1, $2)', [user, JSON.stringify(p)])

  // ── Terms ─────────────────────────────────────────────────────────────────
  describe('terms acceptance', () => {
    it('stores who accepted which version and when; repeating is harmless', async () => {
      const u = await makeUser(db, { terms: false })
      const v = await currentTerms(db)
      expect(v).toMatch(/^\d{4}-\d{2}-\d{2}$/)
      await consent(u, 'terms', v)
      await consent(u, 'terms', v)
      const rows = (await db.root.query('select kind, version, ip_hash, accepted_at from public.consents where user_id = $1', [u])).rows
      expect(rows).toHaveLength(1)
      expect(rows[0]).toMatchObject({ kind: 'terms', version: v, ip_hash: 'iphash' })
      expect((await db.root.query('select source from public.consents where user_id = $1', [u])).rows[0].source).toBe('test')
      expect(rows[0].accepted_at).toBeInstanceOf(Date)
    })

    it('refuses an old or made-up version, an unknown kind, and nobody', async () => {
      const u = await makeUser(db, { terms: false })
      await fails(consent(u, 'terms', '2001-01-01'), 'terms_outdated')
      await fails(consent(u, 'marketing', 'x'), 'invalid:kind')
      await fails(consent(null, 'terms', await currentTerms(db)), 'unauthenticated')
      await fails(consent('00000000-0000-0000-0000-000000000000', 'terms', await currentTerms(db)), 'unauthenticated')
    })

    it('applying and sending an inquiry need the current terms', async () => {
      const u = await makeUser(db, { terms: false })
      await fails(apply(db, u), 'terms_required')
      await acceptTerms(db, u)
      await apply(db, u)

      const { creatorId } = await liveCreator(db, admin)
      const c = await makeUser(db, { terms: false })
      await fails(inquire(c, creatorId), 'terms_required')
      await acceptTerms(db, c)
      await inquire(c, creatorId)
    })

    it('publishing new terms means accepting again', async () => {
      const { creatorId } = await liveCreator(db, admin)
      const c = await makeUser(db)
      const old = await currentTerms(db)
      await db.root.query(`update public.app_settings set value = '"2099-01-01"' where key = 'terms_version'`)
      try {
        await fails(inquire(c, creatorId), 'terms_required')
        await fails(consent(c, 'terms', old), 'terms_outdated')
        await consent(c, 'terms', '2099-01-01')
        await inquire(c, creatorId)
      } finally {
        await db.root.query(`update public.app_settings set value = to_jsonb($1::text) where key = 'terms_version'`, [old])
      }
    })

    it('people read only their own consent records and can never write them', async () => {
      const a = await makeUser(db)
      const b = await makeUser(db)
      const mine = await db.asUser(a, (c) => c.query('select user_id from public.consents'))
      expect(mine.rows.map((r) => r.user_id)).toEqual([a])
      expect(mine.rows.map((r) => r.user_id)).not.toContain(b)
      await fails(db.asUser(a, (c) => c.query(`insert into public.consents (user_id, kind, version) values ($1, 'terms', 'x')`, [a])), /permission denied/)
      await fails(db.asUser(a, (c) => c.query(`delete from public.consents where user_id = $1`, [a])), /permission denied/)
      await fails(db.asUser(null, (c) => c.query('select * from public.consents')), /permission denied/)
      await fails(db.asUser(a, (c) => c.query(`select public.record_consent($1, 'adult', 'v1', null, null)`, [a])), /permission denied/)
    })
  })

  // ── Adult confirmation (clients) ──────────────────────────────────────────
  describe('clients confirm they are 18+ instead of giving a birth date', () => {
    it('no birth date and no confirmation: asked to confirm', async () => {
      const { creatorId } = await liveCreator(db, admin)
      const c = await makeUser(db, { dob: null })
      await fails(inquire(c, creatorId), 'adult_confirmation_required')
      await fails(db.svc.query('select public.get_creator_contact($1, $2)', [c, creatorId]), 'adult_confirmation_required')
    })

    it('a confirmed adult can inquire and see contact details', async () => {
      const { creatorId } = await liveCreator(db, admin)
      const c = await makeUser(db, { dob: null })
      await consent(c, 'adult', 'v1')
      await inquire(c, creatorId)
      await db.svc.query('select public.get_creator_contact($1, $2)', [c, creatorId])
    })

    it('a confirmation cannot override a birth date that says under 18, or a block', async () => {
      const { creatorId } = await liveCreator(db, admin)
      const teen = await makeUser(db, { dob: yearsAgo(15) })
      await fails(consent(teen, 'adult', 'v1'), 'age_restricted')
      await fails(inquire(teen, creatorId), 'age_restricted')
      const kid = await makeUser(db, { dob: yearsAgo(10) })
      await fails(consent(kid, 'adult', 'v1'), 'age_restricted')
      await fails(inquire(kid, creatorId), 'age_restricted')
      // a confirmation recorded earlier stops counting once the person later gives an under-18 date
      const later = await makeUser(db, { dob: null })
      await consent(later, 'adult', 'v1')
      await db.svc.query('select public.complete_profile($1, $2, $3)', [later, 'Later', yearsAgo(16)])
      await fails(inquire(later, creatorId), 'age_restricted')
    })

    it('a client who later gives an under-18 birth date can no longer send messages either', async () => {
      const { creatorId, userId: creatorUser } = await liveCreator(db, admin)
      const c = await makeUser(db, { dob: null })
      await consent(c, 'adult', 'v1')
      const id = (await inquire(c, creatorId)).rows[0].id
      await db.svc.query('select public.complete_profile($1, $2, $3)', [c, 'Kid', yearsAgo(15)])
      await fails(db.svc.query(`select public.post_message($1, $2, 'hello again')`, [c, id]), 'age_restricted')
      await db.svc.query(`select public.post_message($1, $2, 'Sorry, we only work with adults.')`, [creatorUser, id])
    })

    it('an unverified email still cannot inquire', async () => {
      const { creatorId } = await liveCreator(db, admin)
      const c = await makeUser(db, { dob: null, verified: false })
      await consent(c, 'adult', 'v1')
      await fails(inquire(c, creatorId), 'email_not_verified')
    })

    it('creators still need a real birth date: the confirmation is not enough to apply', async () => {
      const u = await makeUser(db, { dob: null })
      await consent(u, 'adult', 'v1')
      await fails(apply(db, u), 'age_gate_required')
    })

    it('only the current wording of the confirmation is accepted', async () => {
      const u = await makeUser(db, { dob: null })
      await fails(consent(u, 'adult', 'v0'), 'terms_outdated')
    })
  })

  // ── Admin reset of a wrong birth date ─────────────────────────────────────
  describe('admin can undo a birth-date mistake', () => {
    it('an adult who typed an under-13 year by mistake gets one more try', async () => {
      const u = await makeUser(db, { dob: null })
      expect((await db.svc.query('select public.complete_profile($1, $2, $3) as r', [u, 'Pat', yearsAgo(8)])).rows[0].r).toBe('blocked')
      await reset(admin, await emailOf(u))
      expect((await db.root.query('select age_gate, date_of_birth from public.profiles where id = $1', [u])).rows[0]).toEqual({ age_gate: 'pending', date_of_birth: null })
      expect((await db.svc.query(`select public.complete_profile($1, 'Pat', '1995-05-05') as r`, [u])).rows[0].r).toBe('ok')
      await apply(db, u)
      const log = await db.root.query(`select action, detail from public.admin_log where target_id = $1`, [u])
      expect(log.rows[0].action).toBe('reset_age_gate')
      expect(log.rows[0].detail.reason).toMatch(/2016/)
      const mail = await db.root.query(`select template from public.email_outbox where to_email = $1 and template = 'age_gate_reset'`, [await emailOf(u)])
      expect(mail.rows).toHaveLength(1)
    })

    it('also works for a teen birth date typed by mistake (13-17)', async () => {
      const u = await makeUser(db, { dob: yearsAgo(15) })
      await reset(admin, await emailOf(u))
      expect((await db.root.query('select age_gate from public.profiles where id = $1', [u])).rows[0].age_gate).toBe('pending')
    })

    it('refuses non-admins, adults whose date is fine, unknown emails and missing reasons', async () => {
      const blocked = await makeUser(db, { dob: yearsAgo(9) })
      await fails(reset(await makeUser(db), await emailOf(blocked)), 'forbidden')
      await fails(reset(admin, await emailOf(await makeUser(db))), 'invalid_state')
      await fails(reset(admin, 'nobody@example.com'), 'not_found')
      await fails(reset(admin, await emailOf(blocked), '  '), 'invalid:reason')
      await fails(reset(admin, await emailOf(blocked), 'x'.repeat(501)), 'invalid:reason')
      expect((await db.root.query('select age_gate from public.profiles where id = $1', [blocked])).rows[0].age_gate).toBe('blocked')
    })

    it('a reset wipes any earlier "I am 18+" tick and makes a real birth date compulsory', async () => {
      const { creatorId } = await liveCreator(db, admin)
      const t = await makeUser(db, { dob: null })
      await consent(t, 'adult', 'v1')
      await db.svc.query('select public.complete_profile($1, $2, $3)', [t, 'Teen', yearsAgo(15)])
      await reset(admin, await emailOf(t))
      await fails(inquire(t, creatorId), 'age_gate_required')
      await fails(db.svc.query('select public.get_creator_contact($1, $2)', [t, creatorId]), 'age_gate_required')
      await fails(consent(t, 'adult', 'v1'), 'age_gate_required')
      expect((await db.root.query(`select count(*)::int as n from public.consents where user_id = $1 and kind = 'adult'`, [t])).rows[0].n).toBe(0)
      await db.svc.query(`select public.complete_profile($1, 'Adult', '1990-02-02')`, [t])
      await inquire(t, creatorId)
    })

    it('keeps the earlier answer in the log and allows at most two resets per person', async () => {
      const u = await makeUser(db, { dob: yearsAgo(16) })
      await reset(admin, await emailOf(u))
      const log = (await db.root.query(`select detail from public.admin_log where target_id = $1`, [u])).rows[0].detail
      expect(log.previous_birth_year).toBe(Number(yearsAgo(16).slice(0, 4)))
      await db.svc.query('select public.complete_profile($1, $2, $3)', [u, 'U', yearsAgo(9)])
      await reset(admin, await emailOf(u))
      await db.svc.query('select public.complete_profile($1, $2, $3)', [u, 'U', yearsAgo(9)])
      await fails(reset(admin, await emailOf(u)), 'limit_reached')
    })

    it('matches the email without caring about capitals or spaces', async () => {
      const u = await makeUser(db, { dob: yearsAgo(9) })
      await reset(admin, `  ${(await emailOf(u)).toUpperCase()} `)
      expect((await db.root.query('select age_gate from public.profiles where id = $1', [u])).rows[0].age_gate).toBe('pending')
    })
  })

  // ── Tags and video links ──────────────────────────────────────────────────
  describe('gear and specialty tags, Vimeo and YouTube links', () => {
    it('saves tags trimmed, without duplicates, and the video links', async () => {
      const u = await makeUser(db)
      await apply(db, u)
      await patch(u, {
        tags: [' ARRI Alexa 35 ', 'Steadicam', 'arri alexa 35', 'FPV'],
        vimeo_url: 'https://vimeo.com/123456',
        youtube_url: 'https://www.youtube.com/@someone',
      })
      const c = (await db.root.query('select tags, vimeo_url, youtube_url from public.creators where user_id = $1', [u])).rows[0]
      expect(c).toEqual({ tags: ['ARRI Alexa 35', 'Steadicam', 'FPV'], vimeo_url: 'https://vimeo.com/123456', youtube_url: 'https://www.youtube.com/@someone' })
      await patch(u, { tags: [], vimeo_url: null })
      const d = (await db.root.query('select tags, vimeo_url from public.creators where user_id = $1', [u])).rows[0]
      expect(d).toEqual({ tags: [], vimeo_url: null })
    })

    it('refuses too many tags, junk tags and links to other sites', async () => {
      const u = await makeUser(db)
      await apply(db, u)
      await fails(patch(u, { tags: Array.from({ length: 16 }, (_, i) => `tag ${i}`) }), 'invalid:tags')
      await fails(patch(u, { tags: ['<script>'] }), 'invalid:tags')
      await fails(patch(u, { tags: ['a'] }), 'invalid:tags')
      await fails(patch(u, { tags: ['x'.repeat(41)] }), 'invalid:tags')
      await fails(patch(u, { tags: 'FPV' }), 'invalid:tags')
      await fails(patch(u, { tags: [1, 2] }), 'invalid:tags')
      await fails(patch(u, { vimeo_url: 'https://evil.example/vimeo.com' }), /check constraint/)
      await fails(patch(u, { youtube_url: 'http://youtube.com/x' }), /check constraint/)
      await fails(patch(u, { youtube_url: 'https://youtube.com.evil.example/x' }), /check constraint/)
    })

    it('tabs and double spaces in tags are cleaned; tag search ignores extra spaces', async () => {
      const { userId, creatorId } = await liveCreator(db, admin)
      await patch(userId, { tags: ['\tSony  VENICE 2 ', 'drone\n'] })
      expect((await db.root.query('select tags from public.creators where id = $1', [creatorId])).rows[0].tags).toEqual(['Sony VENICE 2', 'drone'])
      await db.root.query(`update public.creator_rank set completeness = 100 where creator_id = $1`, [creatorId])
      const r = await db.asUser(null, (c) => c.query(`select id from public.search_creators(p_tag => '  sony   venice 2 ')`))
      expect(r.rows.map((x) => x.id)).toContain(creatorId)
    })

    it('links with quotes, angle brackets or backslashes are refused (no way to break out of an HTML attribute)', async () => {
      const u = await makeUser(db)
      await apply(db, u)
      const cases: Array<[string, string]> = [['vimeo_url', 'https://vimeo.com/1"onmouseover=alert(1)'], ['youtube_url', 'https://youtu.be/<img>'],
        ['website_url', "https://example.com/'x"], ['instagram_url', 'https://instagram.com/a\\b'], ['portfolio_url', 'https://example.com/<x>']]
      for (const [k, v] of cases) {
        await fails(patch(u, { [k]: v }), /check constraint|invalid:portfolio_url/)
      }
    })

    it('saving the same link again (only a trailing slash or capitals differ) is not a change', async () => {
      const { userId, creatorId } = await liveCreator(db, admin)
      await db.root.query(`update public.creators set website_url = 'https://Example.com', needs_review = false where id = $1`, [creatorId])
      await patch(userId, { website_url: 'https://example.com/' })
      expect((await db.root.query('select needs_review from public.creators where id = $1', [creatorId])).rows[0].needs_review).toBe(false)
    })

    it('changing tags or video links after approval sends the profile back for review', async () => {
      const { userId, creatorId } = await liveCreator(db, admin)
      await patch(userId, { tags: ['Drone'] })
      expect((await db.root.query('select needs_review from public.creators where id = $1', [creatorId])).rows[0].needs_review).toBe(true)
    })

    it('search finds creators by tag (any capitals) and by words in tags; results include tags', async () => {
      const { userId, creatorId } = await liveCreator(db, admin)
      await patch(userId, { tags: ['RED V-Raptor XL', 'Cooke 2x'], about: 'x'.repeat(10) })
      await db.svc.query('select public.recompute_ranks()')
      await db.root.query(`update public.creator_rank set completeness = 100 where creator_id = $1`, [creatorId])
      const byTag = await db.asUser(null, (c) => c.query(`select id, tags from public.search_creators(p_tag => 'red v-raptor xl')`))
      expect(byTag.rows.map((r) => r.id)).toContain(creatorId)
      expect(byTag.rows.find((r) => r.id === creatorId)?.tags).toEqual(['RED V-Raptor XL', 'Cooke 2x'])
      const byWord = await db.asUser(null, (c) => c.query(`select id from public.search_creators(p_q => 'cooke')`))
      expect(byWord.rows.map((r) => r.id)).toContain(creatorId)
      const none = await db.asUser(null, (c) => c.query(`select id from public.search_creators(p_tag => 'Cooke')`))
      expect(none.rows.map((r) => r.id)).not.toContain(creatorId)
    })

    it('the public profile shows tags and video links', async () => {
      const { userId, creatorId } = await liveCreator(db, admin)
      await patch(userId, { tags: ['Drone'], youtube_url: 'https://youtu.be/abc' })
      const slug = (await db.root.query('select slug from public.creators where id = $1', [creatorId])).rows[0].slug
      const p = (await db.asUser(null, (c) => c.query('select public.creator_public($1) as p', [slug]))).rows[0].p
      expect(p.creator).toMatchObject({ tags: ['Drone'], youtube_url: 'https://youtu.be/abc', vimeo_url: null })
    })

    it('the owner can read their own tags; nobody can write them directly', async () => {
      const u = await makeUser(db)
      await apply(db, u)
      const own = await db.asUser(u, (c) => c.query('select tags, vimeo_url, youtube_url from public.creators'))
      expect(own.rows).toHaveLength(1)
      await fails(db.asUser(u, (c) => c.query(`update public.creators set tags = '{x}'`)), /permission denied/)
    })
  })
})
