"""Creator pages (seller/*): guards, every creator status, and the exact requests each page sends.

Run against a dev server: KINLO_BASE_URL=http://localhost:3102 python3 -m pytest -q tests/test_seller.py
Mock state comes from the kinlo_mock cookie (mocks/README.md); request bodies are checked with Playwright
route interception, so nothing here depends on another area's mock files.
"""
import glob
import json
import os
import re

import pytest
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE_URL = os.environ.get("KINLO_BASE_URL", "http://localhost:3000")
THREAD_ID = "5b0c1d2e-3f4a-4b5c-8d6e-7f8a9b0c1d2e"


# ------------------------------------------------------------------ helpers

@pytest.fixture(scope="module")
def browser():
    with sync_playwright() as p:
        b = p.chromium.launch()
        yield b
        b.close()


def load_mock(method, name):
    with open(os.path.join(ROOT, "mocks", method, name + ".json")) as f:
        return json.load(f)


def me_body(variant):
    return load_mock("GET", "api__me--" + variant)["body"]


def new_page(browser, variant=None, width=1440, init=None):
    ctx = browser.new_context(viewport={"width": width, "height": 900})
    if variant:
        ctx.add_cookies([{"name": "kinlo_mock", "value": variant, "url": BASE_URL}])
    if init:
        ctx.add_init_script(init)
    page = ctx.new_page()
    page.errors = []
    page.on("console", lambda m: page.errors.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: page.errors.append(str(e)))
    page.dialogs = []
    page.on("dialog", lambda d: (page.dialogs.append(d.type), d.dismiss()))
    return ctx, page


def fulfill_json(route, body, status=200):
    route.fulfill(status=status, content_type="application/json", body=json.dumps(body))


def route_json(page, pattern, body, status=200, method=None):
    def handler(route):
        if method and route.request.method != method:
            return route.fallback()
        fulfill_json(route, body, status)
    page.route(pattern, handler)


def route_me(page, body):
    route_json(page, re.compile(r".*/api/me(\?.*)?$"), body)


def open_page(page, path):
    page.goto(BASE_URL + path)
    page.wait_for_function("document.documentElement.dataset.guard === 'ok'")


def no_overflow(page):
    return page.evaluate("document.documentElement.scrollWidth - window.innerWidth") <= 0


def confirm_modal(page):
    page.locator(".app-modal .app-btn-danger, .app-modal .app-btn-primary").last.click()


def stripe_stub(page):
    page.route(re.compile(r"https://(checkout|billing)\.stripe\.com/.*"),
               lambda r: r.fulfill(status=200, content_type="text/html", body="<p>stripe</p>"))


# ------------------------------------------------------------------ mocks are shaped like the real answers

def test_seller_mock_files_are_valid_and_shaped_right():
    names = glob.glob(os.path.join(ROOT, "mocks", "*", "api__creator*.json")) + \
        glob.glob(os.path.join(ROOT, "mocks", "*", "api__inquiries*.json")) + \
        glob.glob(os.path.join(ROOT, "mocks", "*", "api__billing__*.json")) + \
        glob.glob(os.path.join(ROOT, "mocks", "DELETE", "api__account*.json"))
    assert names
    for n in names:
        with open(n) as f:
            data = json.load(f)
        assert isinstance(data.get("status", 200), int), n
    creator = load_mock("GET", "api__creator")["body"]
    assert set(creator) == {"creator", "services", "media", "claims", "signed_url_expires_in"}
    for k in ["id", "slug", "status", "display_name", "headline", "about", "category_slug", "city", "region", "country",
              "works_remote", "starting_price_cents", "price_on_request", "portfolio_url", "website_url", "instagram_url",
              "vimeo_url", "youtube_url", "tags", "avatar_path", "cover_path", "founding_number", "approved_at",
              "needs_review", "created_at", "avatar_url", "cover_url", "contact_email", "contact_phone"]:
        assert k in creator["creator"], k
    inbox = load_mock("GET", "api__inquiries")["body"]
    assert set(inbox) == {"as", "total", "page", "page_size", "items"}
    assert set(inbox["items"][0]) == {"id", "status", "created_at", "last_message_at", "other", "brief", "last_message"}
    thread = load_mock("GET", "api__inquiries__[id]")["body"]
    assert set(thread) == {"as", "inquiry", "other", "can_reply", "messages", "has_more", "next_before", "review"}
    assert thread["review"] is None  # the review block is for the client's view only
    reviews = load_mock("GET", "api__creator__reviews")["body"]
    assert set(reviews) == {"total", "items", "published", "page", "page_size"}
    assert set(reviews["items"][0]) == {"id", "inquiry_id", "rating", "body", "status", "created_at", "client_name",
                                        "disputed", "disputed_at", "dispute_reason", "dispute_open", "can_dispute"}
    me = load_mock("GET", "api__me--creator-trialing")["body"]
    assert me["price"] == {"monthly_cents": 1999} and me["creator"]["created_at"]
    assert load_mock("POST", "api__billing__checkout--creator-trialing")["body"] == {"error": "already_subscribed"}


# ------------------------------------------------------------------ guards and redirects

PAGES = ["/seller/pending-review", "/seller/reapply", "/seller/activate", "/seller/billing", "/seller/dashboard",
         "/seller/storefront-editor", "/seller/messages", f"/seller/messages/{THREAD_ID}", "/seller/account",
         "/seller/reviews"]


@pytest.mark.parametrize("path", PAGES + ["/billing"])
def test_signed_out_goes_to_login(browser, path):
    ctx, page = new_page(browser)
    page.goto(BASE_URL + path)
    page.wait_for_url(re.compile(r".*/login\?redirect=.*"))
    assert "redirect=" + path.replace("/", "%2F") in page.url
    ctx.close()


@pytest.mark.parametrize("variant,dest", [("client", "/seeker/dashboard"), ("admin", "/admin/queue"),
                                          ("creator-onboarding", "/seller/onboarding")])
@pytest.mark.parametrize("path", ["/seller/dashboard", "/seller/storefront-editor", "/seller/billing", "/seller/account"])
def test_wrong_role_goes_home(browser, variant, dest, path):
    ctx, page = new_page(browser, variant)
    page.goto(BASE_URL + path)
    page.wait_for_url(BASE_URL + dest)
    ctx.close()


@pytest.mark.parametrize("variant,path,dest", [
    ("creator-trialing", "/seller/activate", "/seller/dashboard"),
    ("creator-trialing", "/seller/pending-review", "/seller/dashboard"),
    ("creator-trialing", "/seller/reapply", "/seller/dashboard"),
    ("creator-applied", "/seller/dashboard", "/seller/pending-review"),
    ("creator-applied", "/seller/billing", "/seller/pending-review"),
    ("creator-rejected", "/seller/storefront-editor", "/seller/reapply"),
    ("creator-rejected", "/seller/billing", "/seller/reapply"),
    ("creator-approved", "/seller/dashboard", "/seller/activate"),
    ("creator-approved", "/seller/reviews", "/seller/activate"),
    ("creator-applied", "/seller/reviews", "/seller/pending-review"),
    ("creator-rejected", "/seller/reviews", "/seller/reapply"),
    ("creator-hidden_payment", "/seller/dashboard", "/seller/activate"),
    ("creator-canceled", "/seller/dashboard", "/seller/activate"),
    ("creator-hidden_admin", "/seller/activate", "/seller/dashboard"),
    ("creator-past_due", f"/seller/pending-review", "/seller/dashboard"),
])
def test_wrong_status_goes_to_its_home(browser, variant, path, dest):
    ctx, page = new_page(browser, variant)
    page.goto(BASE_URL + path)
    page.wait_for_url(BASE_URL + dest)
    ctx.close()


ALLOWED = [
    ("creator-applied", "/seller/pending-review", "Your application is in review"),
    ("creator-applied", "/seller/storefront-editor", "Storefront"),
    ("creator-applied", "/seller/account", "Account"),
    ("creator-rejected", "/seller/reapply", "wasn’t approved"),
    ("creator-rejected", "/seller/account", "Delete account"),
    ("creator-approved", "/seller/activate", "You’re approved"),
    ("creator-approved", "/seller/billing", "Billing"),
    ("creator-hidden_payment", "/seller/activate", "hidden until payment"),
    ("creator-hidden_payment", "/seller/billing", "Billing"),
    ("creator-canceled", "/seller/activate", "Turn your profile on again"),
    ("creator-canceled", "/seller/messages", "Messages"),
    # any creator may have contacted another creator, so Messages (the Sent tab) opens for every status
    ("creator-applied", "/seller/messages", "Nothing sent yet"),
    ("creator-approved", "/seller/messages", "Nothing sent yet"),
    ("creator-trialing", "/seller/dashboard", "Hi, Maya Lin"),
    ("creator-trialing", "/seller/billing", "Billing"),
    ("creator-active", "/seller/dashboard", "Your profile is live."),
    ("creator-past_due", "/seller/dashboard", "Your last payment failed"),
    ("creator-hidden_admin", "/seller/dashboard", "hidden by the Kinlo team"),
    ("creator-trialing", "/seller/storefront-editor", "Profile"),
    ("creator-trialing", "/seller/messages", "Messages"),
    ("creator-trialing", "/seller/reviews", "Never showed up."),
    ("creator-canceled", "/seller/reviews", "Reviews"),
    ("creator-trialing", f"/seller/messages/{THREAD_ID}", "Sam Carter"),
    ("creator-active", "/seller/account", "Delete account"),
]


