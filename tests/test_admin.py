"""Admin pages (phase 3A): admin/mfa, queue, sellers, moderation, analytics, users.

Mock variants are picked per API path by adding an X-Mock header in a Playwright route handler, so /api/me can be
'admin' while one admin route answers e.g. 'mfa_required'. Every POST body the page sends is recorded and checked.
"""
import json
import os
from fnmatch import fnmatch
from urllib.parse import parse_qs, urlsplit

import pytest
from playwright.sync_api import expect, sync_playwright

BASE_URL = os.environ.get("KINLO_BASE_URL", "http://localhost:3000")

C1 = "0b6f1c3e-5a2d-4d8e-9a71-1f2e3d4c5b01"  # Maya Films (applied)
C5 = "0b6f1c3e-5a2d-4d8e-9a71-1f2e3d4c5b05"  # Clay & Co (live, edits waiting)
NEW_FACTOR = "9d1e4b2c-1a2b-4c3d-8e4f-5a6b7c8d9e0f"
VERIFIED_FACTOR = "3f9d1e2a-7b6c-4d5e-8f90-a1b2c3d4e5f6"
ADMIN = {"/api/me": "admin"}
PAGES = ["/admin/queue", "/admin/sellers", "/admin/moderation", "/admin/analytics", "/admin/users"]


@pytest.fixture(scope="module")
def browser():
    with sync_playwright() as p:
        b = p.chromium.launch()
        yield b
        b.close()


class Session:
    def __init__(self, page):
        self.page = page
        self.sent = []      # (method, path, json body)
        self.gets = []      # full GET urls under /api/
        self.errors = []    # uncaught page errors

    def posts(self, path=None):
        return [s for s in self.sent if path is None or s[1] == path]


def open_page(browser, path, mocks=None, width=1440, height=900):
    """mocks: {"<glob of path>" or "<METHOD> <glob>": variant}. Exact keys win, then the longest glob."""
    mocks = dict(ADMIN if mocks is None else mocks)
    ctx = browser.new_context(viewport={"width": width, "height": height})
    page = ctx.new_page()
    s = Session(page)
    page.on("pageerror", lambda e: s.errors.append(str(e)))
    page.route("https://fonts.googleapis.com/**", lambda r: r.abort())

    def pick(method, p):
        best, best_len = None, -1
        for key, variant in mocks.items():
            m, _, pat = key.partition(" ") if " " in key else ("", "", key)
            if m and m != method:
                continue
            if pat == p:
                return variant
            if fnmatch(p, pat) and len(pat) > best_len:
                best, best_len = variant, len(pat)
        return best

    def handler(route, request):
        p = urlsplit(request.url).path
        if request.method == "GET":
            s.gets.append(request.url)
        else:
            try:
                body = request.post_data_json
            except Exception:
                body = request.post_data
            s.sent.append((request.method, p, body))
        variant = pick(request.method, p)
        headers = dict(request.headers)
        if variant:
            headers["x-mock"] = variant
        route.continue_(headers=headers)

    page.route("**/api/**", handler)
    page.goto(BASE_URL + path)
    return s


def close(s):
    assert not s.errors, s.errors
    s.page.context.close()


def no_overflow(page):
    return page.evaluate("document.documentElement.scrollWidth <= window.innerWidth + 1")


# ------------------------------------------------------------------ guard

@pytest.mark.parametrize("path", PAGES + ["/admin/mfa"])
def test_signed_out_goes_to_login(browser, path):
    s = open_page(browser, path, mocks={})
    s.page.wait_for_url("**/login?redirect=*")
    assert parse_qs(urlsplit(s.page.url).query)["redirect"][0] == path
    close(s)


@pytest.mark.parametrize("who,home", [("client", "/seeker/dashboard"), ("creator-trialing", "/seller/dashboard")])
@pytest.mark.parametrize("path", PAGES)
def test_non_admin_is_sent_home(browser, path, who, home):
    s = open_page(browser, path, mocks={"/api/me": who})
    s.page.wait_for_url("**" + home)
    assert not any("/api/admin/" in u for u in s.gets)
    close(s)


