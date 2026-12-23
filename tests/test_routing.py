"""routes.json, dev_server.py mocks, app.html routing and js/kinlo-app.js guard."""
import datetime
import json
import os
import sys
import urllib.error
import urllib.request

import pytest
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE_URL = os.environ.get("KINLO_BASE_URL", "http://localhost:3000")
sys.path.insert(0, ROOT)
import dev_server  # noqa: E402


def fetch(path, method="GET", headers=None, body=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE_URL + path, data=data, method=method, headers=headers or {})
    if data is not None:
        req.add_header("Content-Type", "application/json")
    try:
        with urllib.request.urlopen(req, timeout=10) as r:
            return r.status, r.read(), dict(r.headers)
    except urllib.error.HTTPError as e:
        return e.code, e.read(), dict(e.headers)


def read(rel):
    with open(os.path.join(ROOT, rel), "rb") as f:
        return f.read()


def exists(rel):
    return os.path.isfile(os.path.join(ROOT, rel))


# ------------------------------------------------------------------ routes.json itself

def test_routes_json_is_valid_and_points_at_real_pages():
    with open(os.path.join(ROOT, "routes.json")) as f:
        data = json.load(f)
    assert data["notFound"] == "/not-found.html" and exists("not-found.html")
    sources = [r["source"] for r in data["rewrites"]]
    assert len(sources) == len(set(sources)), "duplicate sources"
    for must in ["/", "/app", "/dashboard", "/application-status", "/inbox", "/apply", "/onboarding",
                 "/seller/onboarding", "/billing", "/saved", "/admin", "/terms", "/privacy", "/explore",
                 "/pricing", "/login", "/signup", "/c/:slug", "/seller/messages/:id", "/seeker/messages/:id",
                 "/seller/:page", "/seeker/:page", "/admin/:page"]:
        assert must in sources, must
    # Pages later phases add are allowed to be missing for now.
    pending = {"/seller/billing.html", "/seller/thread.html", "/seeker/thread.html"}
    for r in data["rewrites"]:
        dest = r["destination"].split("?")[0]
        if ":" in dest or dest in pending:
            continue
        assert exists(dest.lstrip("/")), f'{r["source"]} -> {dest} does not exist'
    # specific rules must come before the generic folder rules
    assert sources.index("/seller/onboarding") < sources.index("/seller/:page")
    assert sources.index("/seller/messages/:id") < sources.index("/seller/:page")


# ------------------------------------------------------------------ pages via the dev server

EXACT = {
    "/": "index.html",
    "/explore": "explore.html",
    "/explore/": "explore.html",
    "/pricing": "pricing.html",
    "/login": "login.html",
    "/signup": "signup.html",
    "/terms": "terms.html",
    "/privacy": "privacy.html",
    "/c": "explore.html",
    "/c/marcus-vance": "creator.html",
    "/c/anything-at-all": "creator.html",
    "/apply": "seller_onboarding.html",
    "/onboarding": "seller_onboarding.html",
    "/seller/onboarding": "seller_onboarding.html",
    "/saved": "seeker/saved.html",
    "/admin": "admin/queue.html",
    "/app": "app.html",
    "/dashboard": "app.html",
    "/application-status": "app.html",
    "/inbox": "app.html",
}


@pytest.mark.parametrize("path,rel", sorted(EXACT.items()))
def test_clean_urls_serve_the_right_page(path, rel):
    status, body, _ = fetch(path)
    assert status == 200, path
    assert body == read(rel), f"{path} should serve {rel}"


def test_folder_pages_map_to_their_html_files():
    for folder in ("seller", "seeker", "admin"):
        for name in sorted(os.listdir(os.path.join(ROOT, folder))):
            if not name.endswith(".html"):
                continue
            path = f"/{folder}/{name[:-5]}"
            status, body, _ = fetch(path)
            assert status == 200, path
            assert body == read(f"{folder}/{name}"), path
            status, body, _ = fetch(f"/{folder}/{name}")  # the .html file itself still works
            assert status == 200 and body == read(f"{folder}/{name}")


def test_pages_added_later_follow_their_rule():
    for path, rel in [("/billing", "seller/billing.html"), ("/seller/billing", "seller/billing.html"),
                      ("/seller/messages/abc-123", "seller/thread.html"),
                      ("/seeker/messages/abc-123", "seeker/thread.html")]:
        status, body, _ = fetch(path)
        if exists(rel):
            assert status == 200 and body == read(rel), path
        else:
            assert status == 404, f"{path}: {rel} does not exist yet, so 404"


