"""Edge cases across the app pages: double clicks, broken or empty answers, a session that ends mid-use, sign-out
and the back button, hostile or very long text, keyboard-only modals, labels, image-upload extremes, script versions.

Run: KINLO_BASE_URL=http://localhost:3112 python3 -m pytest -q tests/test_edge.py
"""
import glob
import io
import json
import os
import re

import pytest
from PIL import Image
from playwright.sync_api import expect, sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE_URL = os.environ.get("KINLO_BASE_URL", "http://localhost:3000")
THREAD = "5b0c1d2e-3f4a-4b5c-8d6e-7f8a9b0c1d2e"
API = re.compile(r".*/api/(?!img/).*")


@pytest.fixture(scope="module")
def browser():
    with sync_playwright() as p:
        b = p.chromium.launch()
        yield b
        b.close()


class P:
    """One browser context + page signed in as a mock person, with every API call and page error recorded."""

    def __init__(self, browser, variant=None, width=1280, init=None, ctx=None):
        self.ctx = ctx or browser.new_context(viewport={"width": width, "height": 900})
        if variant and not ctx:
            self.ctx.add_cookies([{"name": "kinlo_mock", "value": variant, "url": BASE_URL}])
        if init:
            self.ctx.add_init_script(init)
        self.page = self.ctx.new_page()
        self.page.set_default_timeout(10000)
        self.errors = []
        self.calls = []
        self.page.on("pageerror", lambda e: self.errors.append(str(e)))
        self.page.on("request", lambda r: self.calls.append((r.method, r.url)) if "/api/" in r.url else None)
        self.page.on("dialog", lambda d: (self.errors.append("dialog:" + d.message), d.dismiss()))

    def goto(self, path, guarded=True):
        self.page.goto(BASE_URL + path)
        if guarded:
            self.page.wait_for_function("document.documentElement.dataset.guard === 'ok'")
        return self.page

    def count(self, method, pattern):
        return len([1 for m, u in self.calls if m == method and re.search(pattern, u)])

    def close(self):
        self.ctx.close()


def fulfill(route, body, status=200):
    route.fulfill(status=status, content_type="application/json", body=json.dumps(body))


def click_n(page, selector, n=3):
    """n clicks in the same task: no time for any answer, or even a paint, in between."""
    page.evaluate("([s, n]) => { const b = document.querySelector(s); for (let i = 0; i < n; i++) b.click(); }", [selector, n])


# ------------------------------------------------------------------ double clicks: exactly one request

def test_double_click_reply_creator_thread_sends_once(browser):
    p = P(browser, "creator-active")
    page = p.goto("/seller/messages/" + THREAD)
    page.fill("#body", "Thanks! Yes, June 14 works for us.")
    click_n(page, "#send")
    page.locator(".app-toast.is-success").wait_for()
    assert p.count("POST", r"/messages$") == 1
    assert p.errors == []
    p.close()


def test_double_click_reply_client_thread_sends_once(browser):
    p = P(browser, "client")
    page = p.goto("/seeker/messages/" + THREAD)
    page.locator("textarea").first.fill("Great, see you then!")
    click_n(page, "#sendBtn")
    page.locator(".app-toast.is-success").wait_for()
    assert p.count("POST", r"/messages$") == 1
    p.close()


def test_double_click_checkout_starts_one_checkout(browser):
    p = P(browser, "creator-approved")
    page = p.goto("/seller/activate")
    page.route(re.compile(r".*/api/billing/checkout$"), lambda r: fulfill(r, {"error": "checkout_unavailable"}, 502))
    click_n(page, "#checkout", 5)
    page.wait_for_function("!document.getElementById('checkout').disabled")
    assert p.count("POST", r"/api/billing/checkout$") == 1
    p.close()


def test_double_click_admin_approve_sends_once(browser):
    p = P(browser, "admin")
    page = p.goto("/admin/queue")
    page.locator(".adm-item").first.click()
    page.locator("#btn-approve").wait_for()
    click_n(page, "#btn-approve", 4)
    page.locator(".app-toast").first.wait_for()
    assert p.count("POST", r"/api/admin/applications/[^/]+$") == 1
    p.close()