@pytest.mark.parametrize("path,api", [
    ("/admin/queue", "/api/admin/applications"),
    ("/admin/sellers", "/api/admin/creators"),
    ("/admin/moderation", "/api/admin/moderation"),
    ("/admin/analytics", "/api/admin/analytics"),
])
def test_mfa_required_sends_to_mfa_page(browser, path, api):
    s = open_page(browser, path, mocks={"/api/me": "admin", api: "mfa_required"})
    s.page.wait_for_url("**/admin/mfa?redirect=*")
    assert parse_qs(urlsplit(s.page.url).query)["redirect"][0] == path
    close(s)


def test_admin_route_alias_serves_queue(browser):
    s = open_page(browser, "/admin")
    expect(s.page.locator("h1")).to_have_text("Review queue")
    close(s)


@pytest.mark.parametrize("path", PAGES + ["/admin/mfa"])
def test_sidebar_links_every_admin_page(browser, path):
    s = open_page(browser, path, mocks={"/api/me": "admin", "/api/auth/mfa": "aal2"})
    nav = s.page.locator("#adm-nav")
    expect(nav).to_be_visible()
    hrefs = nav.locator("a").evaluate_all("els => els.map(e => e.getAttribute('href'))")
    for want in ["/admin/queue", "/admin/sellers", "/admin/moderation", "/admin/analytics", "/admin/users", "/admin/mfa"]:
        assert want in hrefs
    expect(nav.get_by_role("button", name="Sign out")).to_be_visible()
    close(s)


def test_sidebar_sign_out(browser):
    s = open_page(browser, "/admin/analytics")
    s.page.locator("#adm-nav").get_by_role("button", name="Sign out").click()
    s.page.wait_for_url("**/login")
    assert ("POST", "/api/auth/signout", {}) in s.sent
    close(s)


# ------------------------------------------------------------------ queue

def test_queue_renders_list_and_detail(browser):
    s = open_page(browser, "/admin/queue")
    page = s.page
    expect(page.locator(".adm-item")).to_have_count(3)
    expect(page.locator("#count-applied")).to_have_text("3")
    expect(page.locator("#detail-name")).to_have_text("Maya Films")
    expect(page.locator("#dup-warning")).to_contain_text("Possible duplicate")
    expect(page.locator("#detail")).to_contain_text("maya@example.com")
    expect(page.locator("#detail")).to_contain_text("Wedding film")
    expect(page.locator("#detail")).to_contain_text("$1,500")
    expect(page.locator("#detail")).to_contain_text("Price on request")
    expect(page.locator("#detail")).to_contain_text("FAA Part 107")
    expect(page.locator("#detail")).to_contain_text("Portfolio link broken")
    expect(page.locator("#detail")).to_contain_text("Drone")
    expect(page.locator("#gallery img")).to_have_count(2)
    expect(page.locator("#detail a[href='https://vimeo.com/123456789']").first).to_be_visible()
    assert any(u.endswith("/api/admin/applications?view=applied") for u in s.gets)
    # keyboard: arrow down opens the next one
    page.locator(".adm-item").first.focus()
    page.keyboard.press("ArrowDown")
    expect(page.locator(".adm-item").nth(1)).to_have_attribute("aria-current", "true")
    close(s)


def test_queue_approve_sends_exact_body_and_shows_founding_number(browser):
    s = open_page(browser, "/admin/queue")
    page = s.page
    expect(page.locator("#detail-name")).to_have_text("Maya Films")
    page.locator("#btn-approve").click()
    expect(page.locator("#founding-result")).to_have_text("Founding number #17. ")
    path = "/api/admin/applications/" + C1
    assert s.posts(path) == [("POST", path, {"action": "approve", "seen_updated_at": "2026-12-23T10:11:12.123456+00:00"})]
    expect(page.locator(".adm-item")).to_have_count(2)
    expect(page.locator("#count-applied")).to_have_text("2")
    close(s)


