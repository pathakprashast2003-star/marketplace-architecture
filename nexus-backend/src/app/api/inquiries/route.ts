import { after, type NextRequest } from 'next/server'
import { requireUser } from '@/lib/auth'
import { rpc } from '@/lib/db'
import { flushSoon } from '@/lib/email'
import { rateLimitIp, verifyTurnstile } from '@/lib/guards'
import { json, readJson, route } from '@/lib/http'
import { withOtherAvatar } from '@/lib/images'
import { inquiryCreate, inquiryListQuery } from '@/lib/schemas'
import { query, readLimit } from '../_lib/reads'

// The core product. Limits: per network address here; per account, per creator and per pair
// inside the database. The inquiry is saved first; the email is queued and retried on its own.
export const POST = route(async (req: NextRequest) => {
  const user = await requireUser()
  const body = await readJson(req, inquiryCreate)
  const ipHash = await rateLimitIp(req, 'inquiry', 20, 3600)
  await verifyTurnstile(body.turnstileToken, req)
  // The inquiry form carries the "I'm 18 or older" box and the Terms line; record them first.
  // The database then checks both again inside send_inquiry.
  if (body.terms_version) await rpc('record_consent', { p_user_id: user.id, p_kind: 'terms', p_version: body.terms_version, p_ip_hash: ipHash, p_source: 'inquiry' })
  if (body.confirm_adult === true) {
    const adultVersion = await rpc<string>('setting_text', { p_key: 'adult_statement_version', p_default: 'v1' })
    await rpc('record_consent', { p_user_id: user.id, p_kind: 'adult', p_version: adultVersion, p_ip_hash: ipHash, p_source: 'inquiry' })
  }
  const id = await rpc<string>('send_inquiry', {
    p_user_id: user.id,
    p_creator_id: body.creator_id,
    p_name: body.name,
    p_event_date: body.event_date ?? null,
    p_date_flexible: body.date_flexible,
    p_budget: body.budget ?? null,
    p_phone: body.phone ?? null,
    p_people: body.people ?? null,
    p_message: body.message,
    p_ip_hash: ipHash,
  })
  after(flushSoon)
  return json({ ok: true, id }, 201)
})

const INBOX_PAGE = 20

// The inbox. `as=creator`: inquiries sent to my creator profile; `as=client`: inquiries I sent
// (default: creator if I have a profile). Only my own conversations; a client sees "blocked" as "closed".
export const GET = route(async (req: NextRequest) => {
  const user = await requireUser()
  const q = query(req, inquiryListQuery)
  await readLimit(user.id, 'inbox')
  const out = await rpc<{ as: string; total: number; items: unknown[] }>('list_inquiries', {
    p_user_id: user.id,
    p_as: q.as ?? null,
    p_status: q.status ?? null,
    p_limit: INBOX_PAGE,
    p_offset: (q.page - 1) * INBOX_PAGE,
  })
  return json({ ...out, items: out.items.map(withOtherAvatar), page: q.page, page_size: INBOX_PAGE })
})