@pytest.mark.parametrize("path", ["/nope", "/seller/nope", "/seller/", "/assets/", "/c/a/b",
                                  "/seller/nope.html", "/admin/../../etc/passwd", "/index-v9.html"])
def test_unknown_paths_get_the_404_page(path):
    status, body, headers = fetch(path)
    assert status == 404, path
    assert body == read("not-found.html")
    assert headers.get("Content-Type", "").startswith("text/html")


def test_real_files_are_served_as_is():
    for rel in ["js/kinlo-app.js", "css/app.css", "app.html", "not-found.html", "routes.json"]:
        status, body, _ = fetch("/" + rel)
        assert status == 200 and body == read(rel), rel


# ------------------------------------------------------------------ mocks

def test_me_mock_default_is_signed_out():
    status, body, headers = fetch("/api/me")
    assert status == 401
    assert json.loads(body) == {"error": "unauthenticated"}
    assert "application/json" in headers.get("Content-Type", "")


ME_KEYS = {"email_verified", "terms", "adult_confirmed", "adult_statement_version", "profile", "role", "creator",
           "billing", "price"}
CREATOR_KEYS = {"id", "slug", "status", "hidden_reason", "canceled_reason", "display_name", "founding_number",
                "approved_at", "reject_reason", "needs_review", "referral_code", "created_at", "submitted_at"}
BILLING_KEYS = {"trial_days", "trial_ends_at", "approval_expires_at", "stripe_status", "cancel_at_period_end",
                "past_due_since", "current_period_end"}


ME_VARIANTS = ["client", "admin", "terms-outdated", "creator-onboarding", "creator-applied", "creator-rejected",
               "creator-approved", "creator-approval_expired", "creator-trialing", "creator-active", "creator-past_due",
               "creator-hidden_payment", "creator-hidden_admin", "creator-canceled"]


@pytest.mark.parametrize("variant,role,status", [
    ("client", "client", None), ("admin", "admin", None),
    # Real accounts stay role 'client' until /api/apply succeeds: no creator row, signup_intent 'creator'.
    ("creator-onboarding", "client", None),
    ("creator-applied", "creator", "applied"), ("creator-rejected", "creator", "rejected"),
    ("creator-approved", "creator", "approved"), ("creator-trialing", "creator", "trialing"),
    ("creator-past_due", "creator", "past_due"), ("creator-approval_expired", "creator", "canceled"),
])
def test_me_mock_variants_match_the_real_shape(variant, role, status):
    code, body, _ = fetch(f"/api/me?mock={variant}")
    assert code == 200
    me = json.loads(body)
    assert set(me) == ME_KEYS
    assert set(me["terms"]) == {"current_version", "accepted"}
    assert set(me["profile"]) == {"display_name", "age_gate", "dob_required", "signup_intent"}
    assert me["role"] == role
    assert set(me["price"]) == {"monthly_cents"} and isinstance(me["price"]["monthly_cents"], int)
    if status:
        assert set(me["creator"]) == CREATOR_KEYS and me["creator"]["status"] == status
        assert set(me["billing"]) == BILLING_KEYS
    else:
        assert me["creator"] is None and me["billing"] is None


@pytest.mark.parametrize("variant", ME_VARIANTS)
def test_every_me_mock_has_the_new_fields(variant):
    code, body, _ = fetch(f"/api/me?mock={variant}")
    me = json.loads(body)
    assert code == 200 and me["adult_statement_version"] == "v1"
    assert me["profile"]["signup_intent"] in ("creator", "client", None)
    if variant.startswith("creator-"):
        assert me["profile"]["signup_intent"] == "creator"
    if me["creator"]:
        assert me["creator"]["submitted_at"]
    if variant == "creator-onboarding":
        assert me["role"] == "client" and me["creator"] is None and me["profile"]["age_gate"] == "passed"
    if variant == "creator-approval_expired":
        assert me["creator"]["canceled_reason"] == "approval_expired"


def test_founding_mocks_carry_total_from_the_limit():
    assert json.loads(fetch("/api/founding")[1]) == {"open": 58, "total": 100}
    assert json.loads(fetch("/api/founding?mock=limit_50")[1]) == {"open": 20, "total": 50}


