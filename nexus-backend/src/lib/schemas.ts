import { z } from 'zod'

// Something a person can see: not only spaces, zero-width/format characters, combining marks or blank fillers.
const VISIBLE = /[^\s\p{Cc}\p{Cf}\p{Z}\p{M}\u115F\u1160\u3164\uFFA0\u2800]/u
const text = (max: number, min = 0) => {
  const t = z.string().trim().min(min).max(max)
  return min > 0 ? t.refine((v) => VISIBLE.test(v), 'nothing visible') : t
}
// An optional profile text: blank means "none" (stored as null), so re-saving a blank field is not a change.
const blankNull = (max: number) => text(max).nullable().transform((v) => v || null)
const optText = (max: number) => z.string().trim().max(max).optional().nullable()
const email = z.string().trim().toLowerCase().max(254).pipe(z.email())
const token = z.string().max(2048).optional()
// A link as the URL parser re-writes it (quotes and brackets come out percent-encoded), with no
// port and no user:password, and never containing a quote, bracket or backslash. Same rule as the
// database check creators_links_safe. For video sites a real path is required (not just the home page).
const link = (o: { protocol?: RegExp; hostname?: RegExp; max?: number; needPath?: boolean } = {}) =>
  z
    .url({ protocol: o.protocol ?? /^https?$/, ...(o.hostname ? { hostname: o.hostname } : {}) })
    .max(o.max ?? 500)
    .transform((u) => new URL(u))
    .refine((u) => !u.port && !u.username && !u.password && (!o.needPath || u.pathname.length > 1), 'invalid link')
    .transform((u) => u.href.replace(/'/g, '%27').replace(/`/g, '%60'))
    .pipe(z.string().max(o.max ?? 500).regex(/^[^"'`<>\\\s]+$/))
const httpUrl = link()
const cents = z.number().int().min(0).max(100_000_000)
// A gear or specialty tag, same rule as the database (tags_ok).
const tag = z
  .string()
  .max(200)
  .transform((t) => t.trim().replace(/\s+/g, ' '))
  .pipe(z.string().regex(/^[A-Za-z0-9][A-Za-z0-9 .+&'\/#-]{1,39}$/))
const VERSION = text(40, 1)
const isoDay = (offsetDays: number) => new Date(Date.now() + offsetDays * 86_400_000).toISOString().slice(0, 10)
const CATEGORIES = ['film', 'aerial', 'photo', 'art', 'd3', 'other', 'class', 'pottery', 'crochet', 'painting', 'cooking', 'music'] as const

export const waitlistCreate = z.object({
  role: z.enum(['client', 'creator']).default('client'),
  email,
  need: text(300, 3),
  craft: optText(60),
  city: text(80, 2),
  utm_source: optText(100),
  utm_medium: optText(100),
  utm_campaign: optText(100),
  ref: optText(40),
  landing: optText(200),
  turnstileToken: token,
})

export const waitlistDetails = z.object({
  edit_token: z.uuid(),
  date: optText(80),
  budget: optText(40),
})

export const otpRequest = z.object({ email, intent: z.enum(['creator', 'client']).optional(), turnstileToken: token })
export const otpVerify = z.object({ email, code: z.string().regex(/^\d{6}$/), intent: z.enum(['creator', 'client']).optional() })

export const profileComplete = z.object({
  display_name: text(80, 1),
  date_of_birth: z.iso.date(),
})

export const application = z.object({
  display_name: text(80, 2),
  category: z.enum(CATEGORIES),
  city: text(80, 2),
  region: optText(80),
  country: optText(80),
  portfolio_url: httpUrl,
  works_remote: z.boolean().default(false),
  starting_price_cents: cents.optional().nullable(),
  headline: optText(140),
  utm_source: optText(100),
  ref: optText(40),
  terms_version: VERSION.optional(), // the Terms version shown on the form; recorded before applying
  turnstileToken: token,
})

export const creatorPatch = z
  .object({
    display_name: text(80, 2),
    headline: blankNull(140),
    about: blankNull(4000),
    category_slug: z.enum(CATEGORIES),
    city: text(80, 2),
    region: blankNull(80),
    country: blankNull(80),
    works_remote: z.boolean(),
    starting_price_cents: cents.nullable(),
    price_on_request: z.boolean(),
    portfolio_url: httpUrl,
    website_url: httpUrl.nullable(),
    instagram_url: link({ protocol: /^https$/, hostname: /^(www\.)?instagram\.com$/, max: 300, needPath: true }).nullable(),
    vimeo_url: link({ protocol: /^https$/, hostname: /^(www\.|player\.)?vimeo\.com$/, max: 300, needPath: true }).nullable(),
    youtube_url: link({ protocol: /^https$/, hostname: /^((www|m)\.)?(youtube\.com|youtu\.be)$/, max: 300, needPath: true }).nullable(),
    tags: z.array(tag).max(15),
    avatar_path: text(300).nullable(),
    cover_path: text(300).nullable(),
    contact_email: email.nullable(),
    contact_phone: blankNull(40),
  })
  .partial()
  .strict()

export const service = z
  .object({
    kind: z.enum(['service', 'class']).default('service'),
    title: text(100, 2),
    description: optText(1000),
    price_cents: cents.optional().nullable(),
    price_on_request: z.boolean().default(false),
    duration_minutes: z.number().int().min(5).max(6000).optional().nullable(),
    group_size: z.number().int().min(1).max(500).optional().nullable(),
    skill_level: z.enum(['beginner', 'intermediate', 'advanced', 'all']).optional().nullable(),
    format: z.enum(['in_person', 'online', 'both']).optional().nullable(),
    sort: z.number().int().min(0).max(1000).default(0),
  })
  .strict()

export const mediaAdd = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('image'), storage_path: text(300, 10) }),
  z.object({ kind: z.literal('video_link'), url: link({ protocol: /^https$/, needPath: true }) }),
])

export const claimAdd = z.object({ claim: text(80, 2) })

export const inquiryCreate = z.object({
  creator_id: z.uuid(),
  name: text(80, 1),
  // From yesterday (UTC: still today in the Americas) to 10 years ahead.
  event_date: z.iso.date().refine((d) => d >= isoDay(-1) && d <= isoDay(3653), 'out of range').optional().nullable(),
  date_flexible: z.boolean().default(false),
  budget: optText(40),
  phone: optText(40),
  people: z.number().int().min(1).max(10_000).optional().nullable(),
  message: text(4000, 20),
  confirm_adult: z.boolean().optional(), // the "I'm 18 or older" box on the inquiry form (only true is recorded)
  terms_version: VERSION.optional(),
  turnstileToken: token,
})

export const messageCreate = z.object({ body: text(4000, 1) })
export const saveSet = z.object({ creator_id: z.uuid(), on: z.boolean() })
export const reportCreate = z.object({
  target_type: z.enum(['creator', 'inquiry', 'message', 'media', 'review']),
  target_id: z.uuid(),
  reason: text(1000, 5),
})
export const reviewCreate = z.object({
  inquiry_id: z.uuid(),
  rating: z.number().int().min(1).max(5),
  body: optText(2000),
})
export const disputeCreate = z.object({ reason: text(1000, 5) })

export const adminApplication = z.discriminatedUnion('action', [
  z.object({ action: z.literal('approve'), seen_updated_at: z.iso.datetime({ offset: true }) }),
  z.object({ action: z.literal('reject'), reason: text(500, 3) }),
])
export const adminCreator = z.discriminatedUnion('action', [
  z.object({ action: z.literal('hide'), reason: optText(500) }),
  z.object({ action: z.literal('unhide') }),
  z.object({ action: z.literal('clear_review') }),
])
export const adminModeration = z.discriminatedUnion('type', [
  z.object({ type: z.literal('media'), id: z.uuid(), status: z.enum(['approved', 'removed']) }),
  z.object({ type: z.literal('review'), id: z.uuid(), status: z.enum(['published', 'rejected']) }),
  z.object({ type: z.literal('report'), id: z.uuid(), status: z.enum(['actioned', 'dismissed']) }),
  z.object({ type: z.literal('claim'), id: z.uuid(), verified: z.boolean() }),
])

export const consentCreate = z.object({ kind: z.enum(['terms', 'adult']), version: VERSION })

export const adminUser = z.object({ action: z.literal('reset_age_gate'), email, reason: text(500, 3) })

export const searchQuery = z.object({
  q: z.string().max(80).optional(),
  category: z.enum(CATEGORIES).optional(),
  city: z.string().max(80).optional(),
  remote: z.enum(['true', 'false']).optional(),
  min_price: z.coerce.number().int().min(0).max(100_000_000).optional(),
  max_price: z.coerce.number().int().min(0).max(100_000_000).optional(),
  tag: text(40, 2).optional(),
  page: z.coerce.number().int().min(1).max(200).default(1),
})

// ── Reads (query strings) ─────────────────────────────────────────────────────
// An empty query value (?status=) means "not given".
const blank = (v: unknown) => (v === '' ? undefined : v)
const page = z.preprocess(blank, z.coerce.number().int().min(1).max(500).default(1))
const CREATOR_STATUSES = ['applied', 'approved', 'trialing', 'active', 'past_due', 'hidden', 'canceled', 'rejected'] as const

export const inquiryListQuery = z.object({
  as: z.preprocess(blank, z.enum(['creator', 'client']).optional()),
  status: z.preprocess(blank, z.enum(['new', 'replied', 'closed', 'blocked']).optional()),
  page,
})
export const threadQuery = z.object({
  before: z.preprocess(blank, z.uuid().optional()),
  limit: z.preprocess(blank, z.coerce.number().int().min(1).max(50).default(50)),
})
export const pageQuery = z.object({ page })
// GET /api/saves: ?ids_only=1 (or true) returns every saved id instead of a page of cards.
export const savesQuery = z.object({
  page,
  ids_only: z.preprocess(blank, z.enum(['1', 'true', '0', 'false']).optional()).transform((v) => v === '1' || v === 'true'),
})
export const adminCreatorsQuery = z.object({
  q: z.preprocess(blank, z.string().trim().max(254).optional()),
  status: z.preprocess(blank, z.enum(CREATOR_STATUSES).optional()),
  page,
})

// ── Image upload (same limits as the storage bucket in 0004_storage.sql) ─────
export const IMAGE_TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' } as const
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024
export const uploadUrlRequest = z
  .object({
    content_type: z.enum(Object.keys(IMAGE_TYPES) as [keyof typeof IMAGE_TYPES, ...(keyof typeof IMAGE_TYPES)[]]),
    size: z.number().int().min(1).max(MAX_IMAGE_BYTES),
  })
  .strict()

// ── Admin second factor (authenticator app) ───────────────────────────────────
export const mfaVerify = z.object({ factor_id: z.uuid(), code: z.string().regex(/^\d{6}$/) }).strict()
