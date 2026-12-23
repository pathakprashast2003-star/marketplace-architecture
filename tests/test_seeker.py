"""Client (seeker) pages and the consent gate (phase 3C).

Mock states: the kinlo_mock cookie picks the person (`client`, `creator-trialing`, `admin`); single routes are
switched to other variants with an X-Mock header added by page.route (the header wins over the cookie).
"""
import copy
import datetime
import json
import os
import re

import pytest
from playwright.sync_api import sync_playwright, expect

BASE_URL = os.environ.get("KINLO_BASE_URL", "http://localhost:3000")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

I1 = "5b0c0000-0000-4000-8000-000000000001"
I2 = "5b0c0000-0000-4000-8000-000000000002"
I3 = "5b0c0000-0000-4000-8000-000000000003"
C1 = "c1a2b3c4-0000-4000-8000-000000000001"
THEM_MSG = "a1000000-0000-4000-8000-000000000002"

INBOX = re.compile(r".*/api/inquiries\?.*")
SAVES_GET = re.compile(r".*/api/saves\?.*")
SAVES_POST = re.compile(r".*/api/saves$")
MSG_POST = re.compile(r".*/api/inquiries/[^/]+/messages$")
REVIEWS = re.compile(r".*/api/reviews$")
REPORTS = re.compile(r".*/api/reports$")
CONSENT = re.compile(r".*/api/consent$")
PROFILE = re.compile(r".*/api/profile$")


def client_me():
    with open(os.path.join(ROOT, "mocks", "GET", "api__me--client.json")) as f:
        return json.load(f)["body"]


@pytest.fixture(scope="module")
def browser():
    with sync_playwright() as p:
        b = p.chromium.launch()
        yield b
        b.close()


class Page:
    def __init__(self, browser, variant="client", width=1440):
        self.ctx = browser.new_context(viewport={"width": width, "height": 900})
        if variant:
            self.ctx.add_cookies([{"name": "kinlo_mock", "value": variant, "url": BASE_URL}])
        self.page = self.ctx.new_page()
        self.errors = []
        self.requests = []

        def on_console(msg):
            if msg.type != "error":
                return
            url = (msg.location or {}).get("url", "")
            # Expected: HTTP error answers from mocked API states and the broken avatar image (fallback test).
            if "Failed to load resource" in msg.text and "/api/" in url:
                return
            self.errors.append(msg.text)

        self.page.on("console", on_console)
        self.page.on("pageerror", lambda e: self.errors.append(str(e)))
        self.page.on("request", lambda r: self.requests.append(r) if "/api/" in r.url else None)

    def variant(self, pattern, name, method=None, when=None):
        """Answer requests matching pattern with mock variant `name` (optionally only for one method / predicate)."""
        def handler(route):
            req = route.request
            if (method and req.method != method) or (when and not when(req)):
                return route.fallback()
            headers = dict(req.headers)
            headers["x-mock"] = name
            route.continue_(headers=headers)
        self.page.route(pattern, handler)

    def me(self, body_fn):
        """Answer GET /api/me with body_fn(call_number) (a dict)."""
        calls = {"n": 0}

        def handler(route):
            calls["n"] += 1
            route.fulfill(status=200, content_type="application/json", body=json.dumps(body_fn(calls["n"])))
        self.page.route(re.compile(r".*/api/me(\?.*)?$"), handler)
        return calls

    def bodies(self, method, path_re):
        out = []
        for r in self.requests:
            if r.method == method and re.search(path_re, r.url):
                out.append(json.loads(r.post_data) if r.post_data else None)
        return out

    def goto(self, path):
        return self.page.goto(BASE_URL + path)

    def no_overflow(self):
        sw = self.page.evaluate("document.documentElement.scrollWidth")
        cw = self.page.evaluate("document.documentElement.clientWidth")
        assert sw <= cw + 1, f"horizontal overflow: {sw} > {cw}"

    def close(self):
        self.ctx.close()


@pytest.fixture
def make(browser):
    made = []

    def _make(variant="client", width=1440):
        p = Page(browser, variant, width)
        made.append(p)
        return p
    yield _make
    for p in made:
        p.close()


def ready(page):
    page.wait_for_function("document.documentElement.getAttribute('data-guard') === 'ok'")