def test_mock_variant_by_header_and_cookie_and_query_wins():
    _, body, _ = fetch("/api/me", headers={"X-Mock": "admin"})
    assert json.loads(body)["role"] == "admin"
    _, body, _ = fetch("/api/me", headers={"Cookie": "other=1; kinlo_mock=creator-trialing"})
    assert json.loads(body)["creator"]["status"] == "trialing"
    _, body, _ = fetch("/api/me?mock=client", headers={"X-Mock": "admin", "Cookie": "kinlo_mock=admin"})
    assert json.loads(body)["role"] == "client"


def test_missing_variant_falls_back_and_bad_names_are_ignored():
    code, body, _ = fetch("/api/founding?mock=admin")
    assert code == 200 and json.loads(body)["total"] == 100
    code, _, _ = fetch("/api/me?mock=../GET/api__me--admin")
    assert code == 401


@pytest.mark.parametrize("method", ["GET", "POST", "PUT", "PATCH", "DELETE"])
def test_unknown_api_is_not_mocked(method):
    code, body, _ = fetch("/api/definitely-not-a-route", method=method, body={} if method != "GET" else None)
    assert code == 404
    assert json.loads(body)["error"] == "not_mocked"


def test_dynamic_auth_and_profile_answers():
    assert fetch("/api/auth/otp", "POST", body={"email": "a@b.co"})[0] == 200
    assert fetch("/api/auth/otp", "POST", body={"email": "nope"})[0] == 400
    assert fetch("/api/auth/otp?mock=rate_limited", "POST", body={"email": "a@b.co"})[0] == 429
    code, body, _ = fetch("/api/auth/verify", "POST", body={"email": "a@b.co", "code": "111111"})
    assert code == 400 and json.loads(body)["error"] == "invalid_code"
    code, body, _ = fetch("/api/auth/verify", "POST", body={"email": "a@b.co", "code": "123456", "intent": "creator"})
    assert code == 200 and json.loads(body)["next"] == "/signup?intent=creator"
    # Like the real complete_profile: under 13 blocked, 13-17 saved (the 18+ rule is checked where it applies).
    for age, want in [(12, 403), (13, 200), (15, 200), (18, 200), (40, 200)]:
        code, body, _ = fetch("/api/profile", "POST", body={"display_name": "A", "date_of_birth": birth_date(age)})
        assert code == want, age
        assert json.loads(body) == ({"error": "age_restricted"} if want == 403 else {"ok": True}), age
    future = (datetime.date.today() + datetime.timedelta(days=2)).isoformat()
    assert fetch("/api/profile", "POST", body={"display_name": "A", "date_of_birth": future})[0] == 400
    assert fetch("/api/profile", "POST", body={"display_name": "A", "date_of_birth": "nope"})[0] == 400


def birth_date(age):
    """A birth date that makes someone `age` today (a few days past the birthday, so no edge)."""
    t = datetime.date.today() - datetime.timedelta(days=3)
    try:
        return t.replace(year=t.year - age).isoformat()
    except ValueError:  # 29 Feb
        return t.replace(year=t.year - age, day=28).isoformat()


def test_mock_file_matching(tmp_path, monkeypatch):
    (tmp_path / "GET").mkdir()
    for name in ["api__inquiries__[id].json", "api__inquiries__special.json", "api__inquiries__[id]--empty.json"]:
        (tmp_path / "GET" / name).write_text("{}")
    monkeypatch.setattr(dev_server, "MOCKS_DIR", str(tmp_path))
    pick = lambda path, v=None: os.path.basename(dev_server.find_mock("GET", path, v) or "")
    assert pick("/api/inquiries/abc") == "api__inquiries__[id].json"
    assert pick("/api/inquiries/special") == "api__inquiries__special.json"
    assert pick("/api/inquiries/abc", "empty") == "api__inquiries__[id]--empty.json"
    assert pick("/api/inquiries/abc", "other") == ""
    assert pick("/api/inquiries/abc/messages") == ""


def test_route_helpers():
    assert dev_server.match_source("/c/:slug", "/c/maya") == {"slug": "maya"}
    assert dev_server.match_source("/c/:slug", "/c/maya/x") is None
    assert dev_server.fill_destination("/seller/:page.html", {"page": "dashboard"}) == "/seller/dashboard.html"
    assert dev_server.merge_query("/app.html?to=inbox", "i=5") == "/app.html?to=inbox&i=5"
    assert dev_server.merge_query("/explore.html", "") == "/explore.html"