def test_double_click_delete_account_deletes_once(browser):
    p = P(browser, "creator-active")
    page = p.goto("/seller/account")
    page.route(re.compile(r".*/api/account$"), lambda r: fulfill(r, {"error": "billing_unavailable"}, 502))
    page.fill("#confirmText", "DELETE")
    page.evaluate("() => { const f = document.getElementById('deleteForm'); f.requestSubmit(); f.requestSubmit(); }")
    page.locator(".app-modal .app-btn-danger").first.wait_for()
    assert page.locator(".app-modal").count() == 1, "a second submit must not stack a second confirm box"
    click_n(page, ".app-modal .app-btn-danger", 3)
    expect(page.locator("#deleteError")).to_contain_text("nothing was deleted")
    assert p.count("DELETE", r"/api/account$") == 1
    p.close()


def test_double_click_save_heart_sends_once(browser):
    p = P(browser, "client")
    page = p.goto("/c/maya-films", guarded=False)
    page.locator("#cpxSave").wait_for()
    page.wait_for_function("() => document.getElementById('cpxSave').getAttribute('aria-pressed') !== null")
    click_n(page, "#cpxSave", 4)
    page.wait_for_function("!document.getElementById('cpxSave').disabled")
    assert p.count("POST", r"/api/saves$") == 1
    p.close()


def test_double_click_inquiry_sends_once(browser):
    p = P(browser, "client")
    page = p.goto("/c/maya-films", guarded=False)
    page.locator(".cpx-card [data-request]").click()
    page.fill("#inqMessage", "We need a short film of our wedding in June, about 40 guests.")
    click_n(page, "#inquirySubmitBtn", 4)
    page.locator("[data-kp-sent]").wait_for()
    assert p.count("POST", r"/api/inquiries$") == 1
    p.close()


# ------------------------------------------------------------------ broken, empty or missing answers

BROKEN = {
    "malformed": dict(status=200, content_type="application/json", body="{not json"),
    "html500": dict(status=500, content_type="text/html", body="<html><body><h1>502 Bad Gateway</h1></body></html>"),
    "empty204": dict(status=204, body=""),
}
READS = [
    ("creator-active", "/seller/dashboard", r".*/api/inquiries(\?.*)?$"),
    ("creator-active", "/seller/messages/" + THREAD, r".*/api/inquiries/[^/?]+(\?.*)?$"),
    ("creator-active", "/seller/storefront-editor", r".*/api/creator(\?.*)?$"),
    ("client", "/seeker/dashboard", r".*/api/inquiries(\?.*)?$"),
    ("admin", "/admin/moderation", r".*/api/admin/moderation(\?.*)?$"),
    ("admin", "/admin/sellers", r".*/api/admin/creators(\?.*)?$"),
    ("admin", "/admin/queue", r".*/api/admin/applications(\?.*)?$"),
]


@pytest.mark.parametrize("kind", sorted(BROKEN))
@pytest.mark.parametrize("variant,path,pattern", READS)
def test_broken_read_answer_shows_an_error_not_a_crash_or_a_fake_empty_state(browser, variant, path, pattern, kind):
    p = P(browser, variant)
    p.page.route(re.compile(pattern), lambda r: r.fulfill(**BROKEN[kind]) if r.request.method == "GET" else r.fallback())
    page = p.goto(path)
    page.get_by_text(re.compile(r"went wrong|couldn.t load|could not load", re.I)).first.wait_for(timeout=5000)
    assert p.errors == [], p.errors
    p.close()


def test_offline_mid_request_reply_keeps_the_text_and_says_so(browser):
    p = P(browser, "creator-active")
    page = p.goto("/seller/messages/" + THREAD)
    page.route(re.compile(r".*/messages$"), lambda r: r.abort("internetdisconnected"))
    page.fill("#body", "Are you free on the 14th?")
    page.click("#send")
    expect(page.locator("#replyError")).to_contain_text("Can't reach Kinlo")
    assert page.input_value("#body") == "Are you free on the 14th?"
    assert not page.locator("#send").is_disabled()
    p.close()


