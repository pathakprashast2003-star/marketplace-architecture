# Kinlo read API (phase 2)

Contract for the page agents. Every route is same-origin, uses the session cookie, and answers JSON with
`cache-control: no-store`. Errors are always `{"error": "<code>"}` (plus `"fields": [...]` for `invalid_input`).

Common error codes: `401 unauthenticated` (send to `/login?redirect=`), `403 forbidden`, `403 mfa_required`
(admin without the second factor: send to `/admin/mfa`), `403 not_a_creator`, `404 not_found`,
`400 invalid_input`, `409 invalid_state` / `limit_reached` / `already_enrolled` / `image_not_approved`, `429 rate_limited` (has `retry-after`).

Server side: `supabase/migrations/0006_reads.sql` (server-only read functions), `0007_public_images.sql`
(the public image check), `0008_page_gaps.sql` (phase 4B: moderation names, hide notes, thread review state,
creator reviews, claim delete, saved ids), `nexus-backend/src/app/api/**`.

| Method + path | Who | Query / body | Answer (one line) |
|---|---|---|---|
| `GET /api/img/<creator_id>/<file>.<jpg\|png\|webp>` | anyone (no cookie needed) | `w` (accepted, ignored for now) | `302` to a signed storage link (5 min), `cache-control: public, max-age=240, s-maxage=30`; only approved gallery images of live creators (avatar/cover are always one); anything not public, malformed or missing → `404 {"error":"not_found"}`; `429` past 1200 a 5 min per address |
| `GET /api/inquiries` | signed in | `as=creator\|client` (default: creator if you have a creator profile), `status=new\|replied\|closed\|blocked`, `page` (1–500) | `{as, total, page, page_size: 20, items: [{id, status, created_at, last_message_at, other, brief, last_message}]}` |
| `GET /api/inquiries/[id]` | the client who sent it or the creator it was sent to; anyone else gets 404 | `before=<message id>` (older page), `limit` (1–50, default 50) | `{as, inquiry: {id, status, created_at, first_reply_at, brief}, other, can_reply, messages: [{id, sender: 'me'\|'them', body, created_at}], has_more, next_before, review}`; client view: `other.id` (creator id, for reporting) and `review: {already_reviewed, status, eligible_from, can_review_now, reason}`; creator view: `review: null` |
| `GET /api/saves` | signed in | `page` | `{total, page, page_size: 24, items: [card + {available, saved_at}]}` |
| `GET /api/saves?ids_only=1` | signed in | – | `{total, ids: [creator id, newest first, ≤ 1000], truncated}` (for the hearts on public pages) |
| `GET /api/creator/reviews` | creator (any status) | `page` | `{total, page, page_size: 20, published: {count, average}, items: [{id, inquiry_id, rating, body, status, created_at, client_name, disputed, disputed_at, dispute_reason, dispute_open, can_dispute}]}` |
| `DELETE /api/creator/claims/[id]` | creator (not rejected) | – | `{ok: true}`; someone else's or unknown id → `404 not_found` |
| `GET /api/me` (additions) | signed in | – | `creator.submitted_at` (when the latest application was sent; set again on every re-application; use it as the submission date), `creator.created_at`, `profile.signup_intent` (`'creator'`, `'client'` or null: the sign-up path last chosen at `/api/auth/verify` or Google) and `price: {monthly_cents}` (`app_settings.monthly_price_cents`, else 1999). `billing.current_period_end` (ISO time or null: when the current Stripe billing period ends, i.e. the next renewal date, or the last paid day when `billing.cancel_at_period_end` is true; null with no subscription, when canceled, or before the first sync after migration 0010). |
| `GET /api/admin/moderation` | admin + MFA | – | `{media, reviews, reports, claims, signed_url_expires_in: 300}`; every item has `creator: {id, display_name, slug, status}` (a report: the creator it is about, or null); media images have `signed_url` (5 min) |
| `GET /api/creator` | creator (any status) | – | `{creator: {...own columns, avatar_url, cover_url, contact_email, contact_phone}, services, media: [{..., signed_url}], claims, signed_url_expires_in: 300}` |
| `POST /api/creator/media/upload-url` | creator (not rejected) | `{content_type: 'image/jpeg'\|'image/png'\|'image/webp', size: bytes ≤ 8388608}` | `{signed_url, token, storage_path, method: 'PUT', headers, max_bytes, expires_in: 7200}` |
| `GET /api/admin/applications/[id]` | admin + MFA | – | `{creator: {...all columns, avatar_url, cover_url}, email, billing, services, media: [{..., status, signed_url}], claims, duplicate, history, signed_url_expires_in}` |
| `GET /api/admin/creators` | admin + MFA | `q` (name, slug or email, ≤ 254), `status` (any creator status), `page` | `{total, page, page_size: 50, items: [{id, slug, display_name, email, status, hidden_reason, hidden_note, hidden_at, ...}]}` (`hidden_note`: the reason typed on the latest admin hide, only while hidden by an admin) |
| `GET /api/admin/analytics` | admin + MFA | – | `{creators_by_status, hidden_by_reason, founding, trials_ending_7d, approved_not_activated, past_due, mrr, inquiries, applications_7d, renewals_14d, generated_at}` |
| `GET /api/auth/mfa` | signed in | – | `{enrolled, factors: [{id, friendly_name, status, created_at}], current_level, next_level}` |
| `POST /api/auth/mfa/enroll` | admin role (no verified app yet); anyone else `403 forbidden` | no body | `{factor_id, qr_code (data URI), secret, uri}` |
| `POST /api/auth/mfa/verify` | signed in (finishing a NEW app: admin role only, else `403 forbidden`) | `{factor_id, code: '123456'}` | `{ok: true, level: 'aal2'}` and new session cookies; wrong code or unknown factor → `400 invalid_code`. Finishing a new app emails the account "An authenticator app was added" |

