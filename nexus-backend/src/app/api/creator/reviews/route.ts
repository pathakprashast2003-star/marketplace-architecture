import type { NextRequest } from 'next/server'
import { requireUser } from '@/lib/auth'
import { rpc } from '@/lib/db'
import { json, route } from '@/lib/http'
import { pageQuery } from '@/lib/schemas'
import { query, readLimit } from '../../_lib/reads'

const PAGE = 20

// The signed-in creator's own reviews (any status), newest first, with dispute state. Dispute one
// with POST /api/reviews/[id]/dispute {reason}. Someone without a creator profile gets 403 not_a_creator.
export const GET = route(async (req: NextRequest) => {
  const user = await requireUser()
  const q = query(req, pageQuery)
  await readLimit(user.id, 'creator_reviews', 120, 300)
  const out = await rpc<{ total: number; items: unknown[]; published: unknown }>('creator_reviews', {
    p_user_id: user.id,
    p_limit: PAGE,
    p_offset: (q.page - 1) * PAGE,
  })
  return json({ ...out, page: q.page, page_size: PAGE })
})