def test_slow_answer_keeps_the_button_busy_until_it_arrives(browser):
    p = P(browser, "creator-active")
    page = p.goto("/seller/messages/" + THREAD)
    held = []
    page.route(re.compile(r".*/messages$"), lambda r: held.append(r))
    page.fill("#body", "Slow network reply")
    page.click("#send")
    page.wait_for_function("document.getElementById('send').disabled")
    page.wait_for_timeout(300)
    assert page.locator("#send").is_disabled()
    held[0].fulfill(status=201, content_type="application/json", body='{"ok":true,"id":"m9"}')
    page.wait_for_function("!document.getElementById('send').disabled")
    p.close()


# ------------------------------------------------------------------ the session ends while the page is open

SESSION_PAGES = [
    ("creator-active", "/seller/messages/" + THREAD, "#body", "#send"),
    ("client", "/seeker/messages/" + THREAD, "textarea", "#sendBtn"),
]


@pytest.mark.parametrize("variant,path,field,button", SESSION_PAGES)
def test_401_mid_session_goes_to_sign_in_and_back_here(browser, variant, path, field, button):
    p = P(browser, variant)
    page = p.goto(path)
    page.route(re.compile(r".*/messages$"), lambda r: fulfill(r, {"error": "unauthenticated"}, 401))
    page.locator(field).first.fill("Still there?")
    page.click(button)
    page.wait_for_url(re.compile(r"/login\?redirect="))
    assert page.url.endswith("/login?redirect=" + path.replace("/", "%2F"))
    p.close()


@pytest.mark.parametrize("variant,path,pattern", [
    ("creator-active", "/seller/dashboard", r".*/api/inquiries(\?.*)?$"),
    ("admin", "/admin/sellers", r".*/api/admin/creators(\?.*)?$"),
    ("client", "/seeker/saved", r".*/api/saves(\?.*)?$"),
])
def test_401_on_a_page_read_goes_to_sign_in(browser, variant, path, pattern):
    p = P(browser, variant)
    p.page.route(re.compile(pattern), lambda r: fulfill(r, {"error": "unauthenticated"}, 401))
    p.page.goto(BASE_URL + path, wait_until="commit")
    p.page.wait_for_url(re.compile(r"/login\?redirect="))
    assert p.page.url.endswith("/login?redirect=" + path.replace("/", "%2F"))
    p.close()


def test_back_after_sign_out_shows_no_private_data(browser):
    """Production serves pages cacheable (bfcache): Back after signing out must not bring the inbox back."""
    ctx = browser.new_context(viewport={"width": 1280, "height": 900})
    ctx.add_cookies([{"name": "kinlo_mock", "value": "creator-active", "url": BASE_URL}])
    signed_out = {"v": False}

    def pages(route):
        r = route.fetch()
        headers = {k: v for k, v in r.headers.items() if k.lower() not in ("cache-control", "pragma")}
        headers["cache-control"] = "public, max-age=0, must-revalidate"
        route.fulfill(response=r, headers=headers)

    def api(route):
        if signed_out["v"] and "/api/auth/signout" not in route.request.url:
            return fulfill(route, {"error": "unauthenticated"}, 401)
        route.fallback()

    ctx.route(re.compile(r"^[^?]*/(seller|login)[^.]*$"), pages)
    ctx.route(API, api)
    page = ctx.new_page()
    page.goto(BASE_URL + "/seller/messages/" + THREAD)
    page.wait_for_function("document.documentElement.dataset.guard === 'ok'")
    private = page.locator("#messages").inner_text()
    assert private.strip()
    page.route(re.compile(r".*/api/auth/signout$"), lambda r: (signed_out.update(v=True), fulfill(r, {"ok": True}))[1])
    page.evaluate("KinloApp.signOut()")
    page.wait_for_url(re.compile(r"/login"))
    page.go_back()
    page.wait_for_url(re.compile(r"/login"), timeout=10000)
    assert private[:40] not in page.evaluate("document.body.innerText")
    ctx.close()


