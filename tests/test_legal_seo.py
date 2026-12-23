"""Phase 4A: legal pages, unsubscribe page, SEO heads, structured data and robots.txt.

Run against the dev server: KINLO_BASE_URL=http://localhost:3106 python3 -m pytest -q tests/test_legal_seo.py
The Next.js parts (/sitemap.xml, /hire/<category>/<city>) are covered by nexus-backend/tests/unit/seo.test.ts.
"""
import json
import os
import re
import struct
import urllib.request
from html.parser import HTMLParser

import pytest
from playwright.sync_api import sync_playwright

BASE_URL = os.environ.get("KINLO_BASE_URL", "http://localhost:3000")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BACKEND = os.path.join(ROOT, "nexus-backend")
SITE = "https://usekinlo.com"


# ── helpers ───────────────────────────────────────────────────────────────────

def read(rel):
    with open(os.path.join(ROOT, rel), encoding="utf-8") as f:
        return f.read()


def fetch(path):
    with urllib.request.urlopen(BASE_URL + path, timeout=10) as r:
        return r.status, r.headers.get("content-type", ""), r.read().decode("utf-8")


def backend_terms_version():
    """The last terms_version written by any migration (a later migration may bump it)."""
    found = []
    mig = os.path.join(BACKEND, "supabase", "migrations")
    for name in sorted(os.listdir(mig)):
        if name.endswith(".sql"):
            text = read(os.path.join("nexus-backend", "supabase", "migrations", name))
            found += re.findall(r"'terms_version',\s*'\"([^\"]+)\"'", text)
            found += re.findall(r"value\s*=\s*'\"([^\"]+)\"'[^;]*key\s*=\s*'terms_version'", text)
    assert found, "terms_version not found in migrations"
    return found[-1]


class Head(HTMLParser):
    """Collects <title>, <meta>, <link> and JSON-LD from <head>."""

    def __init__(self):
        super().__init__()
        self.in_head = self.in_title = self.in_ld = False
        self.title = ""
        self.meta = []
        self.links = []
        self.ld = []
        self._buf = ""

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag == "head":
            self.in_head = True
        if not self.in_head:
            return
        if tag == "title":
            self.in_title = True
        elif tag == "meta":
            self.meta.append(a)
        elif tag == "link":
            self.links.append(a)
        elif tag == "script" and a.get("type") == "application/ld+json":
            self.in_ld, self._buf = True, ""

    def handle_endtag(self, tag):
        if tag == "head":
            self.in_head = False
        elif tag == "title":
            self.in_title = False
        elif tag == "script" and self.in_ld:
            self.in_ld = False
            self.ld.append(self._buf)

    def handle_data(self, data):
        if self.in_title:
            self.title += data
        if self.in_ld:
            self._buf += data

    def get(self, key, value):
        return [m.get("content") for m in self.meta if m.get(key) == value]

    def canonical(self):
        return [l.get("href") for l in self.links if (l.get("rel") or "").lower() == "canonical"]


def head_of(path):
    status, _, html = fetch(path)
    assert status == 200, path
    h = Head()
    h.feed(html)
    return h


@pytest.fixture(scope="module")
def browser():
    with sync_playwright() as p:
        b = p.chromium.launch(headless=True)
        yield b
        b.close()


def new_page(browser, width=1440, mock=None):
    ctx = browser.new_context(viewport={"width": width, "height": 900})
    if mock:
        ctx.add_cookies([{"name": "kinlo_mock", "value": mock, "url": BASE_URL}])
    page = ctx.new_page()
    page.errors = []
    page.on("pageerror", lambda e: page.errors.append(str(e)))
    page.on("console", lambda m: page.errors.append(m.text) if m.type == "error" and not (
        m.text.startswith("Failed to load resource") and "/api/" in (m.location or {}).get("url", "")) else None)
    return page


# ── Terms ─────────────────────────────────────────────────────────────────────

TERMS_SECTIONS = ["who", "directory", "eligibility", "accounts", "clients", "listings", "membership", "content", "reviews",
                  "rules", "termination", "third-parties", "disclaimers", "liability", "indemnity", "law", "changes",
                  "general", "contact"]


