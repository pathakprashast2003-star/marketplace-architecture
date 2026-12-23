import type { NextRequest } from 'next/server'
import { requireUser } from '@/lib/auth'
import { rpc } from '@/lib/db'
import { rateLimit } from '@/lib/guards'
import { json, readJson, route } from '@/lib/http'
import { withCardSrc } from '@/lib/images'
import { pageQuery, saveSet } from '@/lib/schemas'
import { query, readLimit } from '../_lib/reads'

export const POST = route(async (req: NextRequest) => {
  const user = await requireUser()
  const body = await readJson(req, saveSet)
  await rateLimit(`save:user:${user.id}`, 120, 3600)
  await rpc('set_save', { p_user_id: user.id, p_creator_id: body.creator_id, p_on: body.on })
  return json({ ok: true, saved: body.on })
})

const SAVES_PAGE = 24

// My saved creators, newest first, as search cards. A creator who is no longer public comes back
// with available=false and only id/slug/name, so the page can offer "remove".
export const GET = route(async (req: NextRequest) => {
  const user = await requireUser()
  const q = query(req, pageQuery)
  await readLimit(user.id, 'saves')
  const out = await rpc<{ total: number; items: unknown[] }>('list_saves', {
    p_user_id: user.id,
    p_limit: SAVES_PAGE,
    p_offset: (q.page - 1) * SAVES_PAGE,
  })
  return json({ ...out, items: out.items.map(withCardSrc), page: q.page, page_size: SAVES_PAGE })
})