def test_sign_out_in_one_tab_sends_the_other_tab_to_sign_in_on_its_next_action(browser):
    ctx = browser.new_context(viewport={"width": 1280, "height": 900})
    ctx.add_cookies([{"name": "kinlo_mock", "value": "creator-active", "url": BASE_URL}])
    signed_out = {"v": False}
    ctx.route(API, lambda r: fulfill(r, {"error": "unauthenticated"}, 401)
              if signed_out["v"] and "/api/auth/signout" not in r.request.url else r.fallback())
    a = P(browser, ctx=ctx)
    b = P(browser, ctx=ctx)
    a.goto("/seller/dashboard")
    b.goto("/seller/messages/" + THREAD)
    a.page.route(re.compile(r".*/api/auth/signout$"), lambda r: (signed_out.update(v=True), fulfill(r, {"ok": True}))[1])
    a.page.evaluate("KinloApp.signOut()")
    a.page.wait_for_url(re.compile(r"/login"))
    b.page.fill("#body", "One more thing")
    b.page.click("#send")
    b.page.wait_for_url(re.compile(r"/login\?redirect=%2Fseller%2Fmessages%2F"))
    ctx.close()


# ------------------------------------------------------------------ hostile and very long text

XSS = '<img src=x onerror="window.__xss=(window.__xss||0)+1"><script>window.__xss=(window.__xss||0)+1</script>'
TEXT_KEYS = {"name", "display_name", "headline", "about", "body", "preview", "client_name", "reason", "reject_reason",
             "hidden_note", "claim", "title", "description", "city", "region", "country", "budget", "phone",
             "dispute_reason", "message", "contact_phone", "line"}


def poison(x, key=None, payload=XSS):
    if isinstance(x, dict):
        return {k: poison(v, k, payload) for k, v in x.items()}
    if isinstance(x, list):
        return ([payload + "tag"] + x) if key == "tags" else [poison(v, key, payload) for v in x]
    return payload + x if isinstance(x, str) and key in TEXT_KEYS else x


def rewrite_api(page, payload):
    def handler(route):
        r = route.fetch()
        try:
            data = r.json()
        except Exception:
            return route.fulfill(response=r)
        route.fulfill(response=r, body=json.dumps(poison(data, payload=payload)))
    page.route(API, handler)


XSS_PAGES = [
    ("creator-active", ["/seller/dashboard", "/seller/messages", "/seller/messages/" + THREAD, "/seller/storefront-editor",
                        "/seller/reviews", "/seller/billing"]),
    ("creator-rejected", ["/seller/reapply"]),
    ("client", ["/seeker/dashboard", "/seeker/messages", "/seeker/messages/" + THREAD, "/seeker/saved"]),
    ("admin", ["/admin/queue", "/admin/moderation", "/admin/sellers", "/admin/analytics"]),
]


@pytest.mark.parametrize("variant,paths", XSS_PAGES)
def test_markup_in_any_server_field_shows_as_text_and_never_runs(browser, variant, paths):
    p = P(browser, variant)
    rewrite_api(p.page, XSS)
    for path in paths:
        p.goto(path)
        if path == "/admin/queue":
            p.page.locator(".adm-item").first.click()
            p.page.locator("#btn-approve, .adm-detail").first.wait_for()
        p.page.wait_for_load_state("networkidle")
        assert p.page.evaluate("window.__xss || 0") == 0, path
        injected = p.page.evaluate("[...document.querySelectorAll('img')].filter(i => i.getAttribute('src') === 'x').length"
                                   " + [...document.scripts].filter(s => s.textContent.includes('__xss')).length")
        assert injected == 0, path
        assert "<img src=x" in p.page.evaluate("document.body.innerText"), path   # shown literally
    assert p.errors == []
    p.close()


