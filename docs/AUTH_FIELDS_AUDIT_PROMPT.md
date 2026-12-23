# Prompt: Audit what Nexus collects at sign-up and login

> Paste everything below the line into a fresh AI session that has access to this repo
> (`~/Downloads/marketplace-architecture`). Give it full thinking time. It should read code, not guess.

---

You are a senior product engineer and trust & safety lead reviewing the sign-up and login flows of **Nexus**, a two-sided marketplace. Take your time, think deeply, and be blunt. Do not flatter the current design. Where you are unsure, say so and explain what would settle it.

## 1. Understand the product first (read these before judging anything)

Read these files in the repo and build a clear picture of the business before looking at the forms:

- `Marketplace_Master_Tri_Persona_Architecture.md`: the three personas (Seekers/clients, Founders/creators, Admin) and their journeys
- `MARKETPLACE_FULL_SYSTEM_ARCHITECTURE.md`: especially the auth & identity engine, RBAC, account deletion, and the database DDL
- `Marketplace_Deep_Reverse_Engineering_TheKnot_vs_Contra.md` and `Marketplace_Reverse_Engineering_Blueprint.md`: the reference platforms
- `PAGES_CHECKLIST.md`: which pages exist and what comes after sign-up (onboarding wizard, pending review, activation, dashboards)
- `nexus-backend/README.md`, `nexus-backend/src/lib/schemas.ts`, `nexus-backend/src/app/api/auth/*`, `nexus-backend/src/app/api/profile/route.ts`, `nexus-backend/src/app/api/apply/*`, and `nexus-backend/supabase/migrations/*`: what the backend actually accepts, requires, and stores

Key facts you should confirm from the files, not assume:
- Business model: directory with **no escrow, 0% commission**. Creators pay a flat monthly fee after a free trial (the first 100 approved get 90 days; later ones 30). Clients are free.
- Clients contact creators directly. Payment between them happens off-platform.
- Every creator is **reviewed by a human (the admin)** before being listed.
- Creators must be **18+**. Sign-in is **passwordless** (6-digit email code or Google).
- The audience includes commercial filmmakers, drone pilots, 3D artists, illustrators, **and hobby teachers**. Clients range from brands to private individuals.

## 2. Inventory exactly what is collected today

Open `signup.html`, `login.html`, and `js/auth-guard.js`. For **every** step of every flow, list each field and hidden value:

| Flow | Step | Field / data | Required? | Validated where (browser / server / DB) | Sent to which API | Stored in which table/column |
|---|---|---|---|---|---|---|

Flows to cover:
1. Client sign-up (email → code)
2. Creator sign-up (email → code → name + date of birth → "set up your profile")
3. Login (email → code)
4. "Continue with Google" for each of the above
5. Hidden data: Turnstile token, honeypot field, `intent`, anything else sent silently

Then trace each value end to end: does the frontend field name match the backend schema? Is there anything the frontend sends that the backend rejects, or anything the backend requires that the frontend never sends? Flag every mismatch with file and line.

## 3. Judge correctness

For each field and step, answer:
- **Is it needed at this moment?** Or could it be collected later, when the person has a reason to give it (first inquiry, onboarding, activation)?
- **Is the wording right?** Labels, placeholders, helper text, error messages, button text. Is it clear, honest, consistent with the rest of the site ("Log in" vs "Sign in", "creator" vs "seller", "90 days free from approval")?
- **Is the validation right?** Email format, code format, date of birth (impossible dates like 31 Feb, leap years, someone turning 18 today), name length and characters, international names.
- **Is the order right?** Does any step ask for something before trust is earned?
- **Is the failure handling right?** Wrong code, expired code, rate limited, bot check failed, network down, under 18, email already registered, Google account with a different email from an existing account.

## 4. Compare with how other platforms do it

Research and compare (use what you know; if you can browse, verify current flows):
- **Contra** (closest model: commission-free, profile-first creative freelancers)
- **The Knot / WeddingWire** (vendor directory with paid listings, lead inquiries)
- **Upwork, Fiverr** (freelance marketplaces: the "before" Nexus positions against)
- **Thumbtack, Bark** (lead-gen directories for local services)
- **Behance / Dribbble** (portfolio-first creative profiles)
- **Airbnb** (two-sided marketplace benchmark for trust, identity and verification)
- Any teaching/class marketplace relevant to hobby teachers (e.g. Superprof, Outschool, Takelessons)

For each, document:
- What they ask at **account creation** vs. **later** (profile setup, first booking, first payout)
- How they split clients vs. suppliers (role chooser up front, or decide later?)
- Auth methods (password, magic link, code, Google, Apple, phone)
- Identity, age and verification steps and **when** they happen
- Anti-abuse measures visible in the flow
- Legal consent: terms, privacy, marketing opt-in, auto-renewal disclosure

Present it as a comparison table, then a short paragraph per platform on the one or two ideas Nexus should copy or avoid.

## 5. Decide what Nexus should collect, and when

Produce a recommended **data collection map**, one row per piece of data:

| Data | Persona | Collect at (sign-up / first inquiry / onboarding step N / activation / never) | Required? | Why we need it (business, legal, or trust reason) | Who can see it | Retention / deletion |
|---|---|---|---|---|---|---|

Consider at least: email, name, display/studio name, date of birth or age confirmation, phone, city/location, timezone, role, discipline/category, portfolio links, social handles, business type (individual vs company), tax info, payment method, profile photo, how-did-you-hear, marketing consent, terms acceptance timestamp and version, IP/device for fraud, language.

Ground every row in a real reason: a feature that needs it, a legal requirement (age gate, FTC negative-option auto-renewal rules, CAN-SPAM, GDPR/CCPA), or a trust & safety need (admin review, spam, impersonation). If there is no strong reason, recommend **not** collecting it.

## 6. Security and abuse review

Check the flows against:
- Bot sign-ups and code-request flooding (Turnstile, honeypot, rate limits: are they wired end to end?)
- Account enumeration (do responses reveal whether an email exists?)
- Code guessing and expiry
- Fake creators and impersonation (what does the admin review rely on, and is it collected?)
- Under-18 users getting around the age gate
- Disposable email addresses
- Google sign-in edge cases: wrong Google account auto-selected, the same person with email-code and Google accounts, account linking
- Consent records: is acceptance of the terms actually stored with a timestamp and version?

## 7. Deliverables

Return, in this order:
1. **Verdict in 5 lines**: what's right, what's wrong, what's risky.
2. **Current-state inventory table** (section 2), with mismatches flagged.
3. **Issues list** ranked by severity (broken / legal risk / abuse risk / conversion / polish), each with file:line, why it matters, and the exact fix.
4. **Competitor comparison** (section 4).
5. **Recommended data collection map** (section 5).
6. **Proposed final field list per screen**, in the order the person sees them, with exact labels, placeholders, helper text and error messages.
7. **What changes in the backend** (schemas, tables, routes) to support the recommendation, and what can stay as is.
8. **Open questions for the founder**: decisions only the business owner can make (for example, whether to require a phone number for creators, or whether teachers need any extra checks).

Rules: cite files and line numbers for every claim about the current code. Do not invent features that aren't in the repo; label them as recommendations. Prefer collecting less. Every extra field must earn its place.