@pytest.mark.parametrize("width", [1440, 390])
@pytest.mark.parametrize("variant,path,text", ALLOWED)
def test_page_opens_for_its_statuses(browser, variant, path, text, width):
    ctx, page = new_page(browser, variant, width=width)
    open_page(page, path)
    assert page.url == BASE_URL + path
    page.get_by_text(text, exact=False).first.wait_for()
    page.wait_for_timeout(150)
    assert no_overflow(page), f"horizontal overflow on {path} at {width}px"
    assert page.errors == [], page.errors
    assert page.dialogs == []
    ctx.close()


def test_billing_short_url_serves_billing_page(browser):
    ctx, page = new_page(browser, "creator-trialing")
    open_page(page, "/billing")
    assert page.locator("h1").inner_text() == "Billing"
    ctx.close()


@pytest.mark.parametrize("variant,shown,hidden", [
    ("creator-applied", ["Application", "Messages", "Storefront", "Account", "Sign out"], ["Dashboard", "Reviews", "Billing", "View my profile"]),
    ("creator-rejected", ["Reapply", "Messages", "Account"], ["Storefront", "Billing", "Reviews", "Dashboard"]),
    ("creator-approved", ["Activate", "Messages", "Storefront", "Billing"], ["Dashboard", "Reviews", "View my profile"]),
    ("creator-trialing", ["Dashboard", "Messages", "Reviews", "Storefront", "Billing", "View my profile", "Sign out"], ["Activate"]),
    ("creator-hidden_admin", ["Dashboard", "Messages", "Reviews", "Billing"], ["View my profile", "Activate"]),
])
def test_nav_shows_only_what_the_status_allows(browser, variant, shown, hidden):
    home = {"creator-applied": "/seller/pending-review", "creator-rejected": "/seller/reapply",
            "creator-approved": "/seller/activate"}.get(variant, "/seller/dashboard")
    ctx, page = new_page(browser, variant)
    open_page(page, home)
    nav = page.locator("#sellerNav")
    items = nav.locator("a, button").all_inner_texts()
    for s in shown:
        assert s in items, (s, items)
    for h in hidden:
        assert h not in items, (h, items)
    if "View my profile" in shown:
        assert nav.get_by_text("View my profile").get_attribute("href") == "/c/maya-lin"
    ctx.close()


def test_nav_sign_out_posts_and_goes_to_login(browser):
    ctx, page = new_page(browser, "creator-trialing")
    open_page(page, "/seller/dashboard")
    with page.expect_request(lambda r: r.url.endswith("/api/auth/signout") and r.method == "POST"):
        page.locator("[data-nav-signout]").click()
    page.wait_for_url(re.compile(r".*/login$"))
    ctx.close()


# ------------------------------------------------------------------ pending review / reapply

def test_pending_review_shows_submitted_date_and_edit_link(browser):
    ctx, page = new_page(browser, "creator-applied")
    creator_calls = []
    page.on("request", lambda r: creator_calls.append(r.url) if re.search(r"/api/creator$", r.url) else None)
    open_page(page, "/seller/pending-review")
    page.wait_for_function("document.getElementById('submitted').textContent.indexOf('2026') !== -1")
    # creator.submitted_at (the latest application), not created_at (Dec 18)
    assert page.locator("#submitted").inner_text() == "Dec 22, 2026"
    assert "A person reviews every application" in page.locator("main").inner_text()
    assert page.get_by_role("link", name="Edit my profile").get_attribute("href") == "/seller/storefront-editor"
    assert page.locator("#needsReview").is_hidden()
    assert creator_calls == []  # the date comes from /api/me (creator.submitted_at)
    ctx.close()


def test_pending_review_falls_back_to_created_at(browser):
    ctx, page = new_page(browser, "creator-applied")
    me = me_body("creator-applied")
    del me["creator"]["submitted_at"]
    route_me(page, me)
    open_page(page, "/seller/pending-review")
    page.wait_for_function("document.getElementById('submitted').textContent.indexOf('2026') !== -1")
    assert page.locator("#submitted").inner_text() == "Dec 18, 2026"
    ctx.close()


def test_pending_review_needs_review_notice_and_load_error(browser):
    ctx, page = new_page(browser, "creator-applied")
    me = me_body("creator-applied")
    me["creator"]["needs_review"] = True
    del me["creator"]["created_at"]  # an older /api/me: falls back to GET /api/creator
    del me["creator"]["submitted_at"]
    route_me(page, me)
    route_json(page, re.compile(r".*/api/creator$"), {"error": "server_error"}, 500)
    open_page(page, "/seller/pending-review")
    assert page.locator("#needsReview").is_visible()
    page.locator("#loadError").get_by_text("couldn’t load your submitted date").wait_for()
    ctx.close()


def test_reapply_shows_reason_as_text_and_resubmit_link(browser):
    ctx, page = new_page(browser, "creator-rejected")
    me = me_body("creator-rejected")
    me["creator"]["reject_reason"] = "<b>Broken</b> portfolio link"
    route_me(page, me)
    open_page(page, "/seller/reapply")
    assert page.locator("#reason").inner_text() == "<b>Broken</b> portfolio link"
    assert page.locator("#reason b").count() == 0
    assert page.locator("#resubmit").get_attribute("href") == "/seller/onboarding"
    ctx.close()


def test_reapply_without_reason(browser):
    ctx, page = new_page(browser, "creator-rejected")
    me = me_body("creator-rejected")
    me["creator"]["reject_reason"] = None
    route_me(page, me)
    open_page(page, "/seller/reapply")
    assert "didn’t leave a note" in page.locator("#reason").inner_text()
    ctx.close()


# ------------------------------------------------------------------ activate

def test_activate_approved_shows_real_numbers_and_disclosure(browser):
    ctx, page = new_page(browser, "creator-approved")
    open_page(page, "/seller/activate")
    text = page.locator("main").inner_text()
    assert "#12" in page.locator("#founding").inner_text()
    assert page.locator("#expires").inner_text() == "Jan 3, 2027"
    assert "90 days" in page.locator("#trial").inner_text()
    d = page.locator("#disclosure").inner_text()
    assert "$19.99/month after the free trial" in d and "renews automatically" in d and "Cancel any time in Billing" in d
    assert "Activate by" in text
    ctx.close()


def test_price_comes_from_api_me(browser):
    for variant, path in [("creator-approved", "/seller/activate"), ("creator-trialing", "/seller/billing"),
                          ("creator-trialing", "/seller/dashboard"), ("creator-canceled", "/seller/billing")]:
        ctx, page = new_page(browser, variant)
        me = me_body(variant)
        me["price"] = {"monthly_cents": 2499}
        route_me(page, me)
        open_page(page, path)
        page.wait_for_function("document.body.innerText.indexOf('$24.99') !== -1")
        assert "$19.99" not in page.locator("main").inner_text(), (variant, path)
        ctx.close()
    # no price in /api/me (older server): the $19.99 default stays
    ctx, page = new_page(browser, "creator-approved")
    me = me_body("creator-approved")
    del me["price"]
    route_me(page, me)
    open_page(page, "/seller/activate")
    page.wait_for_function("document.getElementById('disclosure').textContent.indexOf('$19.99') !== -1")
    ctx.close()


def test_activate_trial_end_date_and_no_founding_number(browser):
    ctx, page = new_page(browser, "creator-approved")
    me = me_body("creator-approved")
    me["creator"]["founding_number"] = None
    me["billing"]["trial_days"] = 30
    me["billing"]["trial_ends_at"] = "2099-02-01T10:00:00.000Z"
    route_me(page, me)
    open_page(page, "/seller/activate")
    assert page.locator("#founding").count() == 0
    assert "Founding" not in page.locator("main").inner_text()
    assert "Feb 1, 2099" in page.locator("#trial").inner_text()
    assert "30-day free trial" in page.locator("#trial").inner_text()
    ctx.close()