def test_markup_on_public_profile_and_search_is_text(browser):
    p = P(browser, "client")
    rewrite_api(p.page, XSS)
    for path in ["/c/maya-films", "/explore"]:
        p.goto(path, guarded=False)
        p.page.wait_for_load_state("networkidle")
        assert p.page.evaluate("window.__xss || 0") == 0, path
    p.close()


LONG = "Supercalifragilisticexpialidocious" * 8      # one unbroken 272-character word
MIXED = "مرحبا بك 👋🏽 שלום \u202Eevil\u202C " + "🎬" * 40 + " Zoë"


@pytest.mark.parametrize("variant,path", [
    ("creator-active", "/seller/messages/" + THREAD),
    ("creator-active", "/seller/dashboard"),
    ("creator-active", "/seller/messages"),
    ("client", "/seeker/messages/" + THREAD),
    ("client", "/seeker/dashboard"),
    ("client", "/seeker/saved"),
    ("admin", "/admin/sellers"),
])
def test_very_long_unbroken_text_never_widens_the_page_at_390px(browser, variant, path):
    p = P(browser, variant, width=390)
    rewrite_api(p.page, LONG + " " + MIXED + " ")
    p.goto(path)
    p.page.wait_for_load_state("networkidle")
    over = p.page.evaluate("document.documentElement.scrollWidth - window.innerWidth")
    assert over <= 0, f"{path} is {over}px too wide"
    assert p.errors == []
    p.close()


def test_very_long_text_on_public_profile_at_390px(browser):
    p = P(browser, "client", width=390)
    rewrite_api(p.page, LONG + " " + MIXED + " ")
    p.goto("/c/maya-films", guarded=False)
    p.page.wait_for_load_state("networkidle")
    assert p.page.evaluate("document.documentElement.scrollWidth - window.innerWidth") <= 0
    p.close()


# ------------------------------------------------------------------ keyboard only, labels and names

def test_confirm_modal_traps_focus_and_escape_cancels(browser):
    p = P(browser, "creator-active")
    page = p.goto("/seller/account")
    page.fill("#confirmText", "DELETE")
    page.locator("#confirmText").press("Enter")
    modal = page.locator(".app-modal")
    modal.wait_for()
    for _ in range(6):   # Tab and Shift+Tab never leave the box
        page.keyboard.press("Tab")
        assert page.evaluate("document.querySelector('.app-modal').contains(document.activeElement)")
        page.keyboard.press("Shift+Tab")
        assert page.evaluate("document.querySelector('.app-modal').contains(document.activeElement)")
    page.keyboard.press("Escape")
    expect(modal).to_have_count(0)
    assert p.count("DELETE", r"/api/account$") == 0
    assert page.evaluate("document.activeElement && document.activeElement.id") in ("confirmText", "delete")
    p.close()


def test_focus_starting_outside_the_modal_is_pulled_in_on_tab(browser):
    p = P(browser, "creator-active")
    page = p.goto("/seller/account")
    page.evaluate("void KinloApp.confirm({title: 'Sure?', body: 'x'})")
    page.locator(".app-modal").wait_for()
    page.evaluate("document.activeElement.blur(); document.body.focus()")
    page.keyboard.press("Tab")
    assert page.evaluate("document.querySelector('.app-modal').contains(document.activeElement)")
    p.close()