def test_queue_approve_without_founding_spot(browser):
    s = open_page(browser, "/admin/queue", mocks={"/api/me": "admin", "POST /api/admin/applications/*": "no_founding"})
    s.page.locator("#btn-approve").click()
    expect(s.page.locator("#founding-result")).to_contain_text("all spots are taken")
    close(s)


def test_queue_approve_stale_reloads_detail(browser):
    s = open_page(browser, "/admin/queue", mocks={"/api/me": "admin", "POST /api/admin/applications/*": "stale"})
    page = s.page
    expect(page.locator("#detail-name")).to_have_text("Maya Films")
    before = len([u for u in s.gets if "/api/admin/applications/" in u])
    page.locator("#btn-approve").click()
    expect(page.locator("#detail")).to_contain_text("changed since you opened it")
    assert len([u for u in s.gets if "/api/admin/applications/" in u]) == before + 1
    expect(page.locator(".adm-item")).to_have_count(3)
    close(s)


def test_queue_reject_needs_reason_and_sends_exact_body(browser):
    s = open_page(browser, "/admin/queue")
    page = s.page
    expect(page.locator("#detail-name")).to_have_text("Maya Films")
    page.locator("#btn-reject").click()
    dialog = page.get_by_role("dialog")
    dialog.get_by_role("button", name="Reject").click()
    expect(dialog.locator("#reject-error")).to_contain_text("at least 3")
    assert s.posts() == []
    dialog.locator("#reject-reason").fill("  Portfolio link is broken  ")
    dialog.get_by_role("button", name="Reject").click()
    expect(dialog).to_have_count(0)
    path = "/api/admin/applications/" + C1
    assert s.posts(path) == [("POST", path, {"action": "reject", "reason": "Portfolio link is broken"})]
    expect(page.locator(".adm-item")).to_have_count(2)
    close(s)


def test_queue_already_handled_refreshes(browser):
    s = open_page(browser, "/admin/queue", mocks={"/api/me": "admin", "POST /api/admin/applications/*": "invalid_state"})
    s.page.locator("#btn-approve").click()
    expect(s.page.locator("#flash")).to_contain_text("already handled")
    close(s)


def test_queue_edits_tab_clear_review(browser):
    s = open_page(browser, "/admin/queue", mocks={"/api/me": "admin", "/api/admin/applications": "edits",
                                                   "GET /api/admin/applications/*": "edits"})
    page = s.page
    page.get_by_role("tab", name="Edits to review").click()
    expect(page.get_by_role("tab", name="Edits to review")).to_have_attribute("aria-selected", "true")
    expect(page.locator("#detail-name")).to_have_text("Clay & Co Pottery")
    assert any(u.endswith("/api/admin/applications?view=edits") for u in s.gets)
    expect(page.locator("#btn-approve")).to_have_count(0)
    page.locator("#btn-clear").click()
    path = "/api/admin/creators/" + C5
    expect(page.locator("#flash")).to_contain_text("edits as fine")
    assert s.posts(path) == [("POST", path, {"action": "clear_review"})]
    expect(page.get_by_text("No edits to review")).to_be_visible()
    close(s)


def test_queue_empty(browser):
    s = open_page(browser, "/admin/queue", mocks={"/api/me": "admin", "/api/admin/applications": "empty"})
    expect(s.page.get_by_text("No new applications")).to_be_visible()
    close(s)


def test_queue_list_error_shows_retry(browser):
    s = open_page(browser, "/admin/queue", mocks={"/api/me": "admin", "/api/admin/applications": "server_error"})
    expect(s.page.locator("#list-state [role=alert]")).to_contain_text("Something went wrong")
    expect(s.page.get_by_role("button", name="Try again")).to_be_visible()
    close(s)


def test_queue_opens_detail_by_id(browser):
    s = open_page(browser, "/admin/queue?id=" + C1)
    expect(s.page.locator("#detail-name")).to_have_text("Maya Films")
    assert any(u.endswith("/api/admin/applications/" + C1) for u in s.gets)
    close(s)


# ------------------------------------------------------------------ sellers