def test_terms_version_equals_backend_setting():
    version = backend_terms_version()
    assert version == "2026-12-23"
    html = read("terms.html")
    assert re.search(r'data-terms-version>\s*' + re.escape(version) + r"\s*<", html)
    assert f'data-effective-date="{version}"' in html
    # privacy names the same Terms version
    assert re.search(r'data-terms-version>\s*' + re.escape(version) + r"\s*<", read("privacy.html"))


def test_terms_has_required_sections_and_disclosures():
    html = read("terms.html")
    for sid in TERMS_SECTIONS:
        assert f'<section id="{sid}">' in html, sid
    text = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", html))
    for must in ["support@usekinlo.com", "not a party", "18", "$19.99", "renews automatically every month",
                 "Stripe billing portal", "starts on the day your profile is approved", "90 days", "30 days",
                 "No refunds for partial months", "grace period of 7 days", "non-exclusive, worldwide, royalty-free licence",
                 "[STATE]", "ask you to accept it"]:
        assert must in text, must
    for href in ['href="/seller/account"', 'href="/seeker/dashboard"', 'href="/billing"', 'href="/privacy']:
        assert href in html, href
    # draft marking: HTML comment + visible note
    assert re.search(r"<!--\s*DRAFT — to be reviewed by a lawyer before launch", html)
    assert "Draft — to be reviewed by a lawyer before launch" in text


def test_terms_trial_wording_matches_the_code():
    """The free period is counted from approval (approve_application sets trial_ends_at = now() + trial days) and
    checkout reuses that end date (trialEndFor, 49 hours minimum)."""
    fn = read("nexus-backend/supabase/migrations/0002_functions.sql")
    assert "trial_ends_at = now() + make_interval(days => v_trial_days)" in fn
    assert "('founding_trial_days', '90')" in read("nexus-backend/supabase/migrations/0001_schema.sql")
    assert "('standard_trial_days', '30')" in read("nexus-backend/supabase/migrations/0001_schema.sql")
    assert "49 * 3600 * 1000" in read("nexus-backend/src/lib/billing.ts")
    terms = read("terms.html")
    assert "not on the day you add your card" in terms
    assert "less than about two days" in terms


def test_terms_page_renders(browser):
    for width in (1440, 390):
        page = new_page(browser, width)
        page.goto(f"{BASE_URL}/terms")
        assert page.locator("h1").inner_text().strip() == "Terms of Service"
        assert page.locator("[data-legal-draft]").is_visible()
        assert page.locator("[data-terms-version]").inner_text().strip() == backend_terms_version()
        assert not page.evaluate("document.documentElement.scrollWidth > window.innerWidth"), width
        assert page.errors == []
        page.context.close()


# ── Privacy ───────────────────────────────────────────────────────────────────

PRIVACY_SECTIONS = ["who", "collect", "public", "processors", "cookies", "emails", "retention", "rights", "ccpa",
                    "delete", "children", "security", "transfers", "changes", "contact"]


def test_privacy_has_required_sections_and_processors():
    html = read("privacy.html")
    for sid in PRIVACY_SECTIONS:
        assert f'<section id="{sid}">' in html, sid
    text = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", html))
    for must in ["Supabase", "Stripe", "Resend", "Cloudflare Turnstile", "Vercel", "Google Fonts",
                 "do not sell", "cross-context behavioral advertising", "Date of birth", "hashed IP address",
                 "Consent records", "Saved creators", "Reviews", "Reports", "localStorage", "not for anyone under 18",
                 "support@usekinlo.com"]:
        assert must in text, must
    for href in ['href="/seller/account"', 'href="/seeker/dashboard"', 'href="/terms"']:
        assert href in html, href
    assert re.search(r"<!--\s*DRAFT — to be reviewed by a lawyer before launch", html)
    assert "Draft — to be reviewed by a lawyer before launch" in text