LABEL_JS = r"""() => {
  const vis = e => { const r = e.getBoundingClientRect(); const s = getComputedStyle(e);
                     return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const named = e => !!(e.getAttribute('aria-label')?.trim()
    || (e.getAttribute('aria-labelledby') || '').split(/\s+/).some(id => document.getElementById(id)?.textContent.trim())
    || (e.id && document.querySelector('label[for="' + CSS.escape(e.id) + '"]')) || e.closest('label') || e.getAttribute('title')?.trim());
  const bad = [];
  document.querySelectorAll('input, select, textarea').forEach(e => {
    if (['hidden', 'submit', 'button'].includes(e.type) || !vis(e)) return;
    if (!named(e)) bad.push(e.outerHTML.slice(0, 120));
  });
  document.querySelectorAll('button, a[href], [role=button]').forEach(e => {
    if (!vis(e)) return;
    if (!((e.textContent || '').trim() || e.getAttribute('aria-label') || e.getAttribute('title') || e.getAttribute('aria-labelledby')
          || e.querySelector('img[alt]:not([alt=""])'))) bad.push(e.outerHTML.slice(0, 120));
  });
  return bad;
}"""
LABEL_PAGES = [
    ("creator-active", ["/seller/dashboard", "/seller/messages", "/seller/messages/" + THREAD, "/seller/storefront-editor",
                        "/seller/billing", "/seller/account", "/seller/reviews"]),
    ("creator-approved", ["/seller/activate"]),
    ("creator-applied", ["/seller/pending-review"]),
    ("creator-rejected", ["/seller/reapply"]),
    ("client", ["/seeker/dashboard", "/seeker/messages", "/seeker/saved", "/seeker/messages/" + THREAD]),
    ("admin", ["/admin/queue", "/admin/moderation", "/admin/sellers", "/admin/analytics", "/admin/users"]),
]


@pytest.mark.parametrize("width", [1280, 390])
@pytest.mark.parametrize("variant,paths", LABEL_PAGES)
def test_every_field_has_a_label_and_every_button_a_name(browser, variant, paths, width):
    p = P(browser, variant, width=width)
    for path in paths:
        p.goto(path)
        p.page.wait_for_load_state("networkidle")
        assert p.page.evaluate(LABEL_JS) == [], path
    p.close()


@pytest.mark.parametrize("path", ["/login", "/signup", "/c/maya-films", "/explore", "/pricing", "/"])
def test_public_pages_fields_and_buttons_are_named(browser, path):
    p = P(browser, None)
    p.goto(path, guarded=False)
    p.page.wait_for_load_state("networkidle")
    assert p.page.evaluate(LABEL_JS) == [], path
    p.close()


# ------------------------------------------------------------------ the Terms change while the inquiry form is open

def test_inquiry_terms_bumped_between_load_and_send_retries_with_the_new_version(browser):
    with open(os.path.join(ROOT, "mocks", "GET", "api__me--client.json")) as f:
        me = json.load(f)["body"]
    old = dict(me, terms={"current_version": "2026-12-23", "accepted": False})
    new = dict(me, terms={"current_version": "2027-01-15", "accepted": False})
    state = {"me": old, "posts": []}
    p = P(browser, "client")
    p.page.route(re.compile(r".*/api/me(\?.*)?$"), lambda r: fulfill(r, state["me"]))

    def inquiries(route):
        body = route.request.post_data_json
        state["posts"].append(body)
        if body.get("terms_version") != "2027-01-15":
            state["me"] = new   # the server already has the new Terms
            return fulfill(route, {"error": "terms_outdated"}, 409)
        fulfill(route, {"ok": True, "id": "77777777-7777-4777-8777-777777777777"}, 201)
    p.page.route(re.compile(r".*/api/inquiries$"), inquiries)
    page = p.goto("/c/maya-films", guarded=False)
    page.locator(".cpx-card [data-request]").click()
    page.fill("#inqMessage", "We need a short film of our wedding in June, about 40 guests.")
    page.check("#inqTerms")
    page.click("#inquirySubmitBtn")
    expect(page.locator("#inquiryError")).to_contain_text("Terms")
    assert page.input_value("#inqMessage").startswith("We need a short film")   # nothing typed is lost
    expect(page.locator("#inqTerms")).not_to_be_checked()                       # accepting again is a new tick
    page.check("#inqTerms")
    page.click("#inquirySubmitBtn")
    page.locator("[data-kp-sent]").wait_for()
    assert [b.get("terms_version") for b in state["posts"]] == ["2026-12-23", "2027-01-15"]
    p.close()


def test_inquiry_date_picker_starts_today(browser):
    p = P(browser, "client")
    page = p.goto("/c/maya-films", guarded=False)
    page.locator(".cpx-card [data-request]").click()
    today = page.evaluate("(() => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); })()")
    assert page.get_attribute("#inqDate", "min") == today
    p.close()