# ---------------------------------------------------------------- guards

@pytest.mark.parametrize("path", ["/seeker/dashboard", "/seeker/saved", "/saved", "/seeker/messages",
                                  f"/seeker/messages/{I1}"])
def test_signed_out_goes_to_login(make, path):
    p = make(variant=None)
    p.goto(path)
    p.page.wait_for_url(re.compile(r"/login\?redirect="))
    assert "redirect=" + path.replace("/", "%2F") in p.page.url


@pytest.mark.parametrize("path", ["/seeker/dashboard", "/seeker/saved", "/seeker/messages", f"/seeker/messages/{I1}"])
def test_creator_is_sent_to_their_home(make, path):
    p = make(variant="creator-trialing")
    p.goto(path)
    p.page.wait_for_url(re.compile(r"/seller/dashboard"))


def test_admin_is_sent_to_admin_home(make):
    p = make(variant="admin")
    p.goto("/seeker/dashboard")
    p.page.wait_for_url(re.compile(r"/admin/queue"))


# ---------------------------------------------------------------- dashboard

def test_dashboard_inquiries_saved_and_account(make):
    p = make()
    p.goto("/seeker/dashboard")
    ready(p.page)
    pg = p.page
    rows = pg.locator("#inquiries .sk-row")
    expect(rows).to_have_count(3)
    first = pg.locator(f'[data-inquiry="{I1}"]')
    assert first.get_attribute("href") == f"/seeker/messages/{I1}"
    expect(first.locator(".sk-new")).to_have_text("New reply")
    expect(first.locator(".app-pill")).to_have_text("Replied")
    # broken avatar image falls back to initials
    expect(first.locator(".sk-avatar")).to_have_text("MF")
    expect(pg.locator(f'[data-inquiry="{I2}"] .sk-new')).to_have_count(0)
    expect(pg.locator(f'[data-inquiry="{I2}"] .app-pill')).to_have_text("Waiting for reply")
    expect(pg.locator(f'[data-inquiry="{I3}"] .app-pill')).to_have_text("Closed")
    # saved preview
    expect(pg.locator("#saved .sk-card")).to_have_count(3)
    expect(pg.locator("#saved .sk-card.is-unavailable")).to_contain_text("No longer listed")
    expect(pg.locator("#allSaved")).to_have_text("See all (3)")
    expect(pg.locator("#accName")).to_have_text("Priya Shah")
    expect(pg.locator("#hello")).to_have_text("Hi, Priya")
    assert any("as=client" in r.url for r in p.requests if "/api/inquiries" in r.url)
    assert not p.errors, p.errors


def test_dashboard_empty(make):
    p = make()
    p.variant(INBOX, "client-empty")
    p.variant(SAVES_GET, "empty")
    p.goto("/seeker/dashboard")
    ready(p.page)
    inq = p.page.locator("#inquiries .app-empty")
    expect(inq).to_contain_text("No inquiries yet")
    assert inq.locator("a").get_attribute("href") == "/explore"
    expect(p.page.locator("#saved .app-empty")).to_contain_text("Nothing saved yet")
    assert not p.errors, p.errors


def test_dashboard_error_and_retry(make):
    p = make()
    p.variant(INBOX, "client-error")
    p.variant(SAVES_GET, "error")
    p.goto("/seeker/dashboard")
    ready(p.page)
    expect(p.page.locator("#inquiries [role=alert]")).to_contain_text("Something went wrong")
    expect(p.page.locator("#saved [role=alert]")).to_be_visible()
    p.page.unroute(INBOX)
    p.page.locator("#inquiries [role=alert] button").click()
    expect(p.page.locator("#inquiries .sk-row")).to_have_count(3)
    assert not p.errors, p.errors


def test_dashboard_sign_out(make):
    p = make()
    p.goto("/seeker/dashboard")
    ready(p.page)
    p.page.click("#signOutBtn")
    p.page.wait_for_url(re.compile(r"/login$"))
    assert p.bodies("POST", r"/api/auth/signout$")


