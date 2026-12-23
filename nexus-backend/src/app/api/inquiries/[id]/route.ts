import type { NextRequest } from 'next/server'
import { requireUser } from '@/lib/auth'
import { rpc } from '@/lib/db'
import { json, parseId, route } from '@/lib/http'
import { withOtherAvatar } from '@/lib/images'
import { threadQuery } from '@/lib/schemas'
import { query, readLimit } from '../../_lib/reads'

type Ctx = { params: Promise<{ id: string }> }

// One conversation, for the client who sent it or the creator it was sent to. Anyone else gets
// 404 (never 403), so inquiry ids cannot be probed. Newest page of messages, oldest first;
// ?before=<message id> loads older ones. There is no read marker in the schema, so nothing is marked read.
export const GET = route<Ctx>(async (req: NextRequest, ctx) => {
  const user = await requireUser()
  const id = parseId((await ctx.params).id)
  const q = query(req, threadQuery)
  await readLimit(user.id, 'inbox')
  const out = await rpc('inquiry_thread', {
    p_user_id: user.id,
    p_inquiry_id: id,
    p_before: q.before ?? null,
    p_limit: q.limit,
  })
  return json(withOtherAvatar(out))
})