def test_activate_checkout_posts_without_body_and_goes_to_stripe(browser):
    ctx, page = new_page(browser, "creator-approved")
    stripe_stub(page)
    open_page(page, "/seller/activate")
    with page.expect_request(lambda r: r.url.endswith("/api/billing/checkout")) as req:
        page.locator("#checkout").click()
    assert req.value.method == "POST"
    assert not req.value.post_data
    page.wait_for_url("https://checkout.stripe.com/c/pay/cs_test_kinlo_mock")
    ctx.close()


@pytest.mark.parametrize("status,code,text", [
    (409, "already_subscribed", "already have a subscription"),
    (409, "invalid_state", "can’t start a subscription"),
    (403, "not_a_creator", "couldn’t find a creator profile"),
    (429, "rate_limited", "Too many attempts"),
])
def test_activate_checkout_errors_are_shown(browser, status, code, text):
    ctx, page = new_page(browser, "creator-approved")
    route_json(page, "**/api/billing/checkout", {"error": code}, status)
    open_page(page, "/seller/activate")
    page.locator("#checkout").click()
    page.locator("#error").get_by_text(text, exact=False).wait_for()
    assert page.url == BASE_URL + "/seller/activate"
    assert page.locator("#checkout").is_enabled()
    ctx.close()


def test_activate_already_subscribed_moves_to_new_home(browser):
    ctx, page = new_page(browser, "creator-approved")
    calls = {"n": 0}

    def me(route):
        calls["n"] += 1
        fulfill_json(route, me_body("creator-approved" if calls["n"] == 1 else "creator-trialing"))
    page.route(re.compile(r".*/api/me(\?.*)?$"), me)
    route_json(page, "**/api/billing/checkout", {"error": "already_subscribed"}, 409)
    open_page(page, "/seller/activate")
    page.locator("#checkout").click()
    page.wait_for_url(BASE_URL + "/seller/dashboard")
    ctx.close()


def test_activate_hidden_payment_updates_card_through_portal(browser):
    ctx, page = new_page(browser, "creator-hidden_payment")
    stripe_stub(page)
    open_page(page, "/seller/activate")
    assert "Update card" == page.locator("#portal").inner_text()
    with page.expect_request(lambda r: r.url.endswith("/api/billing/portal")) as req:
        page.locator("#portal").click()
    assert req.value.method == "POST" and not req.value.post_data
    page.wait_for_url(re.compile(r"https://billing\.stripe\.com/.*"))
    ctx.close()


def test_activate_canceled_copy_has_no_free_trial(browser):
    ctx, page = new_page(browser, "creator-canceled")
    open_page(page, "/seller/activate")
    d = page.locator("#disclosure").inner_text()
    assert "charged today" in d and "renews automatically" in d
    assert page.locator("#checkout").inner_text() == "Subscribe again"
    ctx.close()


def test_activate_expired_approval_asks_to_apply_again(browser):
    ctx, page = new_page(browser, "creator-canceled")
    me = me_body("creator-canceled")
    me["creator"]["canceled_reason"] = "approval_expired"
    route_me(page, me)
    open_page(page, "/seller/activate")
    assert page.locator("#expired").is_visible()
    assert page.locator("#offer").is_hidden()
    assert page.get_by_role("link", name="Apply again").get_attribute("href") == "/seller/onboarding"
    ctx.close()


# ------------------------------------------------------------------ billing

def test_billing_trialing_shows_trial_end_and_portal(browser):
    ctx, page = new_page(browser, "creator-trialing")
    stripe_stub(page)
    open_page(page, "/seller/billing")
    assert "Mar 20, 2027" in page.locator("#trialEnd").inner_text()
    assert page.locator("#checkout").is_hidden()
    with page.expect_request(lambda r: r.url.endswith("/api/billing/portal")) as req:
        page.locator("#portal").click()
    assert req.value.method == "POST" and not req.value.post_data
    page.wait_for_url("https://billing.stripe.com/p/session/test_kinlo_mock")
    ctx.close()


def test_billing_past_due_warning(browser):
    ctx, page = new_page(browser, "creator-past_due")
    open_page(page, "/seller/billing")
    assert page.locator("#pastDue").is_visible()
    assert "Dec 21, 2026" in page.locator("#pastDueText").inner_text()
    assert page.locator("#portal").inner_text() == "Update card"
    ctx.close()


def test_billing_cancel_at_period_end_note(browser):
    ctx, page = new_page(browser, "creator-active")
    me = me_body("creator-active")
    me["billing"]["cancel_at_period_end"] = True
    me["billing"]["current_period_end"] = None     # no period end known: the old wording
    route_me(page, me)
    open_page(page, "/seller/billing")
    assert "You cancelled" in page.locator("#note").inner_text()
    assert "ends at the end" in page.locator("#nextRenewal").inner_text()
    ctx.close()


@pytest.mark.parametrize("variant", ["creator-approved", "creator-canceled", "creator-hidden_payment"])
def test_billing_not_subscribed_starts_checkout(browser, variant):
    ctx, page = new_page(browser, variant)
    stripe_stub(page)
    open_page(page, "/seller/billing")
    assert page.locator("#checkout").is_visible()
    with page.expect_request(lambda r: r.url.endswith("/api/billing/checkout")) as req:
        page.locator("#checkout").click()
    assert req.value.method == "POST" and not req.value.post_data
    page.wait_for_url(re.compile(r"https://checkout\.stripe\.com/.*"))
    ctx.close()


def test_billing_portal_no_account_error(browser):
    ctx, page = new_page(browser, "creator-trialing")
    route_json(page, "**/api/billing/portal", {"error": "no_billing_account"}, 409)
    open_page(page, "/seller/billing")
    page.locator("#portal").click()
    page.locator("#error").get_by_text("no billing account yet").wait_for()
    ctx.close()


def test_billing_checkout_done_polls_until_trialing(browser):
    ctx, page = new_page(browser, "creator-approved", init="window.__kinloPollMs = 150;")
    calls = {"n": 0}

    def me(route):
        calls["n"] += 1
        fulfill_json(route, me_body("creator-approved" if calls["n"] < 4 else "creator-trialing"))
    page.route(re.compile(r".*/api/me(\?.*)?$"), me)
    open_page(page, "/billing?checkout=done")
    assert "Payment set up — finishing…" in page.locator("#checkoutText").inner_text()
    page.locator("#checkoutBanner.is-success").wait_for(timeout=5000)
    assert "free trial is running" in page.locator("#checkoutText").inner_text()
    assert calls["n"] >= 4
    assert page.locator("#statusPill").inner_text() == "Free trial"
    assert page.url == BASE_URL + "/billing"
    ctx.close()


def test_billing_checkout_done_gives_up_after_the_limit(browser):
    ctx, page = new_page(browser, "creator-approved", init="window.__kinloPollMs = 100; window.__kinloPollMaxMs = 600;")
    open_page(page, "/billing?checkout=done")
    page.locator("#checkoutBanner.is-warning").wait_for(timeout=5000)
    assert "still confirming" in page.locator("#checkoutText").inner_text()
    assert page.locator("#checkoutRefresh").is_visible()
    ctx.close()


def test_billing_checkout_done_default_timing_is_2s_for_30s(browser):
    src = open(os.path.join(ROOT, "seller", "billing.html")).read()
    assert "window.__kinloPollMs || 2000" in src and "window.__kinloPollMaxMs || 30000" in src


def test_billing_checkout_cancelled_banner(browser):
    ctx, page = new_page(browser, "creator-approved")
    open_page(page, "/billing?checkout=cancelled")
    assert "Nothing was charged" in page.locator("#checkoutText").inner_text()
    ctx.close()


# ------------------------------------------------------------------ dashboard

def inbox_router(page, totals=None, items=None, fail=False):
    seen = []
    base = load_mock("GET", "api__inquiries")["body"]

    def handler(route):
        url = route.request.url
        if "/api/inquiries/" in url:
            return route.fallback()
        seen.append(url)
        if fail:
            return fulfill_json(route, {"error": "server_error"}, 500)
        m = re.search(r"status=(\w+)", url)
        body = dict(base)
        if items is not None:
            body["items"] = items
            body["total"] = len(items)
        if m and totals is not None:
            body["total"] = totals[m.group(1)]
        fulfill_json(route, body)
    page.route(re.compile(r".*/api/inquiries(\?.*)?$"), handler)
    return seen