def test_dashboard_delete_account_type_to_confirm(make):
    p = make()
    p.goto("/seeker/dashboard")
    ready(p.page)
    pg = p.page
    pg.click("#deleteBtn")
    modal = pg.locator('[data-modal="delete-account"]')
    expect(modal).to_be_visible()
    pg.fill("#delConfirm", "delete")
    modal.locator(".app-btn-danger").click()
    expect(pg.locator("#delError")).to_contain_text("DELETE")
    assert not [r for r in p.requests if r.method == "DELETE"]
    pg.fill("#delConfirm", "DELETE")
    modal.locator(".app-btn-danger").click()
    pg.wait_for_url(re.compile(r"/\?account=deleted"))
    assert [r for r in p.requests if r.method == "DELETE" and r.url.endswith("/api/account")]


# ---------------------------------------------------------------- saved

@pytest.mark.parametrize("path", ["/seeker/saved", "/saved"])
def test_saved_grid_and_unsave(make, path):
    p = make()
    p.goto(path)
    ready(p.page)
    pg = p.page
    cards = pg.locator("#grid .sk-card")
    expect(cards).to_have_count(3)
    expect(pg.locator("#savedCount")).to_have_text("3 saved creators.")
    gone = pg.locator(".sk-card.is-unavailable")
    expect(gone).to_contain_text("No longer listed")
    expect(gone.locator("a.sk-card-name")).to_have_count(0)
    maya = pg.locator(f'.sk-card[data-creator="{C1}"]')
    assert maya.locator("a.sk-card-name").get_attribute("href") == "/c/maya-films"
    expect(maya).to_contain_text("From $500")
    expect(pg.locator('.sk-card[data-creator="c1a2b3c4-0000-4000-8000-000000000002"]')).to_contain_text("Price on request")
    maya.locator("[data-unsave]").click()
    expect(maya).to_have_count(0)
    expect(cards).to_have_count(2)
    expect(pg.locator("#savedCount")).to_have_text("2 saved creators.")
    assert p.bodies("POST", r"/api/saves$") == [{"creator_id": C1, "on": False}]
    assert not p.errors, p.errors


def test_saved_unsave_error_keeps_card(make):
    p = make()
    p.variant(SAVES_POST, "rate_limited", method="POST")
    p.goto("/seeker/saved")
    ready(p.page)
    btn = p.page.locator(f'[data-unsave="{C1}"]')
    btn.click()
    expect(p.page.locator(".app-toast.is-error")).to_contain_text("Too many attempts")
    expect(p.page.locator(f'.sk-card[data-creator="{C1}"]')).to_have_count(1)
    expect(btn).to_be_enabled()


def test_saved_empty_and_error(make):
    p = make()
    p.variant(SAVES_GET, "empty")
    p.goto("/seeker/saved")
    ready(p.page)
    expect(p.page.locator("#grid .app-empty")).to_contain_text("Nothing saved yet")
    assert p.page.locator("#grid .app-empty a").get_attribute("href") == "/explore"

    q = make()
    q.variant(SAVES_GET, "error")
    q.goto("/seeker/saved")
    ready(q.page)
    expect(q.page.locator("#grid [role=alert]")).to_contain_text("Something went wrong")


def test_saved_paging(make):
    p = make()
    p.variant(SAVES_GET, "paged")
    p.goto("/seeker/saved")
    ready(p.page)
    expect(p.page.locator("#pager")).to_contain_text("Page 1 of 2")
    p.page.locator("#pager button", has_text="Next").click()
    p.page.wait_for_function("location.search.indexOf('page=2') !== -1")
    assert any("page=2" in r.url for r in p.requests if "/api/saves" in r.url)


# ---------------------------------------------------------------- messages list

def test_messages_list_filter_and_paging(make):
    p = make()
    p.goto("/seeker/messages")
    ready(p.page)
    pg = p.page
    expect(pg.locator("#list .sk-row")).to_have_count(3)
    pg.locator('#filters [data-status="new"]').click()
    expect(pg.locator('#filters [data-status="new"]')).to_have_attribute("aria-selected", "true")
    pg.wait_for_function("location.search.indexOf('status=new') !== -1")
    assert any("status=new" in r.url and "as=client" in r.url for r in p.requests if "/api/inquiries" in r.url)
    assert not p.errors, p.errors

    q = make()
    q.variant(INBOX, "client-paged")
    q.goto("/seeker/messages")
    ready(q.page)
    expect(q.page.locator("#pager")).to_contain_text("Page 1 of 3")