Notes that matter for pages:

- **Render every text field as text** (`textContent`), never as HTML: message bodies, names, briefs.
- **No read marker exists** in the schema, so there is no `unread` flag. `last_message.from === 'them'` means
  "waiting for your reply"; use that for a dot/badge.
- **A client never sees `blocked`**: a blocked conversation shows to the client as `closed`, with `can_reply: false`.
- Inquiries do **not store city or craft**. `brief` is what the client gave: `event_date`, `date_flexible`,
  `budget`, `people_count` (and `phone` in the thread only). The creator's `city`/`category_slug` are in the
  client's thread view under `other`.
- Images on public pages: use the ready-made **`*_src`** fields as `<img src>`. Search cards
  (`/api/creators` `results[]`), saved cards (`/api/saves` `items[]`) and the profile (`/api/creators/[slug]`
  `creator`) have `avatar_src` / `cover_src`; profile `media[]` items have `src` (null for video links); a
  client's inbox and thread have `other.avatar_src`. Each is `/api/img/<path>` (or null when there is no
  image) next to the unchanged `*_path` / `storage_path` field. The route answers 404 once a creator is
  hidden or an image is removed (and for an inbox row whose creator is no longer live), so give every `<img>`
  a fallback (`onerror` → initials/placeholder). Owner and admin views keep their **signed URLs valid 5
  minutes** (they also show pending images): re-fetch the page data rather than caching those links.
- Read limits: inbox + thread share 300 calls per 5 minutes per person; `/api/creator` 120 per 5 minutes.
  Poll the inbox no faster than every 15 s.

## Examples

