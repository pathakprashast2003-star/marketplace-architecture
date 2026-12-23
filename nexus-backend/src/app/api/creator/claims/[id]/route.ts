import { requireUser } from '@/lib/auth'
import { rpc } from '@/lib/db'
import { rateLimit } from '@/lib/guards'
import { json, parseId, route } from '@/lib/http'

type Ctx = { params: Promise<{ id: string }> }

// A creator removes one of their own claims. Someone else's claim, or one that does not exist,
// is 404 (decided in the database by delete_claim, which only matches the caller's own creator).
export const DELETE = route<Ctx>(async (_req, ctx) => {
  const user = await requireUser()
  const id = parseId((await ctx.params).id)
  await rateLimit(`creator_edit:user:${user.id}`, 60, 3600)
  await rpc('delete_claim', { p_user_id: user.id, p_claim_id: id })
  return json({ ok: true })
})