def test_privacy_retention_matches_cleanup_job():
    fn = read("nexus-backend/supabase/migrations/0002_functions.sql")
    body = fn[fn.index("create function public.cleanup_old_rows"):]
    body = body[:body.index("$$;")]
    assert "rate_limits where window_start < now() - interval '2 days'" in body
    assert "stripe_events where processed_at < now() - interval '90 days'" in body
    assert "email_outbox where status = 'sent' and sent_at < now() - interval '30 days'" in body
    text = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", read("privacy.html")))
    assert "Deleted 30 days after sending" in text
    assert "Deleted after 2 days" in text
    assert "Deleted after 90 days" in text


def test_privacy_email_claims_match_the_code():
    """Only the 'marketing' stream gets an unsubscribe link, and only the weekly digest uses that stream."""
    email = read("nexus-backend/src/lib/email.ts")
    assert "stream === 'marketing' ? `${base}/api/unsubscribe?t=" in email
    sql = "".join(read(os.path.join("nexus-backend", "supabase", "migrations", n))
                  for n in sorted(os.listdir(os.path.join(BACKEND, "supabase", "migrations"))) if n.endswith(".sql"))
    calls = re.findall(r"'(marketing)',\s*'([a-z_]+):", sql)
    assert calls and {key for _, key in calls} == {"digest"}, calls
    text = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", read("privacy.html")))
    assert "weekly summary" in text and "do not have an unsubscribe link" in text


def test_no_analytics_or_ad_scripts_on_served_pages():
    """privacy.html says there are no analytics or advertising scripts; keep that true."""
    bad = re.compile(r"gtag\(|googletagmanager|google-analytics|plausible\.io|posthog|segment\.com|clarity\.ms|hotjar|fbq\(|_vercel/insights")
    files = ["index.html", "explore.html", "creator.html", "pricing.html", "login.html", "signup.html",
             "seller_onboarding.html", "app.html", "terms.html", "privacy.html", "unsubscribe.html", "not-found.html"]
    for folder in ("js", "seller", "seeker", "admin"):
        for name in os.listdir(os.path.join(ROOT, folder)):
            if name.endswith((".html", ".js")):
                files.append(f"{folder}/{name}")
    hits = [f for f in files if bad.search(read(f))]
    assert hits == []


def test_privacy_page_renders(browser):
    for width in (1440, 390):
        page = new_page(browser, width)
        page.goto(f"{BASE_URL}/privacy")
        assert page.locator("h1").inner_text().strip() == "Privacy Policy"
        assert page.locator("[data-legal-draft]").is_visible()
        assert not page.evaluate("document.documentElement.scrollWidth > window.innerWidth"), width
        assert page.errors == []
        page.context.close()


# ── Unsubscribe ───────────────────────────────────────────────────────────────

TOKEN = "YWJjQGV4YW1wbGUuY29t.c2lnbmF0dXJl"


def test_unsubscribe_confirms_then_posts_and_shows_success(browser):
    page = new_page(browser, 390)
    posts = []
    page.on("request", lambda r: posts.append((r.method, r.url)) if "/api/unsubscribe" in r.url else None)
    page.goto(f"{BASE_URL}/unsubscribe?t={TOKEN}")
    assert page.locator("#usAsk").is_visible()
    assert not page.locator("#usDone").is_visible()
    assert posts == []  # nothing happens until the click (mail scanners pre-open links)
    page.locator("#usConfirm").click()
    page.locator("#usDone").wait_for(state="visible")
    assert posts == [("POST", f"{BASE_URL}/api/unsubscribe?t={TOKEN}")]
    assert "unsubscribed" in page.locator("#usDone h1").inner_text().lower()
    assert not page.evaluate("document.documentElement.scrollWidth > window.innerWidth")
    assert page.errors == []
    page.context.close()


def test_unsubscribe_waits_for_the_server(browser):
    page = new_page(browser, mock="slow")
    page.goto(f"{BASE_URL}/unsubscribe?t={TOKEN}")
    page.locator("#usConfirm").click()
    page.wait_for_timeout(300)
    assert page.locator("#usConfirm").is_disabled()
    assert not page.locator("#usDone").is_visible()
    page.locator("#usDone").wait_for(state="visible", timeout=5000)
    page.context.close()