def test_messages_empty_error_and_open_param(make):
    p = make()
    p.variant(INBOX, "client-empty")
    p.goto("/seeker/messages")
    ready(p.page)
    expect(p.page.locator("#list .app-empty")).to_contain_text("No messages yet")

    q = make()
    q.variant(INBOX, "client-error")
    q.goto("/seeker/messages")
    ready(q.page)
    expect(q.page.locator("#list [role=alert]")).to_be_visible()

    r = make()
    r.goto(f"/seeker/messages?i={I1}")
    r.page.wait_for_url(re.compile(f"/seeker/messages/{I1}$"))
    ready(r.page)
    expect(r.page.locator("#thread h1")).to_have_text("Maya Films")


def test_inbox_alias_opens_client_thread(make):
    p = make()
    p.goto(f"/inbox?i={I1}")
    p.page.wait_for_url(re.compile(f"/seeker/messages/{I1}$"))


# ---------------------------------------------------------------- thread

def test_thread_renders_and_replies(make):
    p = make()
    p.variant(re.compile(r".*/api/inquiries/[^/?]+\?.*before=.*"), "client-older")
    p.goto(f"/seeker/messages/{I1}")
    ready(p.page)
    pg = p.page
    expect(pg.locator("#thread h1 a")).to_have_attribute("href", "/c/maya-films")
    expect(pg.locator(".sk-thread-sub")).to_have_text("Film & video \u00b7 Austin")
    expect(pg.locator("#brief")).to_contain_text("555-0100")
    expect(pg.locator("#brief")).to_contain_text("$500-$1,500")
    expect(pg.locator(".sk-msgs .sk-msg")).to_have_count(2)
    expect(pg.locator(".sk-msg.is-them")).to_contain_text("Yes, I am free")
    # older page
    pg.click("#olderBtn")
    expect(pg.locator(".sk-msgs .sk-msg")).to_have_count(3)
    expect(pg.locator(".sk-msgs .sk-msg").first).to_contain_text("(Earlier)")
    expect(pg.locator("#olderBtn")).to_be_hidden()
    # empty reply is refused locally
    pg.click("#sendBtn")
    expect(pg.locator("#replyError")).to_contain_text("write a message")
    pg.fill("#replyBody", "  The venue is a barn with a garden, about 40 guests.  ")
    pg.click("#sendBtn")
    expect(pg.locator(".app-toast.is-success")).to_contain_text("Message sent")
    expect(pg.locator(".sk-msgs .sk-msg").last).to_contain_text("The venue is a barn")
    assert p.bodies("POST", r"/api/inquiries/[^/]+/messages$") == [{"body": "The venue is a barn with a garden, about 40 guests."}]
    expect(pg.locator("#replyBody")).to_have_value("")
    assert not p.errors, p.errors


def test_thread_reply_asks_for_adult_confirmation(make):
    p = make()
    me = client_me()
    me["adult_confirmed"] = False
    me["profile"]["age_gate"] = "pending"
    p.me(lambda n: me)
    p.goto(f"/seeker/messages/{I1}")
    ready(p.page)
    pg = p.page
    pg.fill("#replyBody", "Hello again")
    pg.click("#sendBtn")
    modal = pg.locator('[data-consent="adult"]')
    expect(modal).to_be_visible()
    # Cancel: nothing sent
    modal.locator("button", has_text="Cancel").click()
    expect(modal).to_have_count(0)
    assert p.bodies("POST", r"/messages$") == []
    expect(pg.locator("#sendBtn")).to_be_enabled()
    # Confirm without ticking -> error; tick -> consent recorded, then the message is sent
    pg.click("#sendBtn")
    modal = pg.locator('[data-consent="adult"]')
    modal.locator(".app-btn-primary").click()
    expect(pg.locator("#kc-adult-error")).to_contain_text("tick the box")
    pg.check("#kc-adult")
    modal.locator(".app-btn-primary").click()
    expect(pg.locator(".app-toast.is-success")).to_contain_text("Message sent")
    assert p.bodies("POST", r"/api/consent$") == [{"kind": "adult", "version": "v1"}]
    assert p.bodies("POST", r"/messages$") == [{"body": "Hello again"}]