def test_dashboard_counts_latest_and_waiting_marker(browser):
    ctx, page = new_page(browser, "creator-trialing")
    seen = inbox_router(page, totals={"new": 2, "replied": 7, "closed": 1, "blocked": 0})
    open_page(page, "/seller/dashboard")
    page.wait_for_function("document.querySelector('[data-count=\"replied\"]').textContent === '7'")
    assert [page.locator(f'[data-count="{s}"]').inner_text() for s in ["new", "replied", "closed", "blocked"]] == ["2", "7", "1", "0"]
    rows = page.locator("#latest .seller-inbox > li")
    rows.first.wait_for()
    assert rows.count() == 5
    assert rows.nth(0).locator(".seller-waiting").count() == 1
    assert rows.nth(2).locator(".seller-waiting").count() == 0   # last message is mine
    assert rows.nth(0).locator("a").get_attribute("href") == f"/seller/messages/{THREAD_ID}"
    assert any("as=creator" in u and "status=new" in u for u in seen)
    assert any("as=creator" in u and "status=" not in u for u in seen)
    ctx.close()


def test_dashboard_trial_countdown(browser):
    ctx, page = new_page(browser, "creator-trialing")
    open_page(page, "/seller/dashboard")
    assert page.locator("#trialCard").is_visible()
    assert re.match(r"^\d+ days? left$", page.locator("#trialDays").inner_text())
    assert "Mar 20, 2027" in page.locator("#trialNote").inner_text()
    assert "Vacation" not in page.content()
    ctx.close()


@pytest.mark.parametrize("variant,pill", [("creator-trialing", "Free trial"), ("creator-active", "Active"),
                                          ("creator-past_due", "Payment failed"), ("creator-hidden_admin", "Hidden by Kinlo")])
def test_dashboard_status_badge(browser, variant, pill):
    ctx, page = new_page(browser, variant)
    open_page(page, "/seller/dashboard")
    assert page.locator("#statusPill").inner_text() == pill
    assert page.locator("#pastDue").is_visible() == (variant == "creator-past_due")
    assert page.locator("#hiddenAdmin").is_visible() == (variant == "creator-hidden_admin")
    assert page.locator("#trialCard").is_visible() == (variant == "creator-trialing")
    assert page.locator("#viewProfile").is_visible() == (variant != "creator-hidden_admin")
    ctx.close()


def test_dashboard_past_due_update_card_opens_portal(browser):
    ctx, page = new_page(browser, "creator-past_due")
    stripe_stub(page)
    open_page(page, "/seller/dashboard")
    with page.expect_request(lambda r: r.url.endswith("/api/billing/portal") and r.method == "POST"):
        page.locator("#updateCard").click()
    page.wait_for_url(re.compile(r"https://billing\.stripe\.com/.*"))
    ctx.close()


def test_dashboard_needs_review_and_cancelling(browser):
    ctx, page = new_page(browser, "creator-active")
    me = me_body("creator-active")
    me["creator"]["needs_review"] = True
    me["billing"]["cancel_at_period_end"] = True
    route_me(page, me)
    open_page(page, "/seller/dashboard")
    assert page.locator("#needsReview").is_visible()
    assert page.locator("#cancelling").is_visible()
    ctx.close()


def test_dashboard_empty_and_error_states(browser):
    ctx, page = new_page(browser, "creator-trialing")
    inbox_router(page, items=[], totals={"new": 0, "replied": 0, "closed": 0, "blocked": 0})
    open_page(page, "/seller/dashboard")
    page.get_by_text("No inquiries yet").wait_for()
    ctx.close()
    ctx, page = new_page(browser, "creator-trialing")
    inbox_router(page, fail=True)
    open_page(page, "/seller/dashboard")
    page.locator("#latest .app-error").wait_for()
    page.locator("#statsError").get_by_text("Some counts didn’t load").wait_for()
    assert page.locator("#latest button").inner_text() == "Try again"
    ctx.close()


# ------------------------------------------------------------------ storefront editor

def editor(browser, variant="creator-trialing"):
    ctx, page = new_page(browser, variant)
    open_page(page, "/seller/storefront-editor")
    page.locator("#editor").wait_for()
    page.wait_for_function("document.getElementById('f_display_name').value === 'Maya Lin'")
    return ctx, page


def capture(page, pattern, method, body, status=200):
    got = []

    def handler(route):
        if route.request.method != method:
            return route.fallback()
        got.append(route.request)
        fulfill_json(route, body, status)
    page.route(pattern, handler)
    return got


def test_editor_loads_every_section(browser):
    ctx, page = editor(browser)
    assert page.locator("#f_headline").input_value() == "Documentary-style wedding films"
    assert page.locator("#f_starting_price_cents").input_value() == "1500"
    assert page.locator("#f_category_slug").input_value() == "film"
    assert page.locator("#tagChips .seller-chip").count() == 3
    assert page.locator("#f_contact_email").input_value() == "maya@example.com"
    statuses = page.locator("#media [data-status]").evaluate_all("els => els.map(e => e.dataset.status)")
    assert statuses == ["approved", "pending", "approved", "removed"]
    assert page.locator("#services [data-service-id]").count() == 2
    assert page.locator("#claims li").count() == 2
    assert page.locator("#reviewNotice").is_visible()     # approved before: big edits go back to review
    assert page.locator("#saveBar").is_hidden()
    ctx.close()


def test_editor_applied_has_no_review_notice_and_empty_lists(browser):
    ctx, page = editor(browser, "creator-applied")
    assert page.locator("#reviewNotice").is_hidden()
    assert "No photos or videos yet" in page.locator("#media").inner_text()
    assert "No services yet" in page.locator("#services").inner_text()
    ctx.close()


def test_editor_patch_sends_only_changed_fields(browser):
    ctx, page = editor(browser)
    got = capture(page, re.compile(r".*/api/creator$"), "PATCH", {"ok": True})
    page.fill("#f_headline", "  Wedding films that feel real  ")
    page.fill("#f_tag_input", "Super  8")
    page.keyboard.press("Enter")
    page.fill("#f_region", "")
    page.fill("#f_starting_price_cents", "1,250.50")
    page.check("#f_works_remote")
    assert page.locator("#saveBar").is_visible()
    assert page.evaluate("window.__storefrontDirty()") is True
    page.locator("#saveProfile").click()
    page.wait_for_function("document.getElementById('saveBar').hidden")
    assert len(got) == 1
    assert json.loads(got[0].post_data) == {
        "headline": "Wedding films that feel real",
        "region": None,
        "works_remote": True,
        "starting_price_cents": 125050,
        "tags": ["Drone", "Weddings", "Sony FX3", "Super 8"],
    }
    assert page.locator("#needsReview").is_visible()
    assert page.evaluate("window.__storefrontDirty()") is False
    ctx.close()


def test_editor_unchanged_value_is_not_dirty(browser):
    ctx, page = editor(browser)
    page.fill("#f_city", "Dallas")
    assert page.locator("#saveBar").is_visible()
    page.fill("#f_city", "Austin")
    assert page.locator("#saveBar").is_hidden()
    ctx.close()


@pytest.mark.parametrize("field,value,msg", [
    ("#f_instagram_url", "https://twitter.com/maya", "instagram.com"),
    ("#f_instagram_url", "http://instagram.com/maya", "https://"),
    ("#f_youtube_url", "https://youtube.com/", "home page"),
    ("#f_vimeo_url", "https://vimeo.com:8080/maya", "port"),
    ("#f_website_url", "notalink", "full link"),
    ("#f_portfolio_url", "", "Add a link"),
    ("#f_display_name", "M", "at least 2"),
    ("#f_city", " ", "Enter your city"),
    ("#f_contact_email", "maya@", "valid email"),
    ("#f_starting_price_cents", "12.345", "price in dollars"),
])
def test_editor_client_validation_blocks_bad_values(browser, field, value, msg):
    ctx, page = editor(browser)
    got = capture(page, re.compile(r".*/api/creator$"), "PATCH", {"ok": True})
    page.fill(field, value)
    page.locator("#saveProfile").click()
    page.locator(f"[data-field='{field[3:]}'] [data-error]").get_by_text(msg, exact=False).wait_for()
    assert got == []
    ctx.close()


def test_editor_tag_rules(browser):
    ctx, page = editor(browser)
    page.fill("#f_tag_input", "x")
    page.keyboard.press("Enter")
    page.locator("[data-field='tags'] [data-error]").get_by_text("2–40 characters", exact=False).wait_for()
    page.fill("#f_tag_input", "drone")
    page.keyboard.press("Enter")
    page.locator("[data-field='tags'] [data-error]").get_by_text("already have", exact=False).wait_for()
    for i in range(12):
        page.fill("#f_tag_input", f"Tag {i:02d}")
        page.keyboard.press("Enter")
    assert page.locator("#tagChips .seller-chip").count() == 15
    assert page.locator("#addTag").is_disabled()
    page.locator("#tagChips .seller-chip button").first.click()
    assert page.locator("#tagChips .seller-chip").count() == 14
    ctx.close()