def test_unsubscribe_invalid_link_from_server(browser):
    page = new_page(browser, mock="invalid_link")
    page.goto(f"{BASE_URL}/unsubscribe?t={TOKEN}")
    page.locator("#usConfirm").click()
    page.locator("#usBad").wait_for(state="visible")
    assert not page.locator("#usDone").is_visible()
    page.context.close()


@pytest.mark.parametrize("variant,words", [("server_error", "something went wrong"), ("rate_limited", "too many attempts")])
def test_unsubscribe_errors_keep_the_button(browser, variant, words):
    page = new_page(browser, mock=variant)
    page.goto(f"{BASE_URL}/unsubscribe?t={TOKEN}")
    page.locator("#usConfirm").click()
    status = page.locator("#usStatus")
    status.wait_for(state="visible")
    assert words in status.inner_text().lower()
    assert page.locator("#usConfirm").is_enabled()
    assert not page.locator("#usDone").is_visible()
    page.context.close()


@pytest.mark.parametrize("query", ["", "?t=", "?t=nodot"])
def test_unsubscribe_missing_or_broken_link(browser, query):
    page = new_page(browser)
    posts = []
    page.on("request", lambda r: posts.append(r.url) if "/api/unsubscribe" in r.url else None)
    page.goto(f"{BASE_URL}/unsubscribe{query}")
    assert page.locator("#usBad").is_visible()
    assert not page.locator("#usAsk").is_visible()
    assert posts == []
    page.context.close()


def test_unsubscribe_is_noindex():
    h = head_of("/unsubscribe")
    assert any("noindex" in (c or "") for c in h.get("name", "robots"))


# ── SEO heads ─────────────────────────────────────────────────────────────────

PUBLIC = {"/": f"{SITE}/", "/explore": f"{SITE}/explore", "/pricing": f"{SITE}/pricing",
          "/terms": f"{SITE}/terms", "/privacy": f"{SITE}/privacy"}


def test_public_heads_have_title_description_canonical_and_social_cards():
    titles = set()
    for path, canonical in PUBLIC.items():
        h = head_of(path)
        title = h.title.strip()
        assert title and "Kinlo" in title, path
        assert len(title) <= 70, (path, title)
        titles.add(title)
        desc = h.get("name", "description")
        assert len(desc) == 1 and 50 <= len(desc[0]) <= 170, (path, desc)
        assert h.canonical() == [canonical], path
        assert h.get("property", "og:url") == [canonical], path
        assert h.get("property", "og:title") and h.get("property", "og:description"), path
        assert h.get("property", "og:image") == [f"{SITE}/assets/og/kinlo-og.jpg"], path
        assert h.get("name", "twitter:card") == ["summary_large_image"], path
        assert not any("noindex" in (c or "") for c in h.get("name", "robots")), path
    assert len(titles) == len(PUBLIC)


def test_creator_head_leaves_canonical_to_the_page_script():
    h = head_of("/c/maya-films")
    assert h.canonical() == []  # js/creator.js sets /c/<slug> once the profile loads
    assert h.get("property", "og:image") == [f"{SITE}/assets/og/kinlo-og.jpg"]
    assert h.get("name", "twitter:image") == [f"{SITE}/assets/og/kinlo-og.jpg"]
    assert "link[rel=\"canonical\"]" in read("js/creator.js")


@pytest.mark.parametrize("path", ["/login", "/signup", "/onboarding", "/app", "/not-a-real-page-xyz"])
def test_private_pages_are_noindex(path):
    try:
        status, _, html = fetch(path)
    except urllib.error.HTTPError as e:  # not-found page answers 404
        status, html = e.code, e.read().decode("utf-8")
    h = Head()
    h.feed(html)
    assert any("noindex" in (c or "") for c in h.get("name", "robots")), path