def test_sellers_table(browser):
    s = open_page(browser, "/admin/sellers")
    page = s.page
    expect(page.locator("#rows tr")).to_have_count(6)
    first = page.locator("#rows tr").first
    expect(first).to_contain_text("Clay & Co Pottery")
    expect(first).to_contain_text("Free trial")
    expect(first).to_contain_text("#12")
    expect(first.locator("a[href='/c/clay-and-co']")).to_be_visible()
    expect(page.locator("#rows")).to_contain_text("cancels at period end")
    expect(page.locator("#rows")).to_contain_text("Hidden · by admin")
    # the reason typed when hiding (from admin_log), only on the admin-hidden row
    hidden = page.locator("#rows tr[data-id='0b6f1c3e-5a2d-4d8e-9a71-1f2e3d4c5b08']")
    expect(hidden.locator(".adm-hide-note")).to_have_text("Reason: Copied photos from another studio (Dec 21, 2026)")
    expect(page.locator("#rows .adm-hide-note")).to_have_count(1)
    expect(page.locator("#pager-text")).to_have_text("Showing 1–6 of 6")
    close(s)


def test_sellers_hide_with_and_without_reason(browser):
    s = open_page(browser, "/admin/sellers")
    page = s.page
    path = "/api/admin/creators/" + C5
    row = page.locator(f"#rows tr[data-id='{C5}']")
    row.get_by_role("button", name="Hide").click()
    dialog = page.get_by_role("dialog")
    dialog.locator("#hide-reason").fill("Copied photos")
    dialog.get_by_role("button", name="Hide profile").click()
    expect(dialog).to_have_count(0)
    assert s.posts(path) == [("POST", path, {"action": "hide", "reason": "Copied photos"})]
    expect(page.locator(f"#rows tr[data-id='{C5}']")).to_be_visible()
    page.locator(f"#rows tr[data-id='{C5}']").get_by_role("button", name="Hide").click()
    page.get_by_role("dialog").get_by_role("button", name="Hide profile").click()
    expect(page.get_by_role("dialog")).to_have_count(0)
    assert s.posts(path)[1] == ("POST", path, {"action": "hide"})
    close(s)


def test_sellers_unhide(browser):
    s = open_page(browser, "/admin/sellers")
    page = s.page
    cid = "0b6f1c3e-5a2d-4d8e-9a71-1f2e3d4c5b08"
    page.locator(f"#rows tr[data-id='{cid}']").get_by_role("button", name="Unhide").click()
    page.get_by_role("dialog").get_by_role("button", name="Unhide").click()
    expect(page.get_by_text("Unhidden Echo Studio.")).to_be_visible()
    assert s.posts("/api/admin/creators/" + cid) == [("POST", "/api/admin/creators/" + cid, {"action": "unhide"})]
    close(s)


def test_sellers_action_error(browser):
    s = open_page(browser, "/admin/sellers", mocks={"/api/me": "admin", "POST /api/admin/creators/*": "invalid_state"})
    page = s.page
    page.locator(f"#rows tr[data-id='{C5}']").get_by_role("button", name="Hide").click()
    page.get_by_role("dialog").get_by_role("button", name="Hide profile").click()
    expect(page.locator(".app-toast.is-error")).to_contain_text("status changed")
    close(s)


def test_sellers_search_filter_and_pages(browser):
    s = open_page(browser, "/admin/sellers", mocks={"/api/me": "admin", "/api/admin/creators": "many"})
    page = s.page
    expect(page.locator("#pager-text")).to_have_text("Showing 1–6 of 120")
    page.locator("#f-q").fill("maya")
    page.locator("#filters button[type=submit]").click()
    page.wait_for_function("location.search.indexOf('q=maya') !== -1")
    assert any("q=maya" in u and "page=1" in u for u in s.gets)
    page.locator("#f-status").select_option("past_due")
    page.wait_for_function("location.search.indexOf('status=past_due') !== -1")
    assert any("q=maya" in u and "status=past_due" in u for u in s.gets)
    expect(page.locator("#next")).to_be_enabled()
    page.locator("#next").click()
    page.wait_for_function("location.search.indexOf('page=2') !== -1")
    assert any("page=2" in u for u in s.gets if "/api/admin/creators" in u)
    close(s)