### GET /api/inquiries?status=new  (as a creator)
```json
{
  "as": "creator", "total": 1, "page": 1, "page_size": 20,
  "items": [{
    "id": "5b0c…", "status": "new",
    "created_at": "2026-12-20T14:03:11.52+00:00", "last_message_at": "2026-12-20T14:03:11.52+00:00",
    "other": { "name": "Sam" },
    "brief": { "event_date": "2027-06-14", "date_flexible": true, "budget": "$500-$1,500", "people_count": 40 },
    "last_message": { "preview": "Hi! We are planning a small wedding…", "from": "them" }
  }]
}
```
As a client, `other` is `{ "name": "Maya Films", "slug": "maya-films", "avatar_path": "<creator_id>/<file>.jpg", "avatar_src": "/api/img/<creator_id>/<file>.jpg" }`.

### GET /api/inquiries/5b0c…?limit=50
```json
{
  "as": "client",
  "inquiry": { "id": "5b0c…", "status": "replied", "created_at": "…", "first_reply_at": "…",
               "brief": { "event_date": "2027-06-14", "date_flexible": true, "budget": "$500", "people_count": 40, "phone": "555-0100" } },
  "other": { "name": "Maya Films", "slug": "maya-films", "avatar_path": null, "avatar_src": null, "category_slug": "film", "city": "Austin", "available": true },
  "can_reply": true,
  "messages": [
    { "id": "m1…", "sender": "me", "body": "Hi! We are planning…", "created_at": "…" },
    { "id": "m2…", "sender": "them", "body": "Yes, I am free that day.", "created_at": "…" }
  ],
  "has_more": false, "next_before": null
}
```
Older messages: `GET /api/inquiries/5b0c…?before=<next_before>`. Send a reply with the existing
`POST /api/inquiries/[id]/messages {body}`.

### GET /api/saves
```json
{
  "total": 2, "page": 1, "page_size": 24,
  "items": [
    { "id": "c1…", "slug": "maya-films", "display_name": "Maya Films", "headline": "Wedding films", "category_slug": "film",
      "city": "Austin", "region": "TX", "works_remote": false, "starting_price_cents": 50000, "price_on_request": false,
      "avatar_path": null, "cover_path": null, "founding_number": 7, "tags": ["Drone"], "available": true, "saved_at": "…",
      "avatar_src": null, "cover_src": null },
    { "id": "c2…", "slug": "old-studio", "display_name": "Old Studio", "available": false, "saved_at": "…" }
  ]
}
```
Remove with the existing `POST /api/saves {creator_id, on: false}`.

### GET /api/creator
```json
{
  "creator": { "id": "c1…", "slug": "maya-films", "status": "trialing", "hidden_reason": null, "canceled_reason": null,
    "display_name": "Maya Films", "headline": "…", "about": "…", "category_slug": "film", "city": "Austin", "region": "TX",
    "country": "US", "works_remote": false, "starting_price_cents": 50000, "price_on_request": false,
    "portfolio_url": "https://…", "website_url": null, "instagram_url": null, "vimeo_url": null, "youtube_url": null,
    "tags": ["Drone"], "avatar_path": "c1…/a.jpg", "cover_path": null, "founding_number": 7, "approved_at": "…",
    "reject_reason": null, "needs_review": false, "referral_code": "ab12cd34ef", "created_at": "…", "updated_at": "…",
    "avatar_url": "https://….supabase.co/storage/v1/object/sign/media/c1…/a.jpg?token=…", "cover_url": null,
    "contact_email": "maya@example.com", "contact_phone": null },
  "services": [{ "id": "s1…", "kind": "service", "title": "Wedding film", "description": null, "price_cents": 150000,
                 "price_on_request": false, "duration_minutes": null, "group_size": null, "skill_level": null,
                 "format": null, "sort": 0, "created_at": "…" }],
  "media": [{ "id": "m1…", "kind": "image", "storage_path": "c1…/b.webp", "url": null, "provider": null,
              "status": "pending", "sort": 0, "created_at": "…", "signed_url": "https://…" }],
  "claims": [{ "id": "k1…", "claim": "FAA Part 107", "verified": false, "created_at": "…" }],
  "signed_url_expires_in": 300
}
```
Save edits with the existing `PATCH /api/creator` (same field names).