# ------------------------------------------------------------------ image uploads at the extremes

SIGNED = "https://storage.example.test/object/upload/sign/media/x?token=t"


def editor(browser):
    p = P(browser, "creator-trialing")
    log = {"upload_url": [], "put": [], "media": []}

    def upload_url(route):
        body = json.loads(route.request.post_data)
        log["upload_url"].append(body)
        fulfill(route, {"signed_url": SIGNED, "token": "t", "storage_path": "c/" + str(len(log["upload_url"])), "method": "PUT",
                        "headers": {"content-type": body["content_type"]}, "max_bytes": 8 * 1024 * 1024, "expires_in": 7200})

    def put(route):
        log["put"].append(route.request.post_data_buffer or b"")
        route.fulfill(status=200, content_type="application/json", body="{}", headers={"access-control-allow-origin": "*"})

    def media(route):
        if route.request.method != "POST":
            return route.fallback()
        log["media"].append(json.loads(route.request.post_data))
        fulfill(route, {"ok": True, "id": "m", "status": "pending"}, 201)
    p.page.route("**/api/creator/media/upload-url", upload_url)
    p.page.route("https://storage.example.test/**", put)
    p.page.route(re.compile(r".*/api/creator/media$"), media)
    p.goto("/seller/storefront-editor")
    p.page.wait_for_function("document.getElementById('f_display_name').value !== ''")
    return p, log


def png(w, h):
    b = io.BytesIO()
    Image.new("RGB", (w, h), (200, 60, 40)).save(b, "PNG")
    return b.getvalue()


def jpeg(w, h):
    b = io.BytesIO()
    Image.new("RGB", (w, h), (30, 90, 200)).save(b, "JPEG", quality=80)
    return b.getvalue()


HEIC = b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic" + b"\x00" * 4000
PDF = b"%PDF-1.7\n%\xe2\xe3\xcf\xd3\n1 0 obj<<>>endobj\n" + b"\x00" * 4000


def test_upload_zero_byte_file_is_refused_before_asking(browser):
    p, log = editor(browser)
    p.page.set_input_files("#galleryFile", files=[{"name": "empty.jpg", "mimeType": "image/jpeg", "buffer": b""}])
    p.page.locator("#galleryError").get_by_text("empty", exact=False).wait_for()
    assert log["upload_url"] == []
    p.close()


@pytest.mark.parametrize("name,buf", [("photo.jpg", HEIC), ("scan.jpg", PDF), ("notes.png", b"hello world, not an image" * 50)])
def test_upload_jpg_name_with_other_content_is_refused(browser, name, buf):
    p, log = editor(browser)
    p.page.set_input_files("#galleryFile", files=[{"name": name, "mimeType": "image/jpeg" if name.endswith("jpg") else "image/png", "buffer": buf}])
    p.page.locator("#galleryError").get_by_text("isn\u2019t a JPEG, PNG or WebP", exact=False).wait_for()
    assert log["upload_url"] == [] and log["put"] == []
    p.close()


def test_upload_png_bytes_named_jpg_is_a_real_image_and_goes_through(browser):
    p, log = editor(browser)
    p.page.set_input_files("#galleryFile", files=[{"name": "really-a-png.jpg", "mimeType": "image/jpeg", "buffer": png(300, 200)}])
    p.page.locator("#uploadStatus").get_by_text("1 photo added").wait_for()
    assert len(log["put"]) == 1
    p.close()


def test_upload_original_over_30mb_is_refused_before_decoding(browser):
    p, log = editor(browser)
    big = b"\xff\xd8\xff\xe0" + b"\x00" * (30 * 1024 * 1024 + 1)
    p.page.evaluate("window.__decodes = 0; const o = window.createImageBitmap; window.createImageBitmap = function () { window.__decodes++; return o.apply(this, arguments); }; 0")
    p.page.set_input_files("#galleryFile", files=[{"name": "huge.jpg", "mimeType": "image/jpeg", "buffer": big}])
    p.page.locator("#galleryError").get_by_text("30 MB", exact=False).wait_for(timeout=20000)
    assert p.page.evaluate("window.__decodes") == 0
    assert log["upload_url"] == []
    p.close()