def test_sellers_empty(browser):
    s = open_page(browser, "/admin/sellers", mocks={"/api/me": "admin", "/api/admin/creators": "empty"})
    expect(s.page.get_by_text("No creators yet")).to_be_visible()
    close(s)


# ------------------------------------------------------------------ moderation

def test_moderation_queues_and_actions(browser):
    s = open_page(browser, "/admin/moderation")
    page = s.page
    path = "/api/admin/moderation"
    expect(page.get_by_role("tab", name="Media 2")).to_have_attribute("aria-selected", "true")
    expect(page.locator(".adm-mod-item")).to_have_count(2)
    # the image and the creator's name come with the queue: no extra detail fetch
    expect(page.locator(".adm-mod-preview")).to_have_count(1)
    expect(page.locator(".adm-mod-preview")).to_be_visible()
    expect(page.locator(".adm-mod-item").first).to_contain_text("Maya Films")
    expect(page.locator(".adm-mod-item").first).to_contain_text("/maya-films")
    expect(page.locator(".adm-mod-item").first.get_by_role("link", name="Maya Films")).to_have_attribute("href", "/admin/queue?id=" + C1)
    assert not any("/api/admin/applications/" in u for u in s.gets)
    page.locator(".adm-mod-item").first.get_by_role("button", name="Approve").click()
    expect(page.locator(".adm-mod-item")).to_have_count(1)
    page.locator(".adm-mod-item").first.get_by_role("button", name="Remove").click()
    page.get_by_role("dialog").get_by_role("button", name="Remove").click()
    expect(page.get_by_text("All clear")).to_be_visible()

    page.get_by_role("tab", name="Reviews 2").click()
    expect(page.locator(".adm-mod-item").first).to_contain_text("Disputed by creator")
    page.locator(".adm-mod-item").first.get_by_role("button", name="Keep published").click()
    expect(page.locator(".adm-mod-item")).to_have_count(1)
    page.locator(".adm-mod-item").first.get_by_role("button", name="Reject").click()

    page.get_by_role("tab", name="Reports 1").click()
    expect(page.locator(".adm-mod-item").first.get_by_role("link", name="Clay & Co Pottery")).to_be_visible()
    page.locator(".adm-mod-item").first.get_by_role("button", name="Dismiss").click()
    expect(page.get_by_text("No open reports.")).to_be_visible()

    page.get_by_role("tab", name="Claims 1").click()
    page.locator(".adm-mod-item").first.get_by_role("button", name="Mark verified").click()
    expect(page.get_by_text("No claims waiting to be checked.")).to_be_visible()

    assert [b for (_, p, b) in s.posts(path)] == [
        {"type": "media", "id": "6d1a0000-0000-4000-8000-000000000001", "status": "approved"},
        {"type": "media", "id": "6d1a0000-0000-4000-8000-000000000009", "status": "removed"},
        {"type": "review", "id": "9e1a0000-0000-4000-8000-000000000001", "status": "published"},
        {"type": "review", "id": "9e1a0000-0000-4000-8000-000000000002", "status": "rejected"},
        {"type": "report", "id": "af1a0000-0000-4000-8000-000000000001", "status": "dismissed"},
        {"type": "claim", "id": "8c1a0000-0000-4000-8000-000000000001", "verified": True},
    ]
    close(s)


def test_moderation_report_actioned(browser):
    s = open_page(browser, "/admin/moderation?tab=reports")
    s.page.locator(".adm-mod-item").first.get_by_role("button", name="Dealt with").click()
    expect(s.page.get_by_text("No open reports.")).to_be_visible()
    assert s.posts("/api/admin/moderation")[0][2] == {"type": "report", "id": "af1a0000-0000-4000-8000-000000000001", "status": "actioned"}
    close(s)