# ------------------------------------------------------------------ browser: query strings, app.html, guard

@pytest.fixture(scope="module")
def browser():
    with sync_playwright() as p:
        b = p.chromium.launch()
        yield b
        b.close()


def new_page(browser, variant=None):
    ctx = browser.new_context()
    if variant:
        ctx.add_cookies([{"name": "kinlo_mock", "value": variant, "url": BASE_URL}])
    return ctx, ctx.new_page()


def test_query_string_is_kept(browser):
    ctx, page = new_page(browser)
    page.goto(f"{BASE_URL}/explore?q=drone&city=Austin")
    assert page.evaluate("location.pathname + location.search") == "/explore?q=drone&city=Austin"
    ctx.close()


HOMES = [
    (None, "/login?redirect=%2Fapp"),
    ("client", "/seeker/dashboard"),
    ("admin", "/admin/queue"),
    ("creator-onboarding", "/seller/onboarding"),
    ("creator-applied", "/seller/pending-review"),
    ("creator-rejected", "/seller/reapply"),
    ("creator-approved", "/seller/activate"),
    ("creator-trialing", "/seller/dashboard"),
    ("creator-active", "/seller/dashboard"),
    ("creator-past_due", "/seller/dashboard"),
    ("creator-hidden_payment", "/seller/activate"),
    ("creator-hidden_admin", "/seller/dashboard"),
    ("creator-canceled", "/seller/activate"),
    ("creator-approval_expired", "/seller/onboarding"),
]


@pytest.mark.parametrize("variant,dest", HOMES)
def test_app_router_sends_each_person_home(browser, variant, dest):
    ctx, page = new_page(browser, variant)
    page.goto(f"{BASE_URL}/app")
    page.wait_for_url(f"{BASE_URL}{dest}")
    ctx.close()


@pytest.mark.parametrize("entry", ["/dashboard", "/application-status"])
def test_dashboard_aliases_route_the_same_way(browser, entry):
    ctx, page = new_page(browser, "creator-applied")
    page.goto(BASE_URL + entry)
    page.wait_for_url(f"{BASE_URL}/seller/pending-review")
    ctx.close()


@pytest.mark.parametrize("variant,dest", [
    ("client", "/seeker/messages?i=t-7"),
    ("creator-trialing", "/seller/messages?i=t-7"),
    # a creator who is not live yet may still have contacted another creator: same creator inbox
    ("creator-applied", "/seller/messages?i=t-7"),
    (None, "/login?redirect=%2Finbox%3Fi%3Dt-7"),
])
def test_inbox_goes_to_the_right_messages_page_and_keeps_i(browser, variant, dest):
    ctx, page = new_page(browser, variant)
    page.goto(f"{BASE_URL}/inbox?i=t-7")
    page.wait_for_url(BASE_URL + dest)
    ctx.close()
    ctx, page = new_page(browser, variant)
    if variant:
        page.goto(f"{BASE_URL}/app?to=inbox&i=t-7")
        page.wait_for_url(BASE_URL + dest)
    ctx.close()


def test_app_router_shows_only_loading_while_waiting(browser):
    ctx, page = new_page(browser, "client")
    page.route("**/api/me*", lambda route: None)  # never answers
    page.goto(f"{BASE_URL}/app")
    page.wait_for_timeout(500)
    assert page.locator("body").inner_text().strip() == "Loading…"
    assert page.locator(".app-loading").is_visible()
    ctx.close()


def test_app_router_shows_error_with_retry(browser):
    ctx, page = new_page(browser)
    page.route("**/api/me*", lambda route: route.fulfill(status=500, content_type="application/json",
                                                           body='{"error":"server_error"}'))
    dialogs = []
    page.on("dialog", lambda d: (dialogs.append(d.message), d.dismiss()))
    page.goto(f"{BASE_URL}/app")
    page.locator(".app-fatal").wait_for()
    assert "Try again" in page.locator(".app-fatal button").inner_text()
    assert page.url == f"{BASE_URL}/app"
    assert dialogs == []
    ctx.close()


FIXTURE = "/tests/fixtures/guard.html"


