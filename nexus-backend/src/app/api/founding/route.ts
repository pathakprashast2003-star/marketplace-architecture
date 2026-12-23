import { rpc } from '@/lib/db'
import { json, preflight, route } from '@/lib/http'

export const OPTIONS = preflight

// The real number of Founding spots still open. Never a made-up figure.
export const GET = route(
  async () => {
    // `total` is the real size of the Founding programme (founding_limit, at most 100), read with `open`.
    const s = await rpc<{ open: number; total: number }>('founding_status')
    return json({ open: s.open, total: s.total }, 200, { 'cache-control': 'public, s-maxage=60, stale-while-revalidate=300' })
  },
  { cors: true },
)