def test_upload_12000px_image_is_shrunk_or_refused_cleanly(browser):
    p, log = editor(browser)
    p.page.set_input_files("#galleryFile", files=[{"name": "wide.jpg", "mimeType": "image/jpeg", "buffer": jpeg(12000, 800)}])
    p.page.wait_for_function("document.getElementById('uploadStatus').textContent.includes('added') || document.getElementById('galleryError').textContent.trim()",
                             timeout=30000)
    if log["put"]:
        assert Image.open(io.BytesIO(log["put"][0])).size == (2000, 133)
    assert p.errors == []
    p.close()


def test_upload_many_files_at_once_each_is_handled_in_order(browser):
    p, log = editor(browser)
    files = [{"name": f"p{i}.jpg", "mimeType": "image/jpeg", "buffer": jpeg(40 + i, 40)} for i in range(12)]
    files.insert(5, {"name": "bad.jpg", "mimeType": "image/jpeg", "buffer": PDF})
    p.page.set_input_files("#galleryFile", files=files)
    p.page.locator("#uploadStatus").get_by_text("12 photos added").wait_for(timeout=30000)
    assert len(log["put"]) == 12
    assert "bad.jpg" in p.page.locator("#galleryError").inner_text()
    p.close()


def test_onboarding_photos_refuse_empty_fake_and_huge_files_with_the_right_reason(browser):
    p = P(browser, "creator-onboarding")
    p.page.route("https://challenges.cloudflare.com/**", lambda r: r.fulfill(status=200, content_type="application/javascript", body=""))
    p.page.goto(BASE_URL + "/seller/onboarding")
    p.page.locator("#obFileInput").wait_for(state="attached")
    p.page.set_input_files("#obFileInput", files=[
        {"name": "empty.jpg", "mimeType": "image/jpeg", "buffer": b""},
        {"name": "photo.jpg", "mimeType": "image/jpeg", "buffer": HEIC},
        {"name": "huge.jpg", "mimeType": "image/jpeg", "buffer": b"\xff\xd8\xff\xe0" + b"\x00" * (30 * 1024 * 1024 + 1)},
        {"name": "ok.jpg", "mimeType": "image/jpeg", "buffer": jpeg(60, 40)},
    ])
    msg = p.page.locator("#obMsg2")
    expect(msg).to_contain_text("Not added", timeout=20000)
    text = msg.inner_text()
    assert "empty.jpg (empty file)" in text
    assert "photo.jpg (not a JPEG, PNG or WebP image)" in text
    assert "huge.jpg (30 MB at most)" in text
    assert p.page.locator("#obThumbs img").count() == 1
    p.close()


# ------------------------------------------------------------------ cache busting: one version of each shared script

# Files shared by many pages that changed together: a page left on an old ?v= would mix old and new code.
SHARED = re.compile(r'(?:src|href)="/?(js/kinlo-app\.js|js/kinlo-public\.js|seller/storefront-editor\.js|seeker/client-thread\.js|css/app\.css)(\?v=[\w.-]+)?"')


def test_every_page_loads_the_same_version_of_each_shared_script():
    pages = [f for f in glob.glob(os.path.join(ROOT, "**", "*.html"), recursive=True)
             if not re.search(r"/(node_modules|nexus-backend)/", f)]
    seen = {}
    for f in pages:
        with open(f, encoding="utf-8") as fh:
            for script, ver in SHARED.findall(fh.read()):
                seen.setdefault(script, {}).setdefault(ver or "(none)", []).append(os.path.relpath(f, ROOT))
    problems = {s: v for s, v in seen.items() if len(v) > 1 or "(none)" in v}
    assert problems == {}, json.dumps(problems, indent=1)
    assert len(seen["js/kinlo-app.js"][next(iter(seen["js/kinlo-app.js"]))]) >= 25