def test_guard_lets_the_right_person_in(browser):
    ctx, page = new_page(browser, "creator-past_due")
    page.goto(BASE_URL + FIXTURE)
    page.wait_for_function("window.__guardResult === 'allowed'")
    assert page.evaluate("document.documentElement.dataset.guard") == "ok"
    assert page.locator("#secret").is_visible()
    page.locator("#navUser .app-user-name").wait_for()
    assert page.locator("#navUser .app-user-name").inner_text() == "Maya Lin"
    page.locator("#navUser .app-user-btn").click()
    assert page.locator("[data-signout]").is_visible()
    ctx.close()


@pytest.mark.parametrize("variant,dest", [
    (None, "/login?redirect=%2Ftests%2Ffixtures%2Fguard.html"),
    ("client", "/seeker/dashboard"),
    ("creator-applied", "/seller/pending-review"),
    ("admin", "/admin/queue"),
])
def test_guard_sends_others_home(browser, variant, dest):
    ctx, page = new_page(browser, variant)
    page.goto(BASE_URL + FIXTURE)
    page.wait_for_url(BASE_URL + dest)
    ctx.close()


def test_guarded_page_stays_hidden_until_allowed(browser):
    ctx, page = new_page(browser, "creator-trialing")
    page.route("**/api/me*", lambda route: None)
    page.goto(BASE_URL + FIXTURE)
    page.wait_for_timeout(400)
    assert not page.locator("#secret").is_visible()
    ctx.close()


def test_api_helper_throws_code_status_message(browser):
    ctx, page = new_page(browser, "creator-trialing")
    page.goto(BASE_URL + FIXTURE)
    page.wait_for_function("window.__guardResult === 'allowed'")
    err = page.evaluate("""() => KinloApp.api('POST', '/api/not-here', {a: 1}).then(
        () => null, e => ({code: e.code, status: e.status, message: e.message, isError: e instanceof Error}))""")
    assert err == {"code": "not_mocked", "status": 404, "isError": True,
                   "message": "This part is not available in the local preview yet."}
    err = page.evaluate("""() => KinloApp.api('POST', '/api/auth/verify', {email: 'a@b.co', code: '1'}).then(
        () => null, e => ({code: e.code, message: e.message}))""")
    assert err["code"] == "invalid_code" and "code isn't right" in err["message"]  # KinloAuth's sentence
    ok = page.evaluate("() => KinloApp.api('GET', '/api/founding')")
    assert ok["total"] == 100
    page.evaluate("() => KinloApp.toast('Saved', {type: 'success'})")
    assert page.locator(".app-toast.is-success").inner_text() == "Saved"
    ctx.close()


def test_sign_out_posts_and_goes_to_login(browser):
    ctx, page = new_page(browser, "creator-trialing")
    page.goto(BASE_URL + FIXTURE)
    page.locator("#navUser .app-user-btn").click()
    with page.expect_request(lambda r: r.url.endswith("/api/auth/signout") and r.method == "POST"):
        page.locator("[data-signout]").click()
    page.wait_for_url(f"{BASE_URL}/login")
    ctx.close()


def test_nav_brand_is_kinlo_on_live_pages(browser):
    # signed-out pages first; /signup sends signed-in people on, and onboarding needs a signed-in creator
    for variant, pages in [(None, [("/", ".nx-snav-brand"), ("/explore", "nav"), ("/pricing", "nav"),
                                   ("/c/marcus-vance", "nav"), ("/login", ".nx-auth-brand"), ("/signup", ".nx-auth-brand")]),
                           ("creator-onboarding", [("/seller/onboarding", ".ob-brand")])]:
        ctx, page = new_page(browser, variant)
        for path, sel in pages:
            page.goto(BASE_URL + path)
            page.wait_for_load_state("networkidle")
            html = page.content()
            assert "nexus." not in html.lower().replace("nexus.css", "").replace("nexus.js", ""), path
            assert "kinlo." in page.locator(sel).first.inner_text().lower(), path
        ctx.close()


def test_footer_is_kinlo_with_absolute_and_legal_links(browser):
    ctx, page = new_page(browser)
    page.goto(f"{BASE_URL}/pricing")
    footer = page.locator("#nexus-footer-root [role=contentinfo]")
    footer.wait_for()
    assert "kinlo." in footer.inner_text()
    hrefs = footer.locator("a").evaluate_all("els => els.map(a => a.getAttribute('href'))")
    for want in ["/#how", "/explore", "/pricing", "/#join", "/signup?intent=creator", "/terms", "/privacy"]:
        assert want in hrefs, want
    assert all(h.startswith("/") for h in hrefs), hrefs
    ctx.close()