def test_moderation_image_unavailable_and_unknown_report_creator(browser):
    s = open_page(browser, "/admin/moderation", mocks={"/api/me": "admin", "/api/admin/moderation": "no_image"})
    page = s.page
    expect(page.locator(".adm-mod-item").first).to_contain_text("This image is not available any more.")
    expect(page.locator(".adm-mod-preview")).to_have_count(0)
    page.get_by_role("tab", name="Reports 2").click()
    second = page.locator(".adm-mod-item").nth(1)
    expect(second).to_contain_text("Report about a message")
    expect(second).to_contain_text("5b0c0000-0000-4000-8000-0000000000aa")
    close(s)


def test_moderation_empty_and_error(browser):
    s = open_page(browser, "/admin/moderation", mocks={"/api/me": "admin", "/api/admin/moderation": "empty"})
    expect(s.page.get_by_text("All clear")).to_be_visible()
    expect(s.page.get_by_role("tab", name="Claims 0")).to_be_visible()
    close(s)
    s = open_page(browser, "/admin/moderation", mocks={"/api/me": "admin", "POST /api/admin/moderation": "not_found"})
    s.page.locator(".adm-mod-item").first.get_by_role("button", name="Approve").click()
    expect(s.page.locator(".app-toast.is-error")).to_contain_text("already handled")
    close(s)


# ------------------------------------------------------------------ analytics

def test_analytics(browser):
    s = open_page(browser, "/admin/analytics")
    page = s.page
    expect(page.locator("#c-founding")).to_contain_text("16 / 100")
    expect(page.locator("#c-founding")).to_contain_text("84 still open")
    expect(page.locator("#c-mrr")).to_contain_text("$79.96")
    expect(page.locator("#c-mrr")).to_contain_text("Estimate")
    expect(page.locator("#c-trials")).to_contain_text("2")
    expect(page.locator("#c-approved")).to_contain_text("1")
    expect(page.locator("#c-pastdue")).to_contain_text("1")
    expect(page.locator("#c-inq")).to_contain_text("18 in 7 days")
    expect(page.locator("#c-inq")).to_contain_text("51 in the last 30 days")
    expect(page.locator("#c-apps")).to_contain_text("5")
    expect(page.locator("#status-rows tr")).to_have_count(8)
    expect(page.locator("#status-rows")).to_contain_text("Canceled")
    expect(page.locator("#renewals-table tbody tr")).to_have_count(3)
    expect(page.locator("#renewals-table a[href='/c/clay-and-co']")).to_be_visible()
    close(s)


def test_analytics_empty_and_error(browser):
    s = open_page(browser, "/admin/analytics", mocks={"/api/me": "admin", "/api/admin/analytics": "empty"})
    expect(s.page.locator("#c-mrr")).to_contain_text("$0")
    expect(s.page.get_by_text("No free trials end in the next 14 days.")).to_be_visible()
    close(s)
    s = open_page(browser, "/admin/analytics", mocks={"/api/me": "admin", "/api/admin/analytics": "server_error"})
    expect(s.page.locator("#state [role=alert]")).to_contain_text("Something went wrong")
    close(s)


# ------------------------------------------------------------------ users

def test_users_reset_age_gate(browser):
    s = open_page(browser, "/admin/users")
    page = s.page
    page.locator("#u-submit").click()
    expect(page.locator("#u-email-error")).to_have_text("Enter a valid email address.")
    assert s.posts() == []
    page.locator("#u-email").fill("Sam@Example.com ")
    page.locator("#u-reason").fill("Sent ID, typed 2016 for 2006")
    page.locator("#u-submit").click()
    dialog = page.get_by_role("dialog")
    expect(dialog).to_contain_text("sam@example.com")
    dialog.get_by_role("button", name="Reset birth date").click()
    expect(page.locator("#result-banner")).to_contain_text("can enter their birth date again")
    assert s.posts("/api/admin/users") == [("POST", "/api/admin/users", {
        "action": "reset_age_gate", "email": "sam@example.com", "reason": "Sent ID, typed 2016 for 2006"})]
    close(s)