def test_thread_reply_server_requires_adult_retries_once(make):
    p = make()
    me = client_me()
    me["adult_confirmed"] = False
    me["profile"]["age_gate"] = "pending"
    p.me(lambda n: me)
    p.variant(MSG_POST, "client-adult_required", method="POST")
    p.goto(f"/seeker/messages/{I1}")
    ready(p.page)
    pg = p.page
    pg.fill("#replyBody", "Hi")
    pg.click("#sendBtn")
    pg.check("#kc-adult")
    with pg.expect_response(MSG_POST):
        pg.locator('[data-consent="adult"] .app-btn-primary').click()
    # The server still says no (mock): after one retry the error is shown, not a fake success.
    expect(pg.locator('[data-consent="adult"]')).to_have_count(1)
    expect(pg.locator("#kc-adult")).not_to_be_checked()
    pg.check("#kc-adult")
    pg.locator('[data-consent="adult"] .app-btn-primary').click()
    expect(pg.locator("#replyError")).to_contain_text("18 or older")
    assert len(p.bodies("POST", r"/messages$")) == 2
    expect(pg.locator(".app-toast.is-success")).to_have_count(0)


def test_thread_closed_shows_notice(make):
    p = make()
    p.variant(re.compile(r".*/api/inquiries/[^/?]+(\?.*)?$"), "client-closed", method="GET")
    p.goto(f"/seeker/messages/{I3}")
    ready(p.page)
    pg = p.page
    expect(pg.locator("#closedNotice")).to_contain_text("closed")
    expect(pg.locator("#replyForm")).to_have_count(0)
    expect(pg.locator("#review")).to_have_count(0)
    expect(pg.locator(".sk-thread-sub")).to_contain_text("No longer listed")
    expect(pg.locator("#thread h1 a")).to_have_count(0)
    assert not p.errors, p.errors


def test_thread_without_reply_has_no_review(make):
    p = make()
    p.variant(re.compile(r".*/api/inquiries/[^/?]+(\?.*)?$"), "client-new", method="GET")
    p.goto(f"/seeker/messages/{I2}")
    ready(p.page)
    expect(p.page.locator("#replyForm")).to_be_visible()
    expect(p.page.locator("#review")).to_have_count(0)
    expect(p.page.locator(".app-pill")).to_have_text("Waiting for reply")


def test_thread_not_found_and_error(make):
    p = make()
    p.variant(re.compile(r".*/api/inquiries/[^/?]+(\?.*)?$"), "client-notfound", method="GET")
    p.goto(f"/seeker/messages/{I1}")
    ready(p.page)
    expect(p.page.locator("#thread .app-empty")).to_contain_text("couldn\u2019t find")

    q = make()
    q.goto("/seeker/messages/not-a-real-id")
    ready(q.page)
    expect(q.page.locator("#thread .app-empty")).to_be_visible()

    r = make()
    r.variant(re.compile(r".*/api/inquiries/[^/?]+(\?.*)?$"), "client-error", method="GET")
    r.goto(f"/seeker/messages/{I1}")
    ready(r.page)
    expect(r.page.locator("#thread [role=alert]")).to_be_visible()


def test_review_submit(make):
    p = make()
    p.goto(f"/seeker/messages/{I1}")
    ready(p.page)
    pg = p.page
    pg.click("#reviewBtn")
    expect(pg.locator("#reviewError")).to_contain_text("choose a rating")
    pg.locator('#reviewForm input[name="rating"][value="4"]').check()
    pg.fill("#reviewBody", "Lovely to work with, quick to answer.")
    pg.click("#reviewBtn")
    expect(pg.locator("#reviewDone")).to_contain_text("once our team has checked it")
    assert p.bodies("POST", r"/api/reviews$") == [
        {"inquiry_id": I1, "rating": 4, "body": "Lovely to work with, quick to answer."}]