# ------------------------------------------------------------------ homeFor: signup intent and expired approvals

HOME_JS = """([me, local]) => {
  if (local) localStorage.setItem('kinlo_intent', local); else localStorage.removeItem('kinlo_intent');
  return KinloApp.homeFor(me);
}"""


def _client(intent):
    return {"role": "client", "creator": None, "profile": {"display_name": "Sam", "age_gate": "passed",
                                                           "dob_required": False, "signup_intent": intent}}


@pytest.mark.parametrize("me,local,dest", [
    (_client("creator"), None, "/seller/onboarding"),          # the server says creator: onboarding
    (_client("client"), None, "/seeker/dashboard"),
    (_client("client"), "creator", "/seeker/dashboard"),        # the server's answer beats this device's
    (_client(None), "creator", "/seller/onboarding"),           # no server answer: this device's kinlo_intent
    (_client(None), None, "/seeker/dashboard"),
    ({"role": "creator", "creator": {"status": "canceled", "canceled_reason": "approval_expired"}, "profile": {}},
     None, "/seller/onboarding"),
    ({"role": "creator", "creator": {"status": "canceled", "canceled_reason": "subscription_ended"}, "profile": {}},
     None, "/seller/activate"),
])
def test_home_for_signup_intent_and_expired_approval(browser, me, local, dest):
    ctx, page = new_page(browser, "creator-trialing")
    page.goto(BASE_URL + FIXTURE)
    page.wait_for_function("window.__guardResult === 'allowed'")
    assert page.evaluate(HOME_JS, [me, local]) == dest
    expired = bool(me["creator"]) and me["creator"].get("canceled_reason") == "approval_expired"
    assert page.evaluate("(m) => KinloApp.approvalExpired(m)", me) == expired
    ctx.close()


@pytest.mark.parametrize("variant,kept", [("creator-trialing", "creator"), ("client", None)])
def test_sign_out_keeps_a_creators_intent_and_forgets_a_clients(browser, variant, kept):
    ctx, page = new_page(browser, variant)
    page.goto(f"{BASE_URL}/login")
    page.evaluate("localStorage.setItem('kinlo_intent', 'creator')")
    page.goto(BASE_URL + FIXTURE)
    page.wait_for_function("window.__guardResult !== 'waiting'")
    if variant == "client":
        page.wait_for_url(f"{BASE_URL}/seeker/dashboard")
    page.evaluate("KinloApp.me().then(() => KinloApp.signOut())")
    page.wait_for_url(f"{BASE_URL}/login")
    assert page.evaluate("localStorage.getItem('kinlo_intent')") == kept
    ctx.close()


def test_approval_expired_creator_reaches_onboarding_without_a_loop(browser):
    ctx, page = new_page(browser, "creator-approval_expired")
    seen = []
    page.on("framenavigated", lambda f: seen.append(f.url) if f == page.main_frame else None)
    page.goto(f"{BASE_URL}/app")
    page.wait_for_url(f"{BASE_URL}/seller/onboarding")
    page.locator("#obReapplyNote").wait_for(state="visible")
    assert "approval expired" in page.locator("#obRejectReason").inner_text()
    # prefilled from GET /api/creator, like a rejected creator
    page.wait_for_function("document.getElementById('obName').value === 'Maya Lin'")
    page.wait_for_timeout(500)
    assert page.url == f"{BASE_URL}/seller/onboarding"
    assert len(seen) <= 3, seen
    # /seller/activate still shows "Apply again", and that link opens onboarding (no bounce back)
    page.goto(f"{BASE_URL}/seller/activate")
    page.locator("#expired").wait_for(state="visible")
    page.locator("#expired a", has_text="Apply again").click()
    page.wait_for_url(f"{BASE_URL}/seller/onboarding")
    page.locator("#obReapplyNote").wait_for(state="visible")
    page.wait_for_timeout(500)
    assert page.url == f"{BASE_URL}/seller/onboarding"
    # other creator pages send this person to onboarding, once
    page.goto(f"{BASE_URL}/seller/dashboard")
    page.wait_for_url(f"{BASE_URL}/seller/onboarding")
    ctx.close()