@pytest.mark.parametrize("variant,text", [
    ("not_found", "No Kinlo account uses that email"),
    ("limit_reached", "reset twice"),
    ("invalid_state", "was not stopped by the age check"),
])
def test_users_reset_errors(browser, variant, text):
    s = open_page(browser, "/admin/users", mocks={"/api/me": "admin", "/api/admin/users": variant})
    page = s.page
    page.locator("#u-email").fill("sam@example.com")
    page.locator("#u-reason").fill("Typed the wrong year")
    page.locator("#u-submit").click()
    page.get_by_role("dialog").get_by_role("button", name="Reset birth date").click()
    expect(page.locator("#result-banner")).to_contain_text(text)
    close(s)


def test_users_cancel_sends_nothing(browser):
    s = open_page(browser, "/admin/users")
    page = s.page
    page.locator("#u-email").fill("sam@example.com")
    page.locator("#u-reason").fill("Typed the wrong year")
    page.locator("#u-submit").click()
    page.get_by_role("dialog").get_by_role("button", name="Cancel").click()
    expect(page.get_by_role("dialog")).to_have_count(0)
    assert s.posts() == []
    close(s)


# ------------------------------------------------------------------ mfa

def test_mfa_enrol_and_verify_goes_to_redirect(browser):
    s = open_page(browser, "/admin/mfa?redirect=%2Fadmin%2Fsellers%3Fq%3Dmaya")
    page = s.page
    expect(page.locator("#mfa-qr")).to_be_visible()
    assert page.locator("#mfa-qr").get_attribute("src").startswith("data:image/svg+xml")
    expect(page.locator("#mfa-secret")).to_have_value("JBSWY3DPEHPK3PXP")
    assert ("POST", "/api/auth/mfa/enroll", None) in s.sent
    page.locator("#mfa-code").fill("12a3456")
    expect(page.locator("#mfa-code")).to_have_value("123456")
    page.get_by_role("button", name="Confirm").click()
    page.wait_for_url("**/admin/sellers?q=maya")
    assert s.posts("/api/auth/mfa/verify") == [("POST", "/api/auth/mfa/verify", {"factor_id": NEW_FACTOR, "code": "123456"})]
    close(s)


def test_mfa_enrolled_asks_code_only(browser):
    s = open_page(browser, "/admin/mfa", mocks={"/api/me": "admin", "/api/auth/mfa": "enrolled"})
    page = s.page
    expect(page.locator("#mfa-code")).to_be_visible()
    expect(page.locator("#mfa-qr")).to_have_count(0)
    page.locator("#mfa-code").fill("654321")
    page.get_by_role("button", name="Confirm").click()
    page.wait_for_url("**/admin/queue")
    assert s.posts("/api/auth/mfa/verify") == [("POST", "/api/auth/mfa/verify", {"factor_id": VERIFIED_FACTOR, "code": "654321"})]
    assert not s.posts("/api/auth/mfa/enroll")
    close(s)


@pytest.mark.parametrize("variant,text", [("invalid_code", "didn't match"), ("rate_limited", "Too many tries")])
def test_mfa_verify_errors(browser, variant, text):
    s = open_page(browser, "/admin/mfa", mocks={"/api/me": "admin", "/api/auth/mfa": "enrolled", "/api/auth/mfa/verify": variant})
    page = s.page
    page.locator("#mfa-code").fill("111111")
    page.get_by_role("button", name="Confirm").click()
    expect(page.locator("#mfa-error")).to_contain_text(text)
    assert "/admin/mfa" in page.url
    close(s)


def test_mfa_short_code_not_sent(browser):
    s = open_page(browser, "/admin/mfa", mocks={"/api/me": "admin", "/api/auth/mfa": "enrolled"})
    s.page.locator("#mfa-code").fill("123")
    s.page.get_by_role("button", name="Confirm").click()
    expect(s.page.locator("#mfa-error")).to_contain_text("6 digits")
    assert not s.posts("/api/auth/mfa/verify")
    close(s)


