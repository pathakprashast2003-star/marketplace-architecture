# Nexus backend

Next.js (App Router) + Supabase + Stripe + Resend. Built with the robust-backend-loop skill:
plan, tests first, adversarial review, fix, gate.

## How it is put together

- **Browsers can only read.** Row-level security is on for every table and clients have no
  write permission anywhere. Every change goes through an API route, which checks who is
  calling (plus bot check and rate limits) and then calls a database function as the server.
- **The rules live in the database** (`supabase/migrations/0002_functions.sql`), so a bug in
  app code cannot skip them: the Founding 100 counter, the creator status machine, inquiry
  limits, review rules, the age gate.
- **One creator status**: `applied → approved → trialing → active → past_due → hidden → canceled`
  (plus `rejected`). Public = `trialing`, `active`, `past_due`.
- **Stripe events are hints.** Each one makes the server re-read the live subscription from
  Stripe; an older read can never overwrite a newer one. Events are recorded by id.
- **Email is queued** in `email_outbox`, sent by a worker, retried with backoff.

## Folders

| Path | What |
|---|---|
| `supabase/migrations/` | Tables, functions, security rules, storage. Run in order. |
| `supabase/rollback/down.sql` | Undoes the migrations (destroys data). `000N_down.sql` undoes one later migration (no data lost). |
| `src/lib/` | Shared server code: auth, validation, billing, email, guards. |
| `src/app/api/` | The routes (list below). |
| `tests/db/` | Database tests on a real Postgres (security, concurrency, billing, inquiries). |
| `tests/unit/` | Webhook, validation, redirect, email tests. |

## Routes

| Route | Who | What |
|---|---|---|
| `POST/PATCH /api/waitlist` | anyone | Pre-launch request; optional date and budget |
| `GET /api/founding` | anyone | Real number of Founding spots open, and the real total (`{open, total}`) |
| `POST /api/auth/otp`, `/api/auth/verify` | anyone | Email sign-in code |
| `GET /api/auth/google`, `/auth/callback` | anyone | Google sign-in |
| `POST /api/profile` | signed in | Name + date of birth (age gate) |
| `POST /api/consent` | signed in | Record acceptance of the current Terms (`kind: terms`) or "I'm 18+" (`kind: adult`) |
| `GET /api/me` | signed in | Dashboard data (`billing.current_period_end` = next renewal date, or last paid day when cancelling) |
| `POST /api/apply` | verified adult | Creator application |
| `PATCH /api/creator`, `/api/creator/services`, `/media`, `/claims` | creator | Edit own profile. Avatar/cover must be one of the creator's own **approved** gallery images (`409 image_not_approved` otherwise) |
| `GET /api/creator` | creator | Own full profile for the edit page (services, media with 5-minute image links, claims, contact) |
| `GET /api/creator/reviews` | creator | Own reviews (any status) with dispute state; dispute via `POST /api/reviews/[id]/dispute` |
| `DELETE /api/creator/claims/[id]` | creator | Remove one of their own claims (others answer 404) |
| `POST /api/creator/media/upload-url` | creator | One-time upload link for a JPEG/PNG/WebP (≤ 8 MB) in the creator's own folder |
| `GET /api/creators`, `/api/creators/[slug]` | anyone | Search (`q`, `category`, `city`, `tag`, price) and public profile |
| `GET /api/creators/[slug]/contact` | verified adult | Creator contact details |
| `GET /api/img/<creator_id>/<file>` | anyone | Public image: 302 to a 5-minute signed link (browser cache 240 s, CDN 30 s) if it is an approved gallery image of a live creator (avatar/cover are always one), else 404. Cards and profiles give it ready-made as `avatar_src`/`cover_src`/`src` |
| `POST /api/saves`, `/api/reports`, `/api/reviews` | signed in | Save, report, review |
| `GET /api/saves` | signed in | My saved creators as search cards (24 a page); `?ids_only=1` = every saved id (≤ 1000) |
| `POST /api/inquiries`, `/[id]/messages`, `/[id]/block` | verified adult | Inquiry pipeline |
| `GET /api/inquiries`, `/api/inquiries/[id]` | signed in | Inbox (`as`, `status`, `page`) and one thread (`before`, `limit`); others' threads answer 404 |
| `GET /api/auth/mfa`, `POST /api/auth/mfa/enroll`, `/verify` | signed in (adding an app: admins only) | Authenticator app: status, add (QR + secret), check a 6-digit code (session becomes aal2). Adding an app emails the account |
| `POST /api/billing/checkout`, `/portal` | creator | Stripe Checkout and Customer Portal (Stripe unreachable: `502 billing_unavailable`, `retry-after`) |
| `POST /api/stripe/webhook` | Stripe | Signature-checked, idempotent |
| `GET /api/cron/[outbox|grace|reconcile|nightly|weekly]` | scheduler | Needs `CRON_SECRET` |
| `/api/admin/*` | admin + MFA | Review queue, hide/unhide, moderation |
| `GET /api/admin/applications/[id]`, `/api/admin/creators`, `/api/admin/analytics` | admin + MFA | Applicant detail, all-creators table (`q`, `status`, `page`), dashboard numbers |
| `POST /api/admin/users` | admin + MFA | Reset a mistaken birth date (blocked or under 18), with a logged reason |
| `DELETE /api/account` | signed in | Delete everything |
| `GET/POST /api/unsubscribe` | link in email | Stop update emails (POST answers `{ok:true}` to `Accept: application/json`, a page otherwise) |