def test_og_image_is_1200x630_jpeg():
    with open(os.path.join(ROOT, "assets", "og", "kinlo-og.jpg"), "rb") as f:
        data = f.read()
    assert data[:2] == b"\xff\xd8"
    i = 2
    size = None
    while i < len(data):
        marker, length = data[i + 1], struct.unpack(">H", data[i + 2:i + 4])[0]
        if marker in (0xC0, 0xC1, 0xC2):
            h, w = struct.unpack(">HH", data[i + 5:i + 9])
            size = (w, h)
            break
        i += 2 + length
    assert size == (1200, 630)
    status, ctype, _ = (lambda r: (r.status, r.headers.get("content-type"), None))(
        urllib.request.urlopen(BASE_URL + "/assets/og/kinlo-og.jpg", timeout=10))
    assert status == 200 and "image/jpeg" in ctype


# ── JSON-LD ───────────────────────────────────────────────────────────────────

def test_home_has_organization_and_website_search_action():
    blocks = [json.loads(b) for b in head_of("/").ld]
    graph = [n for b in blocks for n in (b.get("@graph") or [b])]
    types = {n["@type"]: n for n in graph}
    assert types["Organization"]["url"] == f"{SITE}/"
    assert types["Organization"]["email"] == "support@usekinlo.com"
    action = types["WebSite"]["potentialAction"]
    assert action["@type"] == "SearchAction"
    assert action["target"]["urlTemplate"] == f"{SITE}/explore?q={{search_term_string}}"
    assert action["query-input"] == "required name=search_term_string"


def test_pricing_faq_json_ld_matches_the_visible_faq(browser):
    blocks = [json.loads(b) for b in head_of("/pricing").ld]
    faq = next(b for b in blocks if b.get("@type") == "FAQPage")
    page = new_page(browser)
    page.goto(f"{BASE_URL}/pricing")
    norm = lambda s: re.sub(r"\s+", " ", s).strip()
    visible_q = [norm(t) for t in page.locator(".pr-faq-q-text").all_inner_texts()]
    visible_a = [norm(t) for t in page.locator(".pr-faq-answer").all_text_contents()]
    page.context.close()
    assert [q["name"] for q in faq["mainEntity"]] == visible_q
    assert [q["acceptedAnswer"]["text"] for q in faq["mainEntity"]] == visible_a


def test_every_json_ld_block_parses():
    for path in ["/", "/explore", "/pricing", "/terms", "/privacy", "/login", "/signup"]:
        for block in head_of(path).ld:
            data = json.loads(block)
            assert data.get("@context") == "https://schema.org", path


# ── robots.txt, routes, sync ──────────────────────────────────────────────────

def test_robots_txt():
    status, ctype, body = fetch("/robots.txt")
    assert status == 200 and ctype.startswith("text/plain")
    lines = [l.strip() for l in body.splitlines() if l.strip() and not l.startswith("#")]
    assert "User-agent: *" in lines
    for p in ["/api/", "/app", "/dashboard", "/billing", "/inbox", "/saved", "/seller", "/seeker", "/admin"]:
        assert f"Disallow: {p}" in lines, p
    assert "Allow: /api/img/" in lines  # creator photos stay visible to search and link previews
    assert lines.index("Allow: /api/img/") < lines.index("Disallow: /api/")
    assert "Sitemap: https://usekinlo.com/sitemap.xml" in lines
    for public in ["/", "/explore", "/pricing", "/c/", "/hire/", "/terms", "/privacy"]:
        assert f"Disallow: {public}" not in lines


def test_routes_and_sync_allow_list():
    routes = json.loads(read("routes.json"))["rewrites"]
    sources = [r["source"] for r in routes]
    for p in ["/terms", "/privacy", "/unsubscribe"]:
        assert p in sources
    assert not any(s.startswith("/hire") or s.startswith("/sitemap") for s in sources)  # served by Next pages
    sync = read("nexus-backend/scripts/sync-frontend.mjs")
    for page_name in ["'terms.html'", "'privacy.html'", "'unsubscribe.html'", "'robots.txt'"]:
        assert page_name in sync
    assert os.path.exists(os.path.join(BACKEND, "src", "app", "sitemap.xml", "route.ts"))
    assert os.path.exists(os.path.join(BACKEND, "src", "app", "hire", "[category]", "[city]", "page.tsx"))