def test_editor_server_field_errors_are_marked(browser):
    ctx, page = editor(browser)
    capture(page, re.compile(r".*/api/creator$"), "PATCH", {"error": "invalid_input", "fields": ["portfolio_url"]}, 400)
    page.fill("#f_portfolio_url", "https://example.com/new")
    page.locator("#saveProfile").click()
    page.locator("[data-field='portfolio_url'].has-error").wait_for()
    assert "weren’t accepted" in page.locator("#profileError").inner_text()
    ctx.close()


def upload_routes(page, storage_path="7f3c2a10-5b1e-4c7d-9a8e-2d4f6b8c0e11/7f7e.webp"):
    log = {"upload_url": [], "put": [], "media": [], "patch": []}
    signed = "https://storage.example.test/object/upload/sign/media/x.webp?token=t"

    def upload_url(route):
        log["upload_url"].append(json.loads(route.request.post_data))
        fulfill_json(route, {"signed_url": signed, "token": "t", "storage_path": storage_path, "method": "PUT",
                             "headers": {"content-type": "image/webp"}, "max_bytes": 8388608, "expires_in": 7200})

    def put(route):
        log["put"].append({"method": route.request.method, "headers": route.request.headers,
                           "size": len(route.request.post_data_buffer or b"")})
        route.fulfill(status=200, content_type="application/json", body="{}",
                      headers={"access-control-allow-origin": "*"})

    def media(route):
        if route.request.method != "POST":
            return route.fallback()
        log["media"].append(json.loads(route.request.post_data))
        fulfill_json(route, {"ok": True, "id": "new-media", "status": "pending"}, 201)

    def patch(route):
        if route.request.method != "PATCH":
            return route.fallback()
        log["patch"].append(json.loads(route.request.post_data))
        fulfill_json(route, {"ok": True})
    page.route("**/api/creator/media/upload-url", upload_url)
    page.route("https://storage.example.test/**", put)
    page.route(re.compile(r".*/api/creator/media$"), media)
    page.route(re.compile(r".*/api/creator$"), patch)
    return log


WEBP = b"RIFF" + b"\x38\x00\x00\x00" + b"WEBP" + b"\x00" * 52   # 64 bytes, a real WebP header


def test_editor_gallery_upload_flow(browser):
    ctx, page = editor(browser)
    log = upload_routes(page)
    page.set_input_files("#galleryFile", files=[{"name": "a.webp", "mimeType": "image/webp", "buffer": WEBP}])
    page.locator("#uploadStatus").get_by_text("1 photo added").wait_for()
    assert log["upload_url"] == [{"content_type": "image/webp", "size": len(WEBP)}]
    assert log["put"][0]["method"] == "PUT"
    assert log["put"][0]["headers"]["content-type"] == "image/webp"
    assert log["put"][0]["size"] == len(WEBP)
    assert log["media"] == [{"kind": "image", "storage_path": "7f3c2a10-5b1e-4c7d-9a8e-2d4f6b8c0e11/7f7e.webp"}]
    ctx.close()


APPROVED_IMG = "7f3c2a10-5b1e-4c7d-9a8e-2d4f6b8c0e11/b7e1.webp"


def test_editor_avatar_and_cover_come_from_approved_photos(browser):
    ctx, page = editor(browser)
    log = upload_routes(page)
    assert page.locator("#avatarFile").count() == 0 and page.locator("#coverFile").count() == 0
    assert "picked from your approved photos" in page.locator("#photosNote").inner_text()
    approved = page.locator('[data-media-id="8a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d"]')
    pending = page.locator('[data-media-id="9b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e"]')
    assert pending.locator("[data-use]").count() == 0          # only approved photos can be picked
    assert approved.locator('[data-used-as="avatar"]').inner_text() == "Profile photo"   # already the avatar
    assert approved.locator('[data-use="avatar"]').count() == 0
    approved.locator('[data-use="cover"]').click()
    page.wait_for_function("document.querySelectorAll('.app-toast.is-success').length > 0")
    assert log["patch"] == [{"cover_path": APPROVED_IMG}]
    assert log["media"] == [] and log["upload_url"] == []
    ctx.close()


def test_editor_image_not_approved_is_explained(browser):
    ctx, page = editor(browser)
    route_json(page, re.compile(r".*/api/creator$"), {"error": "image_not_approved"}, 409, method="PATCH")
    page.locator('[data-media-id="8a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d"] [data-use="cover"]').click()
    page.locator("#galleryError").get_by_text("Only your approved photos", exact=False).wait_for()
    ctx.close()


def test_editor_deleting_the_profile_photo_warns(browser):
    ctx, page = editor(browser)
    page.locator('[data-media-id="8a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d"] button', has_text="Delete").click()
    page.locator(".app-modal").get_by_text("also removes it from your profile", exact=False).wait_for()
    assert "profile photo" in page.locator(".app-modal").inner_text()
    page.locator(".app-modal .app-btn-secondary").click()
    page.locator('[data-media-id="9b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e"] button', has_text="Delete").click()
    assert "also removes it" not in page.locator(".app-modal").inner_text()
    ctx.close()


def test_editor_cover_remove_patches_null(browser):
    ctx, page = editor(browser)
    log = upload_routes(page)
    page.locator("#avatarRemove").click()
    confirm_modal(page)
    page.wait_for_function("document.querySelectorAll('.app-toast.is-success').length > 0")
    assert log["patch"] == [{"avatar_path": None}]
    ctx.close()


def test_editor_upload_rejects_wrong_type_and_size_before_asking(browser):
    ctx, page = editor(browser)
    log = upload_routes(page)
    page.set_input_files("#galleryFile", files=[{"name": "a.gif", "mimeType": "image/gif", "buffer": b"GIF89a"}])
    page.locator("#galleryError").get_by_text("JPEG, PNG or WebP").wait_for()
    page.set_input_files("#galleryFile", files=[{"name": "big.png", "mimeType": "image/png", "buffer": b"\x00" * (8 * 1024 * 1024 + 1)}])
    page.locator("#galleryError").get_by_text("8 MB or smaller").wait_for()
    assert log["upload_url"] == []
    ctx.close()


def test_editor_upload_failed_put_is_reported(browser):
    ctx, page = editor(browser)
    log = upload_routes(page)
    page.unroute("https://storage.example.test/**")
    page.route("https://storage.example.test/**", lambda r: r.fulfill(status=400, body="no",
                                                                     headers={"access-control-allow-origin": "*"}))
    page.set_input_files("#galleryFile", files=[{"name": "a.webp", "mimeType": "image/webp", "buffer": WEBP}])
    page.locator("#galleryError").get_by_text("didn’t finish", exact=False).wait_for()
    assert log["media"] == []
    ctx.close()


def test_editor_video_link(browser):
    ctx, page = editor(browser)
    log = upload_routes(page)
    page.fill("#videoUrl", "https://vimeo.com/")
    page.locator("#addVideo").click()
    page.locator("#videoError").get_by_text("home page", exact=False).wait_for()
    page.fill("#videoUrl", "https://www.youtube.com/watch?v=abc123")
    page.locator("#addVideo").click()
    page.wait_for_function("document.getElementById('videoUrl').value === ''")
    assert log["media"] == [{"kind": "video_link", "url": "https://www.youtube.com/watch?v=abc123"}]
    ctx.close()


def test_editor_delete_media(browser):
    ctx, page = editor(browser)
    got = capture(page, "**/api/creator/media/*", "DELETE", {"ok": True})
    page.locator("[data-media-id='9b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e'] button").click()
    confirm_modal(page)
    page.wait_for_function("!document.querySelector(\"[data-media-id='9b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e']\")")
    assert got[0].url.endswith("/api/creator/media/9b2c3d4e-5f6a-4b7c-9d8e-0f1a2b3c4d5e")
    ctx.close()