## Setup (once the accounts exist)

1. **Supabase**: create a project. Run every file in `supabase/migrations/` in order, `0001` to `0011`
   (SQL editor or `supabase db push`). Turn on point-in-time recovery / daily backups.
2. **Supabase Auth**:
   - Enable Email (set the email template to show the 6-digit `{{ .Token }}`) and Google.
   - Site URL = your domain. Redirect URLs: exactly `https://YOUR-DOMAIN/auth/callback` (no wildcards).
   - Turn on MFA (TOTP). Make Tyrone an admin:
     `update public.user_roles set role = 'admin' where user_id = '<his user id>';`
     He must enrol an authenticator app; admin routes refuse without it.
3. **Stripe** (test mode first): one product, one recurring price of $19.99/month → `STRIPE_PRICE_ID`.
   Webhook endpoint `https://YOUR-DOMAIN/api/stripe/webhook` with events:
   `checkout.session.completed`, `customer.subscription.*`, `invoice.paid`,
   `invoice.payment_failed`, `invoice.payment_action_required`, `customer.deleted`.
   Enable the Customer Portal (update card, cancel). Turn on Stripe's trial-ending and failed-payment emails.
4. **Resend**: verify two sending subdomains (one for account/billing email, one for inquiry
   email) with SPF, DKIM and DMARC.
5. **Cloudflare Turnstile**: create a widget; the secret goes in `TURNSTILE_SECRET_KEY` and the site key in
   `TURNSTILE_SITE_KEY` (the build writes it into every page; a production build fails without it or with a test key).
6. **Sentry** (optional): create a project and set `SENTRY_DSN`. Every error `src/lib/observe.ts` logs is also
   sent to Sentry with plain `fetch` (no SDK): error type, scrubbed message, tags `where`/`env`/`release`, and the
   scrubbed extras; never request bodies, emails, names, IPs or cookies. Sending gives up after 2 s and never fails a request.
7. **Vercel**: import the repo, set every variable from `.env.example`. `vercel.json` schedules
   the jobs (the 5-minute and hourly ones need a paid Vercel plan; on the free plan point any
   scheduler at the same URLs with the `Authorization: Bearer <CRON_SECRET>` header).

## Browser security (phase 5)

- **Session cookies** are `HttpOnly`, `SameSite=Lax`, `Path=/`, and `Secure` in production
  (`src/lib/supabase-server.ts`); page scripts never see them.
- **Content-Security-Policy** on every page (`src/middleware.ts`, `src/lib/csp.ts`): scripts only from this site,
  Cloudflare Turnstile, the sha256 of each inline `<script>` in the synced pages (computed by
  `scripts/sync-frontend.mjs` into `.csp-hashes.json`) and a per-request nonce for Next-rendered pages (`/hire/*`,
  404). Inline event handlers (`onclick="…"`) and `javascript:` links are blocked: the sync lists any it finds, and
  while any remain the policy is sent as `Content-Security-Policy-Report-Only` instead of enforced.
- **One host**: on production, any host other than `APP_URL`'s (and those in `ALLOWED_ORIGINS`) is redirected
  (308) to `APP_URL` with the same path and query; Stripe webhooks and cron calls are not. Vercel preview
  deployments are not redirected: add their address to `ALLOWED_ORIGINS` or their POSTs are refused.
- **Images**: an avatar or cover is always an approved gallery image; public image links live 5 minutes.

## Tests

```
npm install
npm test            # needs a local Postgres; set TEST_PG_URL=postgres://user@host:port
npm run typecheck
npm run build
```

Without a Postgres the database tests are skipped and say so.

## Settings an admin can change without a deploy

Table `app_settings`: `grace_days` (7), `min_completeness` (40), `ranking_mode`
(`launch` or `weighted`), `founding_trial_days` (90), `standard_trial_days` (30),
`approval_expiry_days` (30), `monthly_price_cents` (1999 when unset; display only, shown on creator pages
and in analytics: change it together with the Stripe price), `terms_version` (date of the current Terms; change it when the Terms
change and everyone is asked to accept again), `adult_statement_version` (`v1`).

## Who must prove what

| Action | Needs |
|---|---|
| Apply as a creator | Verified email, real date of birth 18+, current Terms accepted |
| Send an inquiry, see contact details | Verified email, current Terms, and either a birth date 18+ or "I'm 18 or older" ticked |
| Review | Same as inquiry (plus the review rules) |
| Under 13 entered by mistake | Admin reset via `POST /api/admin/users` (reason logged, person emailed) |

Ages are counted on the calendar date of the last time zone on Earth (UTC-12), so nobody passes 13 or 18 before
their birthday has started where they live (people east of it may wait up to a day).

## Not built yet

- Pages (sign-up, login, apply, dashboard, inbox, admin). Only the API exists.
- Learner plan ($11.99) is waitlist only, as agreed.