def test_review_errors(make):
    p = make()
    p.variant(REVIEWS, "too_early", method="POST")
    p.goto(f"/seeker/messages/{I1}")
    ready(p.page)
    pg = p.page
    pg.locator('#reviewForm input[name="rating"][value="5"]').check()
    pg.click("#reviewBtn")
    expect(pg.locator("#reviewError")).to_contain_text("a week")
    assert p.bodies("POST", r"/api/reviews$") == [{"inquiry_id": I1, "rating": 5}]

    q = make()
    q.variant(REVIEWS, "already_reviewed", method="POST")
    q.goto(f"/seeker/messages/{I1}")
    ready(q.page)
    q.page.locator('#reviewForm input[name="rating"][value="3"]').check()
    q.page.click("#reviewBtn")
    expect(q.page.locator("#reviewDone")).to_contain_text("already reviewed")


def test_report_conversation_and_message(make):
    p = make()
    p.goto(f"/seeker/messages/{I1}")
    ready(p.page)
    pg = p.page
    pg.click("#reportBtn")
    modal = pg.locator('[data-modal="report"]')
    modal.locator(".app-btn-danger").click()
    expect(pg.locator("#reportError")).to_contain_text("at least 5")
    pg.fill("#reportReason", "They asked me to pay outside Kinlo.")
    modal.locator(".app-btn-danger").click()
    expect(pg.locator(".app-toast.is-success")).to_contain_text("report")
    expect(modal).to_have_count(0)
    pg.locator(f'[data-message="{THEM_MSG}"] .sk-linkbtn').click()
    pg.fill("#reportReason", "Rude message")
    pg.locator('[data-modal="report"] .app-btn-danger').click()
    expect(pg.locator('[data-modal="report"]')).to_have_count(0)
    assert p.bodies("POST", r"/api/reports$") == [
        {"target_type": "inquiry", "target_id": I1, "reason": "They asked me to pay outside Kinlo."},
        {"target_type": "message", "target_id": THEM_MSG, "reason": "Rude message"},
    ]


def test_report_creator_from_thread(make):
    p = make()
    p.goto(f"/seeker/messages/{I1}")
    ready(p.page)
    pg = p.page
    pg.click("#reportCreatorBtn")
    modal = pg.locator('[data-modal="report"]')
    expect(modal).to_contain_text("Report this creator")
    expect(modal).to_contain_text("Maya Films\u2019s profile")
    pg.fill("#reportReason", "The portfolio photos belong to another studio.")
    modal.locator(".app-btn-danger").click()
    expect(modal).to_have_count(0)
    assert p.bodies("POST", r"/api/reports$") == [
        {"target_type": "creator", "target_id": C1, "reason": "The portfolio photos belong to another studio."}]
    assert not p.errors, p.errors


def test_review_state_from_server(make):
    # too early: the date comes from review.eligible_from (account age counted), no form
    p = make()
    p.variant(re.compile(r".*/api/inquiries/[^/?]+(\?.*)?$"), "client-review_soon", method="GET")
    p.goto(f"/seeker/messages/{I1}")
    ready(p.page)
    expect(p.page.locator("#reviewLater")).to_contain_text("Dec 29, 2026")
    expect(p.page.locator("#reviewForm")).to_have_count(0)

    # already reviewed: says so up front, no form to submit twice
    q = make()
    q.variant(re.compile(r".*/api/inquiries/[^/?]+(\?.*)?$"), "client-reviewed", method="GET")
    q.goto(f"/seeker/messages/{I1}")
    ready(q.page)
    expect(q.page.locator("#reviewDone")).to_contain_text("once our team has checked it")
    expect(q.page.locator("#review")).to_contain_text("Your review")
    expect(q.page.locator("#reviewForm")).to_have_count(0)

    r = make()
    r.variant(re.compile(r".*/api/inquiries/[^/?]+(\?.*)?$"), "client-review_published", method="GET")
    r.goto(f"/seeker/messages/{I1}")
    ready(r.page)
    expect(r.page.locator("#reviewDone")).to_contain_text("is on their profile")
    assert not (p.errors or q.errors or r.errors)


def test_report_error_stays_open(make):
    p = make()
    p.variant(REPORTS, "rate_limited", method="POST")
    p.goto(f"/seeker/messages/{I1}")
    ready(p.page)
    p.page.click("#reportBtn")
    p.page.fill("#reportReason", "Spam message here")
    p.page.locator('[data-modal="report"] .app-btn-danger').click()
    expect(p.page.locator("#reportError")).to_contain_text("Too many attempts")
    expect(p.page.locator('[data-modal="report"]')).to_be_visible()