def test_editor_service_add_edit_delete(browser):
    ctx, page = editor(browser)
    posts = capture(page, re.compile(r".*/api/creator/services$"), "POST", {"ok": True, "id": "svc-new"}, 201)
    puts = capture(page, re.compile(r".*/api/creator/services/[^/]+$"), "PUT", {"ok": True})
    dels = capture(page, re.compile(r".*/api/creator/services/[^/]+$"), "DELETE", {"ok": True})

    page.locator("#addService").click()
    form = page.locator("form[data-mode='add']")
    form.locator("[name='title']").fill("x")
    form.locator("[data-save]").click()
    form.locator("[data-sfield='title'] [data-error]").get_by_text("at least 2").wait_for()
    assert posts == []
    form.locator("[name='kind']").select_option("class")
    form.locator("[name='title']").fill("Drone basics")
    form.locator("[name='description']").fill("Two hours in the park.")
    form.locator("[name='price']").fill("99.50")
    form.locator("[name='duration_minutes']").fill("120")
    form.locator("[name='group_size']").fill("6")
    form.locator("[name='skill_level']").select_option("beginner")
    form.locator("[name='format']").select_option("in_person")
    form.locator("[data-save]").click()
    page.locator("[data-service-id='svc-new']").wait_for()
    assert json.loads(posts[0].post_data) == {
        "kind": "class", "title": "Drone basics", "description": "Two hours in the park.", "price_cents": 9950,
        "price_on_request": False, "duration_minutes": 120, "group_size": 6, "skill_level": "beginner",
        "format": "in_person", "sort": 2}

    svc = "5e1a7c2b-0d3f-4a8e-9b6c-1f2e3d4c5b6a"
    page.locator(f"[data-service-id='{svc}'] [data-edit]").click()
    form = page.locator("form[data-mode='edit']")
    form.locator("[name='price']").fill("")
    form.locator("[name='price_on_request']").check()
    form.locator("[data-save]").click()
    page.wait_for_function("!document.querySelector(\"form[data-mode='edit']\")")
    assert puts[0].url.endswith("/api/creator/services/" + svc)
    assert json.loads(puts[0].post_data) == {
        "kind": "service", "title": "Wedding film", "description": "Full day, 2 cameras, 8-10 minute film.",
        "price_cents": None, "price_on_request": True, "duration_minutes": None, "group_size": None,
        "skill_level": None, "format": None, "sort": 0}

    page.locator(f"[data-service-id='{svc}'] [data-delete]").click()
    confirm_modal(page)
    page.wait_for_function(f"!document.querySelector(\"[data-service-id='{svc}']\")")
    assert dels[0].url.endswith("/api/creator/services/" + svc) and not dels[0].post_data
    ctx.close()


def test_editor_claim_add(browser):
    ctx, page = editor(browser)
    got = capture(page, "**/api/creator/claims", "POST", {"ok": True, "id": "k9", "verified": False}, 201)
    page.fill("#claimText", " Licensed pilot ")
    page.locator("#addClaim").click()
    page.locator("#claims").get_by_text("Licensed pilot").wait_for()
    assert json.loads(got[0].post_data) == {"claim": "Licensed pilot"}
    assert "Self-reported" in page.locator("#claims li").last.inner_text()
    ctx.close()


def test_editor_claim_delete(browser):
    ctx, page = editor(browser)
    first = page.locator("#claims li").first
    cid = first.get_attribute("data-claim-id")
    assert cid == "2e5f6a7b-8c9d-4e0f-8a1b-3c4d5e6f7a8b"
    dels = capture(page, re.compile(r".*/api/creator/claims/[^/]+$"), "DELETE", {"ok": True})
    first.locator("[data-delete-claim]").click()
    # cancel first: nothing sent
    page.locator(".app-modal .app-btn-secondary").last.click()
    page.wait_for_timeout(100)
    assert dels == []
    first.locator("[data-delete-claim]").click()
    confirm_modal(page)
    page.wait_for_function(f"!document.querySelector(\"[data-claim-id='{cid}']\")")
    assert dels[0].url.endswith("/api/creator/claims/" + cid) and not dels[0].post_data
    assert page.locator("#claims li").count() == 1
    assert page.errors == []
    ctx.close()


def test_editor_claim_delete_errors(browser):
    ctx, page = editor(browser)
    capture(page, re.compile(r".*/api/creator/claims/[^/]+$"), "DELETE", {"error": "rate_limited"}, 429)
    page.locator("#claims li").first.locator("[data-delete-claim]").click()
    confirm_modal(page)
    page.locator(".app-toast.is-error").wait_for()
    assert page.locator("#claims li").count() == 2  # still there; the button works again
    assert page.locator("#claims li").first.locator("[data-delete-claim]").is_enabled()
    ctx.close()
    # already gone on the server (another tab): dropped here too, no error toast
    ctx, page = editor(browser)
    capture(page, re.compile(r".*/api/creator/claims/[^/]+$"), "DELETE", {"error": "not_found"}, 404)
    page.locator("#claims li").first.locator("[data-delete-claim]").click()
    confirm_modal(page)
    page.wait_for_function("document.querySelectorAll('#claims li').length === 1")
    ctx.close()


# ------------------------------------------------------------------ reviews

def test_reviews_list_states_and_dispute(browser):
    ctx, page = new_page(browser, "creator-trialing")
    open_page(page, "/seller/reviews")
    page.locator("[data-review-id]").first.wait_for()
    assert page.locator("[data-review-id]").count() == 4
    assert page.locator("#summary").inner_text() == "3.5 out of 5 from 2 published reviews"
    statuses = page.locator("[data-review-id] [data-status]").evaluate_all("els => els.map(e => e.dataset.status)")
    assert statuses == ["published", "published", "pending", "rejected"]
    disputed = page.locator("[data-review-id='7e1a0000-0000-4000-8000-000000000002']")
    assert "Disputed: Kinlo is checking" in disputed.inner_text()
    assert "Your dispute: I never worked" in disputed.inner_text()
    assert disputed.locator("[data-dispute-btn]").count() == 0
    rejected = page.locator("[data-review-id='7e1a0000-0000-4000-8000-000000000004']")
    assert rejected.locator("b").count() == 0 and "<b>spam</b>" in rejected.inner_text()  # text, never HTML
    assert rejected.locator("[data-dispute-btn]").count() == 0
    assert "No written review." in page.locator("[data-review-id='7e1a0000-0000-4000-8000-000000000003']").inner_text()

    got = capture(page, re.compile(r".*/api/reviews/[^/]+/dispute$"), "POST", {"ok": True})
    page.locator("[data-review-id='7e1a0000-0000-4000-8000-000000000001'] [data-dispute-btn]").click()
    modal = page.locator('[data-modal="dispute"]')
    modal.locator(".app-btn-primary").click()
    assert "at least 5" in page.locator("#disputeError").inner_text()
    assert got == []
    page.fill("#disputeReason", "  This person never booked me.  ")
    with page.expect_response(re.compile(r".*/api/creator/reviews\?page=1$")):
        modal.locator(".app-btn-primary").click()
    assert got[0].url.endswith("/api/reviews/7e1a0000-0000-4000-8000-000000000001/dispute")
    assert json.loads(got[0].post_data) == {"reason": "This person never booked me."}
    page.locator(".app-toast.is-success").wait_for()
    assert page.errors == []
    ctx.close()


def test_reviews_dispute_refused_and_error(browser):
    ctx, page = new_page(browser, "creator-trialing")
    capture(page, re.compile(r".*/api/reviews/[^/]+/dispute$"), "POST", {"error": "not_found"}, 404)
    open_page(page, "/seller/reviews")
    page.locator("[data-dispute-btn]").first.click()
    page.fill("#disputeReason", "Not a real client")
    page.locator('[data-modal="dispute"] .app-btn-primary').click()
    page.locator(".app-toast.is-error").get_by_text("can’t be disputed").wait_for()
    assert page.locator('[data-modal="dispute"]').count() == 0
    ctx.close()
    ctx, page = new_page(browser, "creator-trialing")
    capture(page, re.compile(r".*/api/reviews/[^/]+/dispute$"), "POST", {"error": "rate_limited"}, 429)
    open_page(page, "/seller/reviews")
    page.locator("[data-dispute-btn]").first.click()
    page.fill("#disputeReason", "Not a real client")
    page.locator('[data-modal="dispute"] .app-btn-primary').click()
    page.locator("#disputeError").get_by_text("Too many").wait_for()
    assert page.locator('[data-modal="dispute"]').is_visible()
    ctx.close()