### POST /api/creator/media/upload-url
Request `{"content_type": "image/webp", "size": 734003}` →
```json
{
  "signed_url": "https://….supabase.co/storage/v1/object/upload/sign/media/c1…/7f7e….webp?token=…",
  "token": "…", "storage_path": "c1…/7f7e….webp",
  "method": "PUT", "headers": { "content-type": "image/webp" },
  "max_bytes": 8388608, "expires_in": 7200
}
```
Then `PUT signed_url` with the file as the body and that `content-type`, then
`POST /api/creator/media {"kind": "image", "storage_path": "<storage_path>"}`. The image waits for approval
(`status: "pending"`). Over 60 files → `409 limit_reached`; a rejected application → `409 invalid_state`.

**Avatar / cover (since 0009):** `PATCH /api/creator {avatar_path | cover_path}` accepts only the
`storage_path` of one of the creator's own gallery images with `status: "approved"` (or `null` to remove).
Anything else (pending, removed, someone else's, never registered) → `409 image_not_approved`. So the flow is:
upload as a gallery image (above) → a person approves it → offer "Use as profile photo / cover" on approved
images. The current avatar/cover keeps showing until the creator picks another approved one. Deleting the
gallery image that is the avatar/cover (or an admin removing it) also takes it off the profile.

### GET /api/admin/applications/c1…
```json
{
  "creator": { "id": "c1…", "user_id": "…", "slug": "maya-films", "status": "applied", "display_name": "Maya Films",
    "…": "every creator column", "applications_count": 1, "duplicate_of": null, "utm_source": "tiktok",
    "updated_at": "2026-12-23T10:11:12.123456+00:00", "avatar_url": null, "cover_url": null },
  "email": "maya@example.com",
  "billing": { "trial_days": null, "trial_ends_at": null, "approval_expires_at": null, "stripe_customer_id": null,
    "stripe_subscription_id": null, "stripe_status": null, "cancel_at_period_end": false, "past_due_since": null,
    "had_trial": false, "trial_abuse": false, "contact_email": null, "contact_phone": null },
  "services": [], "media": [{ "id": "…", "kind": "image", "storage_path": "…", "url": null, "provider": null,
    "status": "pending", "created_at": "…", "signed_url": "https://…" }],
  "claims": [], "duplicate": null,
  "history": [{ "action": "reject", "detail": { "reason": "Portfolio link broken" }, "created_at": "…" }],
  "signed_url_expires_in": 300
}
```
Approve with the existing `POST /api/admin/applications/[id] {"action": "approve", "seen_updated_at": creator.updated_at}`
(pass the string unchanged; `409 changed_since_viewed` means reload).

### GET /api/admin/creators?q=maya&status=trialing&page=1
```json
{
  "total": 1, "page": 1, "page_size": 50,
  "items": [{ "id": "c1…", "slug": "maya-films", "display_name": "Maya Films", "email": "maya@example.com",
    "status": "trialing", "hidden_reason": null, "canceled_reason": null, "category_slug": "film", "city": "Austin",
    "founding_number": 7, "approved_at": "…", "needs_review": false, "created_at": "…", "updated_at": "…",
    "stripe_status": "trialing", "trial_ends_at": "…", "past_due_since": null, "cancel_at_period_end": false }]
}
```

### GET /api/admin/analytics
```json
{
  "creators_by_status": { "applied": 4, "trialing": 12, "active": 3, "past_due": 1 },
  "hidden_by_reason": { "payment": 0, "admin": 1 },
  "founding": { "claimed": 16, "total": 100, "open": 84 },
  "trials_ending_7d": 2, "approved_not_activated": 1, "past_due": 1,
  "mrr": { "paying_creators": 4, "price_cents": 1999, "estimated_cents": 7996 },
  "inquiries": { "last_7d": 18, "last_30d": 51 },
  "applications_7d": 5,
  "renewals_14d": { "count": 3, "items": [{ "id": "…", "slug": "…", "display_name": "…", "founding_number": 2, "trial_ends_at": "…" }] },
  "generated_at": "…"
}
```
Statuses with no creators are absent from `creators_by_status` (treat missing as 0). Price is
`app_settings.monthly_price_cents` if set, else 1999. `applications_7d` = creator rows created in the last 7 days.

### MFA (admin second factor)
`GET /api/auth/mfa` → `{"enrolled": false, "factors": [], "current_level": "aal1", "next_level": "aal1"}`

`POST /api/auth/mfa/enroll` →
```json
{ "factor_id": "9d1e…", "qr_code": "data:image/svg+xml;utf-8,%3Csvg…", "secret": "JBSWY3DPEHPK3PXP", "uri": "otpauth://totp/Kinlo:…" }
```
Show `qr_code` in an `<img src>`, the secret in a copyable field, then ask for a code.

`POST /api/auth/mfa/verify {"factor_id": "9d1e…", "code": "123456"}` → `{"ok": true, "level": "aal2"}`.
After sign-in on later visits: `GET /api/auth/mfa`; if `next_level === 'aal2' && current_level !== 'aal2'`, ask for
a code and verify with the verified factor's id. Limits: 5 tries a minute, 20 an hour (`429` after that).

### Phase 4B additions (0008)

`GET /api/inquiries/[id]` as the client now has `other.id` and a `review` block worked out with the same rules
as `POST /api/reviews`:
```json
"review": { "already_reviewed": false, "status": null, "eligible_from": "2026-11-27T14:03:11.52+00:00",
            "can_review_now": true, "reason": null }
```
`reason` is `null` (show the form), `"too_early"` (show `eligible_from`: 7 days after the inquiry and after
the account was made), `"already_reviewed"` (`status` is that review's `pending|published|rejected`) or
`"not_eligible"` (no reply yet, or not allowed; a blocked client is never told more). Report the creator
with `POST /api/reports {"target_type": "creator", "target_id": other.id, "reason": "..."}`.

`GET /api/creator/reviews` →
```json
{ "total": 1, "page": 1, "page_size": 20, "published": { "count": 1, "average": 5 },
  "items": [{ "id": "7e1a…", "inquiry_id": "5b0c…", "rating": 5, "body": "Lovely film", "status": "published",
              "created_at": "…", "client_name": "Sam", "disputed": false, "disputed_at": null,
              "dispute_reason": null, "dispute_open": false, "can_dispute": true }] }
```
Dispute with the existing `POST /api/reviews/[id]/dispute {"reason": "5 to 1000 characters"}` (once per review;
again, or someone else's → `404 not_found`).

`GET /api/saves?ids_only=1` → `{"total": 2, "ids": ["c2…", "c1…"], "truncated": false}`.

### Phase 5 hardening (0009)

- `GET /api/founding` → `{"open": 84, "total": 100}`: `total` is the real programme size
  (`least(founding_limit, 100)`), read with `open` in one query.
- `POST /api/unsubscribe?t=…` with `Accept: application/json` → `{"ok": true}` (the HTML page otherwise; a bad
  link is `400 {"error": "invalid_link"}` either way).
- `GET /api/auth/google?intent=creator|client` failures redirect to `/login?error=rate_limited` or
  `/login?error=sign_in_unavailable` (never JSON). A valid `intent` is remembered as `profile.signup_intent`.
- `POST /api/inquiries/[id]/messages`: also `429 rate_limited` past 30 messages an hour from one person in one
  thread. The other side gets at most one "new message" email per thread every 15 minutes (messages still arrive).
- Session cookies are `HttpOnly`: page scripts cannot read them (use `GET /api/me`).
- Every page has a Content-Security-Policy: no inline event handlers (`onclick="…"`), no `javascript:` links, no
  inline scripts other than the `<script>` blocks in the page files themselves (their hashes are taken at build).
