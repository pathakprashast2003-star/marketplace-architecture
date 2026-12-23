# Kinlo front-end build plan (Dec 23, 2026)

Source of truth for every agent working on the front end. Read it before you touch anything.
Audit that produced it: the 5-agent front-end audit, Dec 23 (summary in the chat; key gaps listed per phase below).

## Decisions (fixed, do not re-open)

1. **Contacting a creator needs a one-time email code sign-in plus an "I'm 18 or older" tick.**
   The backend already requires this for POST /api/inquiries. Copy that says "No account needed" changes to
   "Free to ask. Sign in with a one-time email code." The /api/waitlist inquiry path is retired from
   creator profiles and Explore (the home-page join form may keep /api/waitlist, with a Turnstile token).
2. **The browser never talks to Supabase directly.** Every read and write goes through `/api/*` routes on the
   same origin. Missing reads are added as GET routes (phase 2). Admin MFA (authenticator app) also goes
   through API routes.
3. **URLs.** Pages live at `/seller/*`, `/seeker/*`, `/admin/*`. The short paths the backend already uses in
   emails, Stripe returns and sign-in redirects stay and are mapped to pages by `routes.json`:

   | Path | Serves |
   |---|---|
   | `/app`, `/dashboard` | `app.html`: reads /api/me and sends you to the right home by role and creator status |
   | `/application-status` | `app.html` (same router) |
   | `/apply`, `/onboarding`, `/seller/onboarding` | `seller_onboarding.html` |
   | `/billing`, `/seller/billing` | `seller/billing.html` |
   | `/inbox` | `app.html?to=inbox` → `/seller/messages` or `/seeker/messages`, keeping `?i=` |
   | `/saved`, `/seeker/saved` | `seeker/saved.html` |
   | `/admin` | `admin/queue.html` |
   | `/seller/<page>`, `/seeker/<page>`, `/admin/<page>` | `<folder>/<page>.html` |
   | `/seller/messages/<id>`, `/seeker/messages/<id>` | `<folder>/thread.html` |
   | `/terms`, `/privacy`, `/explore`, `/pricing`, `/login`, `/signup` | the matching `.html` |
   | `/c/<slug>` | `creator.html` |
   | anything else that is not a file | `not-found.html` with status 404 |

   `routes.json` (repo root) is the single list. `dev_server.py` and `nexus-backend/next.config.mjs` both read it.
4. **Creator status → home page** (used by `app.html` and every seller page guard):
   applied → `/seller/pending-review`; rejected → `/seller/reapply`; approved, hidden(payment), canceled →
   `/seller/activate` (canceled with reason approval_expired → `/seller/onboarding`); trialing, active, past_due, hidden(admin) → `/seller/dashboard`; no creator row and
   `profile.signup_intent` creator → `/seller/onboarding`. Clients → `/seeker/dashboard`. Admin → `/admin/queue`.
5. **Shared front-end code** lives in `js/kinlo-app.js` (phase 1 owns it; later phases only call it):
   `KinloApp.api(method, path, body)` (JSON, same-origin, throws `{code,status,message}` using
   `KinloAuth.message`), `KinloApp.me()` (cached), `KinloApp.guard({role, statuses})` (401 → `/login?redirect=`,
   wrong role/status → its right home, `mfa_required` → `/admin/mfa`), `KinloApp.homeFor(me)`,
   `KinloApp.signOut()`, `KinloApp.navUser(el)` (name + Sign out), `KinloApp.toast(msg)`,
   `KinloApp.consentGate(me)` (Terms re-accept modal + client birth-date form, see phase 3C).
   Shared app-page styles: `css/app.css`.
6. **Local testing.** `dev_server.py` serves mock API answers from `mocks/` files:
   `mocks/<METHOD>/<path with / replaced by __>.json` (e.g. `mocks/GET/api__inquiries.json`), with
   `{"status":200,"body":{...}}`. A `?mock=<name>` query or `X-Mock` header picks `…--<name>.json` so tests can
   ask for other states (signed out, past_due, admin). No more catch-all `{"ok":true}` for unknown POSTs:
   unknown `/api/*` → 404 JSON `{"error":"not_mocked"}`. Each agent adds the mock files its pages need.
7. **Brand is Kinlo** everywhere a visitor can see it. Domain `usekinlo.com`, support `support@usekinlo.com`.
   localStorage keys keep their old `nexus_` names (renaming loses people's shortlists).
8. **No fake success.** Every button that calls the backend waits for the answer and shows the real error.
   No `alert()`. No invented numbers, claims or counters.
9. Bot check: every public form that posts sends `turnstileToken` from `KinloAuth.token()`; the site key comes
   from one `<meta name="turnstile-sitekey">`. The test key stays until the real one is given.

## Phases and file ownership

Agents never edit files owned by another running agent. Nobody commits; the lead commits per phase.

| Phase | Agent | Owns |
|---|---|---|
| 1 | Foundation | `routes.json`, `dev_server.py`, `mocks/` mechanism, `app.html`, `js/kinlo-app.js`, `css/app.css`, `nexus-backend/next.config.mjs`, `nexus-backend/scripts/sync-frontend.mjs`, `nexus-backend/public/`, brand fixes (nav logos, footer bundle source + rebuild, onboarding email/domain), fixing the 3 stale tests |
| 2 | Backend reads | new files under `nexus-backend/src/app/api/**`, `src/lib/schemas.ts`, new migration `0006_*`, `tests/db/*` new files, README routes table |
| 3A | Admin pages | `admin/*`, `mocks/*/api__admin*` |
| 3B | Creator pages | `seller/*`, `mocks/*` for creator routes |
| 3C | Client pages + consent gate | `seeker/*`, `js/consent-gate.js` |
| 3D | Public pages | `index.html`, `explore.html`, `creator.html`, `pricing.html`, `js/explore.js`, `js/creator.js`, `js/join-form.js`, `js/showcase-carousel.js`, `js/pricing.js`, `js/creators-data.js` |
| 3E | Sign-in + onboarding | `login.html`, `signup.html`, `seller_onboarding.html`, `js/auth-guard.js` |
| 4 | Legal + SEO | `terms.html`, `privacy.html`, `unsubscribe.html`, `robots.txt`, `sitemap` route, city/category pages, meta/OG/JSON-LD |
| 5 | Review + gate | read-only review across everything, then fixes by the owner |