def test_reviews_empty_error_and_pages(browser):
    ctx, page = new_page(browser, "creator-trialing")
    page.route(re.compile(r".*/api/creator/reviews\?.*"), lambda r: r.continue_(headers={**r.request.headers, "x-mock": "empty"}))
    open_page(page, "/seller/reviews")
    page.get_by_text("No reviews yet").wait_for()
    assert page.locator("#summary").is_hidden()
    ctx.close()
    ctx, page = new_page(browser, "creator-trialing")
    page.route(re.compile(r".*/api/creator/reviews\?.*"), lambda r: r.continue_(headers={**r.request.headers, "x-mock": "error"}))
    open_page(page, "/seller/reviews")
    page.locator("#list [role=alert]").get_by_text("couldn’t load your reviews").wait_for()
    ctx.close()
    ctx, page = new_page(browser, "creator-trialing", width=390)
    page.route(re.compile(r".*/api/creator/reviews\?.*"), lambda r: r.continue_(headers={**r.request.headers, "x-mock": "paged"}))
    open_page(page, "/seller/reviews")
    page.locator("#pageInfo").get_by_text("Page 1 of 3").wait_for()
    with page.expect_request(re.compile(r".*/api/creator/reviews\?page=2$")):
        page.locator("#next").click()
    assert "page=2" in page.url
    assert no_overflow(page)
    ctx.close()


def test_editor_warns_before_leaving_with_unsaved_changes(browser):
    ctx, page = editor(browser)
    page.locator("#f_headline").click()
    page.keyboard.type(" more")
    page.close(run_before_unload=True)
    page.wait_for_timeout(300)
    assert "beforeunload" in page.dialogs
    ctx.close()


def test_editor_load_error(browser):
    ctx, page = new_page(browser, "creator-trialing")
    route_json(page, re.compile(r".*/api/creator$"), {"error": "server_error"}, 500, method="GET")
    open_page(page, "/seller/storefront-editor")
    page.get_by_text("We couldn’t load your storefront").wait_for()
    assert page.locator("#editor").is_hidden()
    ctx.close()


# ------------------------------------------------------------------ messages

def test_messages_list_tabs_and_waiting_marker(browser):
    ctx, page = new_page(browser, "creator-trialing")
    seen = inbox_router(page)
    open_page(page, "/seller/messages")
    rows = page.locator("#list .seller-inbox > li")
    rows.first.wait_for()
    assert rows.count() == 6
    assert rows.nth(0).locator(".seller-waiting").inner_text() == "Waiting for your reply"
    assert rows.nth(2).locator(".seller-waiting").count() == 0
    assert rows.nth(4).locator(".seller-waiting").count() == 0   # blocked
    page.get_by_role("tab", name="New").click()
    page.wait_for_function("location.search === '?status=new'")
    page.wait_for_timeout(200)
    assert "as=creator&status=new&page=1" in seen[-1]
    assert page.get_by_role("tab", name="New").get_attribute("aria-selected") == "true"
    ctx.close()


def test_messages_paging(browser):
    ctx, page = new_page(browser, "creator-trialing")
    seen = []
    base = load_mock("GET", "api__inquiries")["body"]

    def handler(route):
        seen.append(route.request.url)
        body = dict(base, total=45)
        fulfill_json(route, body)
    page.route(re.compile(r".*/api/inquiries(\?.*)?$"), handler)
    open_page(page, "/seller/messages")
    page.locator("#pager").wait_for()
    assert "Page 1 of 3" in page.locator("#pageInfo").inner_text()
    page.locator("#next").click()
    page.wait_for_function("location.search === '?page=2'")
    page.wait_for_timeout(200)
    assert seen[-1].endswith("page=2")
    ctx.close()


def test_messages_i_opens_thread(browser):
    ctx, page = new_page(browser, "creator-trialing")
    page.goto(BASE_URL + f"/seller/messages?i={THREAD_ID}")
    page.wait_for_url(BASE_URL + f"/seller/messages/{THREAD_ID}")
    ctx.close()


def test_messages_empty_and_error(browser):
    ctx, page = new_page(browser, "creator-trialing")
    inbox_router(page, items=[])
    open_page(page, "/seller/messages")
    page.get_by_text("No messages yet").wait_for()
    ctx.close()
    ctx, page = new_page(browser, "creator-trialing")
    inbox_router(page, fail=True)
    open_page(page, "/seller/messages")
    page.get_by_text("We couldn’t load your messages").wait_for()
    ctx.close()


# ------------------------------------------------------------------ thread

def thread_page(browser, variant="creator-trialing"):
    ctx, page = new_page(browser, variant)
    open_page(page, f"/seller/messages/{THREAD_ID}")
    page.locator("#threadView").wait_for()
    return ctx, page


def test_thread_brief_and_messages_oldest_first(browser):
    ctx, page = thread_page(browser)
    brief = page.locator("#brief").inner_text()
    for s in ["Jun 14, 2027", "Yes", "$500-$1,500", "40", "555-0100"]:
        assert s in brief
    bodies = page.locator("#messages .seller-msg .body").all_inner_texts()
    assert bodies[0].startswith("Hi! We are planning")
    assert page.locator("#messages .seller-msg").nth(1).get_attribute("class").endswith("is-me")
    assert page.locator("#earlierWrap").is_visible()
    ctx.close()


def test_thread_load_earlier_uses_before_cursor(browser):
    ctx, page = thread_page(browser)
    seen = []

    def handler(route):
        seen.append(route.request.url)
        fulfill_json(route, {**load_mock("GET", "api__inquiries__[id]")["body"],
                             "messages": [{"id": "old-1", "sender": "them", "body": "Earliest message", "created_at": "2026-12-21T10:00:00Z"}],
                             "has_more": False, "next_before": None})
    page.route(re.compile(r".*/api/inquiries/[^/]+\?.*before=.*"), handler)
    page.locator("#earlier").click()
    page.locator("#earlierWrap").wait_for(state="hidden")
    assert "before=a1000000-0000-4000-8000-000000000003" in seen[0]
    assert page.locator("#messages .seller-msg .body").first.inner_text() == "Earliest message"
    ctx.close()


def test_thread_reply_sends_body(browser):
    ctx, page = thread_page(browser)
    got = capture(page, "**/api/inquiries/*/messages", "POST", {"ok": True, "id": "m-new"}, 201)
    page.locator("#send").click()
    page.locator("#replyError").get_by_text("Write a message first").wait_for()
    assert got == []
    page.fill("#body", "  See you on the 14th!  ")
    page.locator("#send").click()
    page.locator("[data-id='m-new']").wait_for()
    assert got[0].url.endswith(f"/api/inquiries/{THREAD_ID}/messages")
    assert json.loads(got[0].post_data) == {"body": "See you on the 14th!"}
    assert page.locator("#body").input_value() == ""
    assert page.locator("#body").get_attribute("maxlength") == "4000"
    ctx.close()


def test_thread_reply_error_is_shown(browser):
    ctx, page = thread_page(browser)
    capture(page, "**/api/inquiries/*/messages", "POST", {"error": "rate_limited"}, 429)
    page.fill("#body", "Hello")
    page.locator("#send").click()
    page.locator("#replyError").get_by_text("sent a lot of messages in this conversation", exact=False).wait_for()
    ctx.close()


def test_thread_block_with_confirm(browser):
    ctx, page = thread_page(browser)
    got = capture(page, "**/api/inquiries/*/block", "POST", {"ok": True})
    page.locator("#block").click()
    page.locator(".app-modal").get_by_text("Block this sender?").wait_for()
    page.locator(".app-modal .app-btn-secondary").click()   # cancel first
    assert got == []
    page.locator("#block").click()
    confirm_modal(page)
    page.wait_for_function("document.getElementById('body').disabled")
    assert got[0].url.endswith(f"/api/inquiries/{THREAD_ID}/block") and not got[0].post_data
    assert page.locator("#statusPill").inner_text() == "Blocked"
    assert "You blocked this sender" in page.locator("#replyHint").inner_text()
    assert page.locator("#block").is_hidden()
    ctx.close()


def test_thread_cannot_reply_when_closed(browser):
    ctx, page = thread_page(browser, "creator-canceled")
    assert page.locator("#body").is_disabled()
    assert page.locator("#send").is_disabled()
    assert "closed" in page.locator("#replyHint").inner_text()
    ctx.close()


def test_thread_not_found(browser):
    ctx, page = new_page(browser, "creator-trialing")
    route_json(page, re.compile(r".*/api/inquiries/[^/?]+(\?.*)?$"), {"error": "not_found"}, 404)
    open_page(page, "/seller/messages/00000000-0000-4000-8000-000000000000")
    page.get_by_text("Conversation not found").wait_for()
    assert page.locator("#threadView").is_hidden()
    ctx.close()


# ------------------------------------------------------------------ account