def test_mfa_already_enrolled_falls_back_to_code(browser):
    # enrol answers already_enrolled; the second status read then shows the verified factor
    s = open_page(browser, "/admin/mfa", mocks={"/api/me": "admin", "/api/auth/mfa/enroll": "already_enrolled"})
    s.page.wait_for_load_state("networkidle")   # the first load's API calls must not reach the counting handler
    s.page.unroute("**/api/**")
    seen = {"n": 0}

    def handler(route, request):
        p = urlsplit(request.url).path
        headers = dict(request.headers)
        if p == "/api/me":
            headers["x-mock"] = "admin"
        elif p == "/api/auth/mfa":
            seen["n"] += 1
            if seen["n"] > 1:
                headers["x-mock"] = "enrolled"
        elif p == "/api/auth/mfa/enroll":
            headers["x-mock"] = "already_enrolled"
        route.continue_(headers=headers)
    s.page.route("**/api/**", handler)
    s.page.reload()
    expect(s.page.locator("#mfa-code")).to_be_visible()
    expect(s.page.locator("#card")).to_contain_text("already set up")
    close(s)


def test_mfa_aal2_already_done(browser):
    s = open_page(browser, "/admin/mfa?redirect=%2Fadmin%2Fanalytics", mocks={"/api/me": "admin", "/api/auth/mfa": "aal2"})
    expect(s.page.locator("#mfa-continue")).to_have_attribute("href", "/admin/analytics")
    close(s)


@pytest.mark.parametrize("bad", ["https://evil.example/x", "//evil.example/x", "/\\evil.example", "javascript:alert(1)", "/admin/mfa"])
def test_mfa_redirect_only_same_site(browser, bad):
    from urllib.parse import quote
    s = open_page(browser, "/admin/mfa?redirect=" + quote(bad, safe=""), mocks={"/api/me": "admin", "/api/auth/mfa": "aal2"})
    expect(s.page.locator("#mfa-continue")).to_have_attribute("href", "/admin/queue")
    close(s)


def test_mfa_non_admin_sees_explanation(browser):
    s = open_page(browser, "/admin/mfa", mocks={"/api/me": "client"})
    page = s.page
    expect(page.locator("#not-admin")).to_be_visible()
    expect(page.locator("#not-admin")).to_contain_text("Only Kinlo admins need this")
    expect(page.locator("#adm-nav")).to_have_count(0)
    # enrol is admin-only on the server (403 forbidden), so nobody else is offered it
    expect(page.locator("#mfa-not-needed")).to_contain_text("only for Kinlo team accounts")
    expect(page.get_by_role("button", name="Set up an authenticator app")).to_have_count(0)
    expect(page.get_by_role("link", name="Back to my home")).to_have_attribute("href", "/seeker/dashboard")
    assert not s.posts("/api/auth/mfa/enroll")
    close(s)


def test_mfa_enrol_forbidden_shows_not_needed(browser):
    s = open_page(browser, "/admin/mfa", mocks={"/api/me": "admin", "/api/auth/mfa/enroll": "forbidden"})
    expect(s.page.locator("#mfa-not-needed")).to_be_visible()
    expect(s.page.locator("#mfa-qr")).to_have_count(0)
    close(s)


def test_mfa_setup_mentions_the_confirmation_email(browser):
    s = open_page(browser, "/admin/mfa")
    expect(s.page.locator("#mfa-email-note")).to_contain_text("we email you")
    close(s)


# ------------------------------------------------------------------ layout

@pytest.mark.parametrize("width", [1440, 390])
@pytest.mark.parametrize("path,mocks", [
    ("/admin/queue", ADMIN), ("/admin/sellers", ADMIN), ("/admin/moderation", ADMIN), ("/admin/analytics", ADMIN),
    ("/admin/users", ADMIN), ("/admin/mfa", ADMIN), ("/admin/mfa", {"/api/me": "admin", "/api/auth/mfa": "enrolled"}),
])
def test_no_horizontal_overflow(browser, path, mocks, width):
    s = open_page(browser, path, mocks=mocks, width=width, height=844 if width == 390 else 900)
    s.page.wait_for_function("document.documentElement.getAttribute('data-guard') === 'ok'")
    s.page.wait_for_timeout(300)
    assert no_overflow(s.page), path
    close(s)