# ---------------------------------------------------------------- consent gate

def test_terms_modal_accept(make):
    p = make()
    me = client_me()
    me["terms"]["accepted"] = False
    p.me(lambda n: me)
    p.goto("/seeker/dashboard")
    pg = p.page
    modal = pg.locator('[data-consent="terms"]')
    expect(modal).to_be_visible()
    link = modal.locator('a[href="/terms"]')
    assert link.get_attribute("target") == "_blank"
    pg.keyboard.press("Escape")
    expect(modal).to_be_visible()
    assert pg.evaluate("document.documentElement.getAttribute('data-guard')") == "pending"
    modal.locator(".app-btn-primary").click()
    ready(pg)
    expect(modal).to_have_count(0)
    assert p.bodies("POST", r"/api/consent$") == [{"kind": "terms", "version": "2026-12-23"}]
    expect(pg.locator("#inquiries .sk-row")).to_have_count(3)
    assert not p.errors, p.errors


def test_terms_outdated_reloads_and_retries_once(make):
    p = make()
    calls = p.me(lambda n: dict(client_me(), terms={
        "current_version": "2026-12-23" if n == 1 else "2026-12-30", "accepted": False}))
    state = {"n": 0}

    def first_outdated(req):
        state["n"] += 1
        return state["n"] == 1
    p.variant(CONSENT, "terms_outdated", method="POST", when=first_outdated)
    p.goto("/seeker/dashboard")
    p.page.locator('[data-consent="terms"] .app-btn-primary').click()
    ready(p.page)
    assert p.bodies("POST", r"/api/consent$") == [
        {"kind": "terms", "version": "2026-12-23"}, {"kind": "terms", "version": "2026-12-30"}]
    assert calls["n"] >= 2


def test_terms_outdated_twice_shows_error(make):
    p = make()
    me = client_me()
    me["terms"]["accepted"] = False
    p.me(lambda n: me)
    p.variant(CONSENT, "terms_outdated", method="POST")
    p.goto("/seeker/dashboard")
    p.page.locator('[data-consent="terms"] .app-btn-primary').click()
    expect(p.page.locator("#kc-terms-error")).to_contain_text("reload")
    assert len(p.bodies("POST", r"/api/consent$")) == 2


def test_terms_sign_out(make):
    p = make()
    me = client_me()
    me["terms"]["accepted"] = False
    p.me(lambda n: me)
    p.goto("/seeker/saved")
    p.page.locator('[data-consent="terms"] button', has_text="Sign out").click()
    p.page.wait_for_url(re.compile(r"/login$"))


def dob_me():
    me = client_me()
    me["profile"].update({"age_gate": "pending", "dob_required": True})
    me["adult_confirmed"] = False
    return me


def test_birth_date_form_adult(make):
    p = make()
    p.me(lambda n: dob_me())
    p.goto("/seeker/dashboard")
    pg = p.page
    modal = pg.locator('[data-consent="dob"]')
    expect(modal).to_be_visible()
    assert modal.locator("input[type=text], input[type=date]").count() == 0  # selects only, no free text
    modal.locator(".app-btn-primary").click()
    expect(pg.locator("#kc-dob-error")).to_contain_text("month, day and year")
    pg.select_option("#kc-dob-month", "2")
    pg.select_option("#kc-dob-day", "30")
    pg.select_option("#kc-dob-year", "1990")
    modal.locator(".app-btn-primary").click()
    expect(pg.locator("#kc-dob-error")).to_contain_text("doesn\u2019t exist")
    pg.select_option("#kc-dob-month", "5")
    pg.select_option("#kc-dob-day", "7")
    modal.locator(".app-btn-primary").click()
    ready(pg)
    assert p.bodies("POST", r"/api/profile$") == [{"display_name": "Priya Shah", "date_of_birth": "1990-05-07"}]
    assert not p.errors, p.errors