def test_account_delete_needs_typed_confirmation(browser):
    ctx, page = new_page(browser, "creator-trialing")
    got = capture(page, "**/api/account", "DELETE", {"ok": True})
    open_page(page, "/seller/account")
    assert page.locator("#delete").is_disabled()
    page.fill("#confirmText", "delete")
    assert page.locator("#delete").is_disabled()
    page.fill("#confirmText", "DELETE")
    page.locator("#delete").click()
    confirm_modal(page)
    page.wait_for_url(BASE_URL + "/")
    assert got[0].method == "DELETE" and not got[0].post_data
    ctx.close()


def test_account_delete_error_keeps_you_here(browser):
    ctx, page = new_page(browser, "creator-trialing")
    capture(page, "**/api/account", "DELETE", {"error": "billing_unavailable"}, 502)
    open_page(page, "/seller/account")
    page.fill("#confirmText", "DELETE")
    page.locator("#delete").click()
    confirm_modal(page)
    page.locator("#deleteError").get_by_text("nothing was deleted", exact=False).wait_for()
    assert page.url == BASE_URL + "/seller/account"
    ctx.close()


def test_account_sign_out_and_billing_link(browser):
    ctx, page = new_page(browser, "creator-active")
    open_page(page, "/seller/account")
    assert page.locator("#billingLink").is_visible()
    with page.expect_request(lambda r: r.url.endswith("/api/auth/signout") and r.method == "POST"):
        page.locator("#signout").click()
    page.wait_for_url(re.compile(r".*/login$"))
    ctx.close()
    ctx, page = new_page(browser, "creator-applied")
    open_page(page, "/seller/account")
    assert page.locator("#billingLink").is_hidden()
    ctx.close()


# ------------------------------------------------------------------ creators contacting other creators

def client_inbox(page):
    """GET /api/inquiries?as=client answers with the client-shaped mock; ?as=creator with the creator one."""
    sent = load_mock("GET", "api__inquiries--client")["body"]
    received = load_mock("GET", "api__inquiries")["body"]
    seen = []

    def handler(route):
        url = route.request.url
        seen.append(url)
        fulfill_json(route, sent if "as=client" in url else received)
    page.route(re.compile(r".*/api/inquiries\?.*$"), handler)
    return seen


def client_thread(page, **over):
    body = dict(load_mock("GET", "api__inquiries__[id]--client")["body"], **over)
    route_json(page, re.compile(r".*/api/inquiries/[^/?]+(\?.*)?$"), body, method="GET")
    return body


@pytest.mark.parametrize("width", [1440, 390])
def test_messages_sent_tab_lists_inquiries_this_creator_sent(browser, width):
    ctx, page = new_page(browser, "creator-trialing", width=width)
    seen = client_inbox(page)
    open_page(page, "/seller/messages")
    page.locator("#list .seller-inbox > li").first.wait_for()
    assert "as=creator" in seen[-1]
    page.get_by_role("tab", name="Sent").click()
    page.wait_for_function("location.search === '?box=sent'")
    page.locator("#list .seller-inbox > li[data-sent]").first.wait_for()
    assert "as=client&page=1" in seen[-1]
    rows = page.locator("#list .seller-inbox > li")
    assert rows.count() == 3
    assert rows.nth(0).locator(".name").inner_text() == "To Maya Films"
    assert rows.nth(0).locator("a").get_attribute("href") == "/seller/messages/5b0c0000-0000-4000-8000-000000000001"
    assert "Inquiries you sent" in page.locator("#lead").inner_text()
    assert page.get_by_role("tab", name="Sent").get_attribute("aria-selected") == "true"
    assert no_overflow(page)
    assert page.errors == [], page.errors
    # the box is kept in the URL
    page.reload()
    page.locator("#list .seller-inbox > li[data-sent]").first.wait_for()
    ctx.close()


def test_messages_not_yet_live_creator_starts_on_sent(browser):
    ctx, page = new_page(browser, "creator-applied")
    seen = client_inbox(page)
    open_page(page, "/seller/messages")
    page.locator("#list .seller-inbox > li[data-sent]").first.wait_for()
    assert all("as=client" in u for u in seen), seen
    ctx.close()


@pytest.mark.parametrize("width", [1440, 390])
def test_thread_as_client_shows_client_controls_not_block(browser, width):
    ctx, page = new_page(browser, "creator-trialing", width=width)
    client_thread(page)
    open_page(page, "/seller/messages/5b0c0000-0000-4000-8000-000000000001")
    page.locator("#clientThread h1").wait_for()
    assert page.locator("#clientThread h1").inner_text() == "Maya Films"
    assert page.locator("#threadView").count() == 0       # the creator view (with Block) is gone
    assert page.get_by_role("button", name="Block this sender").count() == 0
    assert page.locator("#reportBtn").is_visible() and page.locator("#reportCreatorBtn").is_visible()
    assert page.locator("#replyForm").is_visible()
    assert page.locator("#backLink").get_attribute("href") == "/seller/messages?box=sent"
    assert page.locator("#sellerNav [aria-current=page]").inner_text() == "Messages"
    page.wait_for_timeout(150)
    assert no_overflow(page), f"overflow at {width}"
    assert page.errors == [], page.errors
    ctx.close()


def test_thread_as_client_reply_and_report(browser):
    ctx, page = new_page(browser, "creator-trialing")
    client_thread(page)
    sent = capture(page, "**/api/inquiries/*/messages", "POST", {"ok": True, "id": "m-new"}, 201)
    reports = capture(page, "**/api/reports", "POST", {"ok": True}, 201)
    open_page(page, "/seller/messages/5b0c0000-0000-4000-8000-000000000001")
    page.locator("#replyBody").fill("Following up on the date")
    page.locator("#sendBtn").click()
    page.get_by_text("Message sent.").wait_for()
    assert json.loads(sent[0].post_data) == {"body": "Following up on the date"}
    page.locator("#reportBtn").click()
    page.locator("#reportReason").fill("Spam links in replies")
    page.locator(".app-modal .app-btn-danger").click()
    page.get_by_text("Our team will look at your report").wait_for()
    assert json.loads(reports[0].post_data)["target_type"] == "inquiry"
    ctx.close()


def test_thread_as_client_review_card(browser):
    ctx, page = new_page(browser, "creator-active")
    client_thread(page, review={"already_reviewed": False, "status": None, "eligible_from": "2026-11-27T14:03:11Z",
                                "can_review_now": True, "reason": None})
    got = capture(page, "**/api/reviews", "POST", {"ok": True, "id": "r1"}, 201)
    open_page(page, "/seller/messages/5b0c0000-0000-4000-8000-000000000001")
    page.locator("#reviewForm").wait_for()
    page.locator("#reviewForm input[name=rating][value='5']").check()
    page.locator("#reviewBtn").click()
    page.locator("#reviewDone").wait_for()
    assert json.loads(got[0].post_data)["rating"] == 5
    ctx.close()


def test_thread_as_creator_still_has_block(browser):
    ctx, page = thread_page(browser)
    assert page.get_by_role("button", name="Block this sender").is_visible()
    assert page.locator("#clientThread").is_hidden()
    ctx.close()


@pytest.mark.parametrize("variant", ["creator-applied", "creator-approved", "creator-rejected"])
def test_thread_as_client_opens_for_creators_not_live_yet(browser, variant):
    ctx, page = new_page(browser, variant)
    client_thread(page)
    open_page(page, "/seller/messages/5b0c0000-0000-4000-8000-000000000001")
    page.locator("#clientThread h1").wait_for()
    assert page.url.endswith("/seller/messages/5b0c0000-0000-4000-8000-000000000001")
    ctx.close()


def test_inbox_link_lands_creator_on_their_sent_thread(browser):
    ctx, page = new_page(browser, "creator-applied")
    client_thread(page)
    page.goto(BASE_URL + "/inbox?i=5b0c0000-0000-4000-8000-000000000001")
    page.wait_for_url(BASE_URL + "/seller/messages/5b0c0000-0000-4000-8000-000000000001")
    page.locator("#clientThread h1").wait_for()
    ctx.close()


def test_checkout_mock_for_hidden_admin_is_invalid_state():
    assert load_mock("POST", "api__billing__checkout--creator-hidden_admin") == {"status": 409, "body": {"error": "invalid_state"}}


def test_thread_as_client_rate_limited_reply(browser):
    ctx, page = new_page(browser, "creator-trialing")
    client_thread(page)
    capture(page, "**/api/inquiries/*/messages", "POST", {"error": "rate_limited"}, 429)
    open_page(page, "/seller/messages/5b0c0000-0000-4000-8000-000000000001")
    page.locator("#replyBody").fill("One more thing")
    page.locator("#sendBtn").click()
    page.locator("#replyError").get_by_text("up to 30 messages an hour", exact=False).wait_for()
    ctx.close()
