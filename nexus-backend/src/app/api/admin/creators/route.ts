import type { NextRequest } from 'next/server'
import { requireAdmin } from '@/lib/auth'
import { rpc } from '@/lib/db'
import { json, route } from '@/lib/http'
import { adminCreatorsQuery } from '@/lib/schemas'
import { query } from '../../_lib/reads'

const PAGE = 50

// Every creator in any status, for the admin table. `q` matches name, slug or sign-in email.
export const GET = route(async (req: NextRequest) => {
  const admin = await requireAdmin()
  const q = query(req, adminCreatorsQuery)
  const out = await rpc<{ total: number; items: unknown[] }>('admin_list_creators', {
    p_admin_id: admin.id,
    p_q: q.q ?? null,
    p_status: q.status ?? null,
    p_limit: PAGE,
    p_offset: (q.page - 1) * PAGE,
  })
  return json({ ...out, page: q.page, page_size: PAGE })
})