def test_birth_date_under_18(make):
    p = make()
    p.me(lambda n: dob_me())
    p.goto("/seeker/dashboard")
    pg = p.page
    year = datetime.date.today().year - 15
    pg.select_option("#kc-dob-month", "1")
    pg.select_option("#kc-dob-day", "1")
    pg.select_option("#kc-dob-year", str(year))
    pg.locator('[data-consent="dob"] .app-btn-primary').click()
    expect(pg.locator('[data-consent="under18"]')).to_contain_text("18 and over")
    assert p.bodies("POST", r"/api/profile$") == [{"display_name": "Priya Shah", "date_of_birth": f"{year}-01-01"}]
    expect(pg.locator('[data-consent="under18"]')).to_be_visible()
    pg.wait_for_timeout(200)
    assert p.bodies("POST", r"/api/auth/signout$"), "under-18 must be signed out"
    assert pg.evaluate("document.documentElement.getAttribute('data-guard')") == "pending"


def test_birth_date_invalid_input(make):
    p = make()
    p.me(lambda n: dob_me())
    p.variant(PROFILE, "invalid_input", method="POST")
    p.goto("/seeker/dashboard")
    pg = p.page
    pg.select_option("#kc-dob-month", "3")
    pg.select_option("#kc-dob-day", "3")
    pg.select_option("#kc-dob-year", "1985")
    pg.locator('[data-consent="dob"] .app-btn-primary').click()
    expect(pg.locator("#kc-dob-error")).to_contain_text("check your date of birth")
    expect(pg.locator('[data-consent="dob"]')).to_be_visible()


def test_birth_date_asks_name_when_missing(make):
    p = make()
    me = dob_me()
    me["profile"]["display_name"] = None
    p.me(lambda n: me)
    p.goto("/seeker/dashboard")
    pg = p.page
    pg.select_option("#kc-dob-month", "8")
    pg.select_option("#kc-dob-day", "20")
    pg.select_option("#kc-dob-year", "1992")
    pg.locator('[data-consent="dob"] .app-btn-primary').click()
    expect(pg.locator("#kc-dob-error")).to_contain_text("name")
    pg.fill("#kc-name", "Sam Lee")
    pg.locator('[data-consent="dob"] .app-btn-primary').click()
    ready(pg)
    assert p.bodies("POST", r"/api/profile$") == [{"display_name": "Sam Lee", "date_of_birth": "1992-08-20"}]


def test_adult_confirmation_age_restricted(make):
    p = make()
    me = client_me()
    me["adult_confirmed"] = False
    me["profile"]["age_gate"] = "pending"
    p.me(lambda n: me)
    p.variant(CONSENT, "age_restricted", method="POST")
    p.goto(f"/seeker/messages/{I1}")
    ready(p.page)
    pg = p.page
    pg.fill("#replyBody", "Hi")
    pg.click("#sendBtn")
    pg.check("#kc-adult")
    pg.locator('[data-consent="adult"] .app-btn-primary').click()
    expect(pg.locator(".app-modal-title", has_text="You must be 18 or older")).to_be_visible()
    assert p.bodies("POST", r"/messages$") == []


# ---------------------------------------------------------------- phone width

@pytest.mark.parametrize("path", ["/seeker/dashboard", "/seeker/saved", "/seeker/messages", f"/seeker/messages/{I1}"])
def test_phone_width_no_overflow(make, path):
    p = make(width=390)
    p.goto(path)
    ready(p.page)
    p.page.wait_for_timeout(150)
    p.no_overflow()
    assert not p.errors, p.errors


def test_phone_width_dob_modal_fits(make):
    p = make(width=390)
    p.me(lambda n: dob_me())
    p.goto("/seeker/dashboard")
    box = p.page.locator('[data-consent="dob"]').bounding_box()
    assert box["x"] >= 0 and box["x"] + box["width"] <= 390
    p.no_overflow()


def test_thread_reply_rate_limited_per_thread(make):
    """30 messages an hour per conversation: POST .../messages answers 429 rate_limited."""
    p = make()
    p.goto(f"/seeker/messages/{I1}")
    ready(p.page)
    p.variant("**/api/inquiries/*/messages", "rate_limited", method="POST")
    p.page.fill("#replyBody", "Hello again")
    p.page.click("#sendBtn")
    expect(p.page.locator("#replyError")).to_contain_text("sent a lot of messages in this conversation")
    expect(p.page.locator("#sendBtn")).to_be_enabled()
