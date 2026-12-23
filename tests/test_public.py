"""Phase 3D: public pages (/, /explore, /c/<slug>, /pricing) against the dev_server mocks.

Mock variants come from the kinlo_mock cookie (one per page) and, where a test needs a second route in a
different state, from a page.route that adds ?mock=<variant> to that one API call. The Cloudflare Turnstile
script is replaced by a stub that hands out the token "tok-123".
"""
import json
import os
import re
from urllib.parse import urlsplit, parse_qs, unquote

import pytest
from playwright.sync_api import sync_playwright, expect

BASE_URL = os.environ.get("KINLO_BASE_URL", "http://localhost:3000")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

MAYA_ID = "11111111-1111-4111-8111-111111111111"
TURNSTILE_STUB = ("window.turnstile={render:function(c,o){c._o=o;return 1},"
                  "execute:function(c){var o=c._o;setTimeout(function(){o.callback('tok-123')},0)},reset:function(){}};")

CLIENT_ME = {
    "email_verified": True,
    "terms": {"current_version": "2026-12-23", "accepted": True},
    "adult_confirmed": True,
    "profile": {"display_name": "Priya Shah", "age_gate": "passed", "dob_required": False},
    "role": "client", "creator": None, "billing": None,
}


@pytest.fixture(scope="module")
def browser():
    with sync_playwright() as p:
        b = p.chromium.launch(channel="chrome", headless=True)
        yield b
        b.close()


class Page:
    """A page with the Turnstile stub, console-error capture and helpers for per-route mock variants."""

    def __init__(self, browser, width=1440, cookie=None, me=None):
        self.ctx = browser.new_context(viewport={"width": width, "height": 900})
        if cookie:
            self.ctx.add_cookies([{"name": "kinlo_mock", "value": cookie, "url": BASE_URL}])
        self.ctx.route("https://challenges.cloudflare.com/**",
                       lambda r: r.fulfill(status=200, content_type="text/javascript", body=TURNSTILE_STUB))
        self.page = self.ctx.new_page()
        self.errors = []
        self.requests = []
        self.page.on("console", self._console)
        self.page.on("pageerror", lambda e: self.errors.append(str(e)))
        self.page.on("request", lambda r: self.requests.append(r) if "/api/" in r.url else None)
        if me is not None:
            self.fulfil("**/api/me", 200, me)

    def _console(self, msg):
        if msg.type != "error":
            return
        url = (msg.location or {}).get("url", "")
        # A 4xx answer from our own API is an expected state (signed out, not found), not a page error.
        if msg.text.startswith("Failed to load resource") and "/api/" in url:
            return
        self.errors.append(msg.text + " @ " + url)

    def variant(self, pattern, name):
        def handler(route):
            u = route.request.url
            route.continue_(url=u + ("&" if "?" in u else "?") + "mock=" + name)
        self.page.route(pattern, handler)

    def fulfil(self, pattern, status, body, method=None):
        def handler(route):
            if method and route.request.method != method:
                return route.continue_()
            route.fulfill(status=status, content_type="application/json", body=json.dumps(body))
        self.page.route(pattern, handler)

    def goto(self, path):
        self.page.goto(BASE_URL + path, wait_until="networkidle")
        return self.page

    def api_calls(self, path, method="GET"):
        return [r for r in self.requests if urlsplit(r.url).path == path and r.method == method]

    def close(self):
        self.ctx.close()


@pytest.fixture
def make(browser):
    made = []

    def _make(**kw):
        p = Page(browser, **kw)
        made.append(p)
        return p
    yield _make
    for p in made:
        p.close()


def qs(req):
    return {k: v[0] for k, v in parse_qs(urlsplit(req.url).query).items()}


# ------------------------------------------------------------------ explore

def test_explore_renders_api_results(make):
    p = make()
    page = p.goto("/explore")
    cards = page.locator(".dir-card")
    expect(cards).to_have_count(3)
    names = cards.locator(".ws-name").all_inner_texts()
    assert names == ["Maya Films", "North Sky Aerial", "Clay and Kiln Studio"]
    assert "From $1,500" in cards.nth(0).inner_text()
    assert "Price on request" in cards.nth(2).inner_text()
    assert cards.nth(0).locator("a.ws-name-link").get_attribute("href") == "/c/maya-films"
    assert page.locator("#sampleBanner").is_hidden()
    assert page.locator("[data-sample]").count() == 0
    assert "3" in page.locator("#filterSummary").inner_text()
    assert page.locator("#loadMoreWrap").is_hidden()
    assert p.errors == []


def test_explore_category_tabs_match_backend_enum(make):
    src = open(os.path.join(ROOT, "nexus-backend/src/lib/schemas.ts")).read()
    enum = re.findall(r"'([a-z0-9]+)'", re.search(r"const CATEGORIES = \[([^\]]+)\]", src).group(1))
    page = make().goto("/explore")
    tabs = page.locator("#craftTabs .nx-disc-tab").evaluate_all("els => els.map(e => e.dataset.craft)")
    assert tabs[0] == "all"
    assert sorted(tabs[1:]) == sorted(enum)
    assert len(tabs[1:]) == len(enum)


def test_explore_filters_send_query_params(make):
    p = make()
    page = p.goto("/explore")
    page.locator('#craftTabs [data-craft="pottery"]').click()
    page.wait_for_load_state("networkidle")
    assert qs(p.api_calls("/api/creators")[-1]) == {"category": "pottery"}
    assert "category=pottery" in page.url

    page.fill("#exploreSearchInput", "maya")
    page.wait_for_timeout(450)
    page.fill("#cityFilter", "Austin")
    page.wait_for_timeout(550)
    page.select_option("#rateFilter", "25000-75000")
    with page.expect_request(lambda r: "remote=true" in r.url):
        page.select_option("#remoteFilter", "true")
    page.wait_for_load_state("networkidle")
    last = qs(p.api_calls("/api/creators")[-1])
    assert last == {"category": "pottery", "q": "maya", "city": "Austin", "min_price": "25000",
                    "max_price": "75000", "remote": "true"}

    page.locator("#resetFiltersBtn").click()
    page.wait_for_load_state("networkidle")
    assert qs(p.api_calls("/api/creators")[-1]) == {}
    page.locator('#gearChips .nx-gear-chip[data-gear="Drone"]').click()
    page.wait_for_load_state("networkidle")
    assert qs(p.api_calls("/api/creators")[-1]) == {"tag": "Drone"}
    assert p.errors == []


def test_explore_reads_filters_from_url(make):
    p = make()
    p.goto("/explore?category=aerial&q=sky&price=200000-")
    assert qs(p.api_calls("/api/creators")[0]) == {"category": "aerial", "q": "sky", "min_price": "200000"}
    assert p.page.locator('#craftTabs [data-craft="aerial"]').get_attribute("aria-selected") == "true"


def test_explore_load_more_requests_next_page(make):
    p = make(cookie="many")
    page = p.goto("/explore")
    expect(page.locator(".dir-card")).to_have_count(24)
    page.locator("#loadMoreBtn").click()
    page.wait_for_load_state("networkidle")
    assert qs(p.api_calls("/api/creators")[-1]) == {"page": "2"}
    expect(page.locator(".dir-card")).to_have_count(48)


def test_explore_empty_api_shows_labelled_samples_only(make):
    p = make(cookie="empty")
    page = p.goto("/explore")
    banner = page.locator("#sampleBanner")
    expect(banner).to_be_visible()
    assert "Sample profiles — real creators appear at launch" in banner.inner_text()
    cards = page.locator(".dir-card")
    assert cards.count() == page.evaluate("window.KINLO_CREATORS.length") > 0
    assert page.locator(".dir-card:not([data-sample])").count() == 0
    assert page.locator(".nx-filter-shell").is_hidden()
    # a sample cannot be contacted
    cards.first.locator('[data-act="inquire"]').click()
    modal = page.locator("#inquiryModal")
    expect(modal).to_contain_text("This is a sample profile")
    assert modal.locator("form").count() == 0
    assert p.api_calls("/api/inquiries", "POST") == []
    assert p.errors == []


def test_explore_filtered_empty_is_not_samples(make):
    p = make()
    page = p.goto("/explore")
    p.variant(re.compile(r"/api/creators\?"), "empty")
    page.fill("#exploreSearchInput", "nobody")
    expect(page.locator('.kp-state[data-state="empty"]')).to_be_visible()
    assert page.locator("#sampleBanner").is_hidden()
    assert page.locator("[data-sample]").count() == 0


def test_explore_error_state(make):
    p = make(cookie="error")
    page = p.goto("/explore")
    err = page.locator('.kp-state[data-state="error"]')
    expect(err).to_be_visible()
    assert "couldn't load creators" in err.inner_text()
    assert page.locator("#retryBtn").is_visible()
    assert page.locator(".dir-card").count() == 0


def test_explore_inquiry_modal_uses_the_signed_in_flow(make):
    p = make(me=CLIENT_ME)
    page = p.goto("/explore")
    page.locator(".dir-card").first.locator('[data-act="inquire"]').click()
    expect(page.locator("#inquiryForm")).to_be_visible()
    page.fill("#inqMessage", "We need a short film of our wedding in June, about 40 guests.")
    with page.expect_request(lambda r: r.url.endswith("/api/inquiries") and r.method == "POST") as req:
        page.locator("#inquirySubmitBtn").click()
    body = req.value.post_data_json
    assert body["creator_id"] == MAYA_ID and body["name"] == "Priya Shah"
    expect(page.locator("[data-kp-sent]")).to_contain_text("Sent — replies appear in your inbox")


# ------------------------------------------------------------------ creator profile

def test_creator_visible_profile(make):
    p = make()
    page = p.goto("/c/maya-films")
    assert page.locator(".cpx-title").inner_text().strip() == "Maya Films"
    assert page.title().startswith("Maya Films")
    for sec in ["#about", "#work", "#services", "#classes", "#credentials", "#booking", "#reviews"]:
        assert page.locator(sec).count() == 1, sec
    # no sections without backend data
    for sec in ["#experience", "#kit", "#how", "#faq"]:
        assert page.locator(sec).count() == 0, sec
    assert page.locator(".cpx-svc-row").count() == 2
    assert "Document checked by Kinlo" in page.locator("#credentials").inner_text()
    assert "Self-reported" in page.locator("#credentials").inner_text()
    assert "Clear plan, lovely film" in page.locator("#reviews").inner_text()
    hrefs = page.locator(".cpx-links a").evaluate_all("els => els.map(a => a.getAttribute('href'))")
    assert hrefs and "#" not in hrefs
    assert page.locator(".cpx-thumb").count() >= 3
    assert "Reviewed by a person" in page.locator(".cpx-status-line").inner_text()
    assert page.locator(".kp-sample-banner").count() == 0
    # more like this comes from the live search, without this creator
    more = page.locator("#cpxMore .cpx-mcard")
    assert "Maya Films" not in page.locator("#cpxMore").inner_text()
    assert more.count() == 2
    assert p.errors == []


def test_creator_without_optional_content_hides_sections(make):
    page = make().goto("/c/clay-and-kiln")
    assert page.locator(".cpx-title").inner_text().strip() == "Clay and Kiln Studio"
    for sec in ["#services", "#credentials", "#work"]:
        assert page.locator(sec).count() == 0, sec
    assert page.locator("#classes").count() == 1
    assert "Price on request" in page.locator(".cpx-card").inner_text()
    assert page.locator(".cpx-links").count() == 0
    assert page.locator(".kp-initials").first.is_visible()


@pytest.mark.parametrize("cookie", [None, "not_found"])
def test_creator_not_found(make, cookie):
    page = make(cookie=cookie).goto("/c/unknown-creator-xyz" if cookie is None else "/c/maya-films-x")
    assert "couldn't find that creator" in page.locator(".cpx-title").inner_text().lower()
    assert page.locator("#cpx").get_attribute("data-state") == "not_found"
    assert page.locator('meta[name="robots"]').get_attribute("content") == "noindex"
    page.locator(".cpx-missing a").click()
    page.wait_for_url("**/explore")


def test_creator_unavailable(make):
    page = make(cookie="unavailable").goto("/c/maya-films")
    assert "no longer available" in page.locator(".cpx-title").inner_text().lower()
    assert page.locator("#cpx").get_attribute("data-state") == "unavailable"


def test_creator_sample_only_before_launch(make):
    page = make(cookie="empty").goto("/c/marcus-vance")
    assert page.locator("#cpx").get_attribute("data-state") == "sample"
    assert "Sample profile — real creators appear at launch" in page.locator(".kp-sample-banner").inner_text()
    assert page.locator("#cpxReport").count() == 0 and page.locator("#cpxContact").count() == 0
    # once live creators exist, a sample slug is just not found
    page2 = make().goto("/c/marcus-vance")
    assert page2.locator("#cpx").get_attribute("data-state") == "not_found"


# ------------------------------------------------------------------ inquiry flow

def test_inquiry_signed_out_links_to_sign_in_and_restores_draft(make):
    p = make()
    page = p.goto("/c/maya-films")
    page.locator(".cpx-card [data-request]").click()
    modal = page.locator("#inquiryModal")
    expect(modal).to_contain_text("Sign in with a one-time email code to send this")
    expect(page.locator("#inquirySubmitBtn")).to_have_text("Sign in to send")
    assert page.locator("#inqBudget option:checked").text_content() == "Not sure yet"
    page.fill("#inqName", "Sam")
    page.fill("#inqMessage", "Can you film our small wedding on June 14 in Austin?")
    page.locator("#inquirySubmitBtn").click()
    page.wait_for_url("**/login?redirect=*")
    assert unquote(page.url.split("redirect=")[1]) == "/c/maya-films#inquire"
    assert p.api_calls("/api/inquiries", "POST") == []

    # back from sign-in (same tab, now signed in): the draft is restored
    p.fulfil("**/api/me", 200, CLIENT_ME)
    page.goto(BASE_URL + "/c/maya-films#inquire", wait_until="networkidle")
    expect(page.locator("#inquiryForm")).to_be_visible()
    assert page.locator("#inqMessage").input_value() == "Can you film our small wedding on June 14 in Austin?"
    assert page.locator("#inqName").input_value() == "Sam"
    expect(page.locator("#inquirySubmitBtn")).to_have_text("Send request")
    assert "#inquire" not in page.url


def test_inquiry_signed_in_exact_body_with_consent(make):
    me = dict(CLIENT_ME, adult_confirmed=False, terms={"current_version": "2026-12-23", "accepted": False})
    p = make(me=me)
    page = p.goto("/c/maya-films")
    page.locator('#services [data-service="Wedding film"]').click()
    assert page.locator("#inqMessage").input_value() == "Wedding film: "
    assert page.locator("#inqName").input_value() == "Priya Shah"
    expect(page.locator("#inqAdult")).to_be_visible()
    expect(page.locator("#inqTerms")).to_be_visible()
    page.fill("#inqMessage", "Wedding film: June 14 at the botanical garden, about 40 guests.")
    page.fill("#inqDate", "2027-06-14")
    page.check("#inqFlexible")
    page.fill("#inqPeople", "40")
    # boxes are required
    page.locator("#inquirySubmitBtn").click()
    expect(page.locator("#inquiryError")).to_contain_text("18 or older")
    assert p.api_calls("/api/inquiries", "POST") == []
    page.check("#inqAdult")
    page.check("#inqTerms")
    with page.expect_request(lambda r: r.url.endswith("/api/inquiries") and r.method == "POST") as req:
        page.locator("#inquirySubmitBtn").click()
    assert req.value.post_data_json == {
        "creator_id": MAYA_ID,
        "name": "Priya Shah",
        "message": "Wedding film: June 14 at the botanical garden, about 40 guests.",
        "event_date": "2027-06-14",
        "date_flexible": True,
        "budget": None,
        "people": 40,
        "phone": None,
        "confirm_adult": True,
        "terms_version": "2026-12-23",
        "turnstileToken": "tok-123",
    }
    sent = page.locator("[data-kp-sent]")
    expect(sent).to_contain_text("Sent — replies appear in your inbox")
    assert sent.locator("a").get_attribute("href") == "/seeker/messages?i=77777777-7777-4777-8777-777777777777"
    assert page.evaluate("sessionStorage.getItem('kinlo_inquiry_draft')") is None
    assert p.errors == []


def test_inquiry_signed_in_consented_sends_no_consent_fields(make):
    p = make(cookie="client")
    page = p.goto("/c/maya-films")
    page.locator(".cpx-card [data-request]").click()
    assert page.locator("#inqAdult").count() == 0 and page.locator("#inqTerms").count() == 0
    page.fill("#inqMessage", "Hello, are you free on the 14th of June next year?")
    page.select_option("#inqBudget", "$500 to $1,500")
    page.fill("#inqPhone", "555-0100")
    with page.expect_request(lambda r: r.url.endswith("/api/inquiries") and r.method == "POST") as req:
        page.locator("#inquirySubmitBtn").click()
    body = req.value.post_data_json
    assert "confirm_adult" not in body and "terms_version" not in body
    assert body["budget"] == "$500 to $1,500" and body["phone"] == "555-0100"
    assert body["event_date"] is None and body["people"] is None and body["date_flexible"] is False


def test_inquiry_from_a_creator_works_and_opens_the_creator_inbox(make):
    """Creators may contact other creators; the conversation lives in /seller/messages (Sent)."""
    p = make(cookie="creator-trialing")
    page = p.goto("/c/maya-films")
    page.locator(".cpx-card [data-request]").click()
    page.fill("#inqMessage", "Hi, I shoot stills and would like to team up on a June wedding.")
    with page.expect_request(lambda r: r.url.endswith("/api/inquiries") and r.method == "POST"):
        page.locator("#inquirySubmitBtn").click()
    sent = page.locator("[data-kp-sent]")
    expect(sent).to_contain_text("Sent")
    assert sent.locator("a").get_attribute("href") == "/seller/messages?i=77777777-7777-4777-8777-777777777777"
    assert p.errors == []


@pytest.mark.parametrize("code,expected,link", [
    ("adult_confirmation_required", "18 or older", None),
    ("age_gate_required", "date of birth", "/seeker/dashboard"),
    ("terms_required", "Terms of Service", None),
    ("rate_limited", "Too many attempts", None),
    ("bot_check_failed", "confirm you're a person", None),
    ("unauthenticated", "session has expired", "/login?redirect="),
])
def test_inquiry_errors_are_shown(make, code, expected, link):
    p = make(cookie="client")
    page = p.goto("/c/maya-films")
    p.variant("**/api/inquiries", code)
    page.locator(".cpx-card [data-request]").click()
    page.fill("#inqMessage", "Hello, are you free on the 14th of June next year?")
    page.locator("#inquirySubmitBtn").click()
    err = page.locator("#inquiryError")
    expect(err).to_contain_text(expected)
    assert page.locator("[data-kp-sent]").count() == 0
    if link:
        assert err.locator("a").get_attribute("href").startswith(link)
    if code == "adult_confirmation_required":
        expect(page.locator("#inqAdult")).to_be_visible()
    if code == "terms_required":
        expect(page.locator("#inqTerms")).to_be_visible()
    assert page.locator("#inquirySubmitBtn").is_enabled()


# ------------------------------------------------------------------ saves, report, contact

def test_save_signed_out_uses_this_device(make):
    p = make()
    page = p.goto("/explore")
    page.locator(".dir-card").first.locator('[data-act="save"]').click()
    expect(page.locator(".dir-card").first.locator('[data-act="save"]')).to_have_attribute("aria-pressed", "true")
    assert page.evaluate("JSON.parse(localStorage.getItem('nexus_shortlist_v1'))") == ["maya-films"]
    expect(page.locator("#shortlistBadgeCount")).to_have_text("1")
    assert p.api_calls("/api/saves", "POST") == []
    page.locator("#shortlistToggleBtn").click()
    expect(page.locator("#shortlistList")).to_contain_text("Maya Films")
    # the profile page knows it too
    page.goto(BASE_URL + "/c/maya-films", wait_until="networkidle")
    expect(page.locator("#cpxSave")).to_have_attribute("aria-pressed", "true")


def test_save_signed_in_posts_to_api(make):
    p = make(cookie="client")
    # GET /api/saves?ids_only=1: every saved id (the 30th save must still show as saved)
    others = ["33333333-3333-4333-8333-%012d" % i for i in range(29)]
    p.fulfil(re.compile(r"/api/saves\?ids_only=1$"), 200, {
        "total": 30, "ids": others + ["22222222-2222-4222-8222-222222222222"], "truncated": False}, method="GET")
    p.fulfil("**/api/saves", 200, {"ok": True, "saved": True}, method="POST")
    page = p.goto("/c/maya-films")
    save = page.locator("#cpxSave")
    expect(save).to_have_attribute("aria-pressed", "false")
    expect(page.locator("#shortlistBadgeCount")).to_have_text("30")
    with page.expect_request(lambda r: r.url.endswith("/api/saves") and r.method == "POST") as req:
        save.click()
    assert req.value.post_data_json == {"creator_id": MAYA_ID, "on": True}
    expect(save).to_have_attribute("aria-pressed", "true")
    expect(page.locator("#shortlistBadgeCount")).to_have_text("31")
    assert page.evaluate("localStorage.getItem('nexus_shortlist_v1')") is None
    # already-saved state comes from GET /api/saves?ids_only=1 (the last of 30 ids)
    page.goto(BASE_URL + "/c/north-sky-aerial", wait_until="networkidle")
    expect(page.locator("#cpxSave")).to_have_attribute("aria-pressed", "true")
    gets = [r.url for r in p.api_calls("/api/saves", "GET")]
    assert gets and all(u.endswith("/api/saves?ids_only=1") for u in gets), gets


def test_saved_hearts_fall_back_to_cards_from_an_older_server(make):
    p = make(cookie="client")
    p.fulfil(re.compile(r"/api/saves\?"), 200, {"total": 1, "page": 1, "page_size": 24, "items": [
        {"id": "22222222-2222-4222-8222-222222222222", "slug": "north-sky-aerial", "display_name": "North Sky Aerial", "available": True}]},
        method="GET")
    page = p.goto("/c/north-sky-aerial")
    expect(page.locator("#cpxSave")).to_have_attribute("aria-pressed", "true")
    expect(page.locator("#shortlistBadgeCount")).to_have_text("1")


def test_report_signed_out_prompts_sign_in(make):
    p = make()
    page = p.goto("/c/maya-films")
    page.locator("#cpxReport").click()
    box = page.locator('[data-kp="signin"]')
    expect(box).to_be_visible()
    assert box.locator("a").get_attribute("href") == "/login?redirect=%2Fc%2Fmaya-films"
    assert p.api_calls("/api/reports", "POST") == []


def test_report_signed_in_posts_report(make):
    p = make(cookie="client")
    p.fulfil("**/api/reports", 201, {"ok": True, "id": "88888888-8888-4888-8888-888888888888"})
    page = p.goto("/c/maya-films")
    page.locator("#cpxReport").click()
    page.fill("#kpReportReason", "The portfolio link shows someone else's work.")
    with page.expect_request(lambda r: r.url.endswith("/api/reports") and r.method == "POST") as req:
        page.locator('[data-kp="report"] button[type=submit]').click()
    assert req.value.post_data_json == {"target_type": "creator", "target_id": MAYA_ID,
                                        "reason": "The portfolio link shows someone else's work."}
    expect(page.locator('[data-kp="report"] [data-kp-sent]')).to_contain_text("report was sent")


def test_contact_signed_out_prompts_sign_in(make):
    p = make()
    page = p.goto("/c/maya-films")
    page.locator("#cpxContact").click()
    expect(page.locator('[data-kp="signin"]')).to_be_visible()
    assert p.api_calls("/api/creators/maya-films/contact") == []


def test_contact_signed_in_shows_details(make):
    p = make(cookie="client")
    page = p.goto("/c/maya-films")
    page.locator("#cpxContact").click()
    out = page.locator("#cpxContactOut")
    expect(out).to_contain_text("hello@mayafilms.example.com")
    assert out.locator('a[href^="mailto:"]').count() == 1
    assert out.locator('a[href^="tel:"]').count() == 1


@pytest.mark.parametrize("code,expected,link", [
    ("age_gate_required", "date of birth", "/seeker/dashboard"),
    ("rate_limited", "Too many attempts", None),
    ("not_found", "no longer", None),
])
def test_contact_errors(make, code, expected, link):
    p = make(cookie="client")
    page = p.goto("/c/maya-films")
    p.variant("**/api/creators/maya-films/contact", code)
    page.locator("#cpxContact").click()
    out = page.locator("#cpxContactOut")
    expect(out).to_contain_text(expected)
    if link:
        assert out.locator("a").get_attribute("href") == link


# ------------------------------------------------------------------ founding counters + home join form

@pytest.mark.parametrize("path", ["/", "/pricing"])
def test_founding_counter_from_api(make, path):
    page = make().goto(path)
    meter = page.locator("#founding [data-founding-meter]")
    expect(meter).to_be_visible()
    assert meter.locator("[data-founding-left]").text_content() == "58 of 100 open"
    assert meter.locator(".nx-seat-fill").evaluate("e => e.style.width") == "42%"
    if path == "/":
        assert " ".join(page.locator("#jnCount").text_content().split()) == "58 of 100 founding spots open"


@pytest.mark.parametrize("path", ["/", "/pricing"])
def test_founding_counter_hidden_when_request_fails(make, path):
    page = make(cookie="error").goto(path)
    assert page.locator("#founding [data-founding-meter]").is_hidden()
    if path == "/":
        assert page.locator("#jnCount").is_hidden()
    assert "58" not in page.locator("#founding").inner_text()


def _fill_join(page):
    page.locator("#join").scroll_into_view_if_needed()
    page.fill("#jnNeed", "drone pilot for a wedding")
    page.fill("#jnCity", "Austin")
    page.fill("#jnCE", "sam@example.com")


def test_join_form_sends_token_and_waits_for_ok(make):
    p = make()
    page = p.goto("/")
    _fill_join(page)
    with page.expect_request(lambda r: r.url.endswith("/api/waitlist") and r.method == "POST") as req:
        page.locator("#jnClientForm button[type=submit]").click()
    body = req.value.post_data_json
    assert body["turnstileToken"] == "tok-123"
    assert body["role"] == "client" and body["city"] == "Austin" and body["email"] == "sam@example.com"
    expect(page.locator("#jnClientStep2")).to_be_visible()
    page.fill("#jnDate", "June 14")
    page.select_option("#jnBudget", "$750 to $2,000")
    with page.expect_request(lambda r: r.url.endswith("/api/waitlist") and r.method == "PATCH") as req2:
        page.locator("#jnClientMore button[type=submit]").click()
    assert req2.value.post_data_json == {"edit_token": "5e1d7c2a-9b3f-4e6a-8c1d-2f7a9b0c3d4e", "date": "June 14", "budget": "$750 to $2,000"}
    expect(page.locator("#jnClientMore button[type=submit]")).to_have_text("Saved")


@pytest.mark.parametrize("code,expected", [("rate_limited", "wait a few minutes"),
                                           ("bot_check_failed", "confirm you're a person"),
                                           ("server_error", "on our side")])
def test_join_form_shows_errors_and_stays_on_step_one(make, code, expected):
    p = make()
    page = p.goto("/")
    p.variant("**/api/waitlist", code)
    _fill_join(page)
    page.locator("#jnClientForm button[type=submit]").click()
    expect(page.locator("#jnClientForm .jn-msg")).to_contain_text(expected)
    assert page.locator("#jnClientStep2").is_hidden()
    assert page.locator("#jnClientStep1").is_visible()


def test_join_details_error_is_shown(make):
    p = make()
    page = p.goto("/")
    _fill_join(page)
    page.locator("#jnClientForm button[type=submit]").click()
    expect(page.locator("#jnClientStep2")).to_be_visible()
    p.variant("**/api/waitlist", "rate_limited")
    page.fill("#jnDate", "June 14")
    page.locator("#jnClientMore button[type=submit]").click()
    expect(page.locator("#jnClientMore .jn-msg")).to_contain_text("wait a few minutes")


def test_home_editor_only_with_edit_flag(make):
    p = make()
    page = p.goto("/")
    assert page.locator("#editorToggle").count() == 0
    assert page.locator("#editorHud").count() == 0
    page.goto(BASE_URL + "/?edit=1", wait_until="networkidle")
    assert page.locator("#editorToggle").count() == 1
    assert p.errors == []


# ------------------------------------------------------------------ nav

def test_home_nav_links_pricing_page(make):
    page = make().goto("/")
    assert page.locator('#nxStickyNav a:text-is("Pricing")').get_attribute("href") == "/pricing"
    assert page.locator('#nxMobileBottomNav a:text-is("Pricing")').get_attribute("href") == "/pricing"


@pytest.mark.parametrize("path", ["/", "/explore", "/c/maya-films", "/pricing"])
def test_nav_shows_signed_in_user(make, path):
    page = make(cookie="client").goto(path)
    user = page.locator("[data-nav-user] .kp-nav-user").first
    expect(user).to_have_attribute("href", "/seeker/dashboard")
    assert "Priya Shah" in user.inner_text() or page.viewport_size["width"] < 720
    assert page.locator('[data-nav-user] a:text-is("Log in")').count() == 0


@pytest.mark.parametrize("path", ["/explore", "/c/maya-films", "/pricing"])
def test_nav_signed_out_has_log_in(make, path):
    page = make().goto(path)
    link = page.locator("[data-nav-user] a").first
    assert link.inner_text() == "Log in"
    assert link.get_attribute("href").startswith("/login?redirect=")


def test_pricing_saved_badge_is_real(make):
    p = make()
    page = p.goto("/explore")
    page.evaluate("localStorage.setItem('nexus_shortlist_v1', JSON.stringify(['maya-films','clay-and-kiln']))")
    page.goto(BASE_URL + "/pricing", wait_until="networkidle")
    expect(page.locator("#shortlistBadgeCount")).to_have_text("2")
    q = make(cookie="client")
    q.fulfil(re.compile(r"/api/saves\?"), 200, {"total": 5, "page": 1, "page_size": 24, "items": []})
    page2 = q.goto("/pricing")
    expect(page2.locator("#shortlistBadgeCount")).to_have_text("5")
    assert page2.locator("#shortlistToggleBtn").get_attribute("href") == "/seeker/saved"


def test_pricing_price_never_counts_from_a_higher_price(make):
    for path in ["/", "/pricing"]:
        page = make().goto(path)
        froms = page.locator("[data-count-from]").evaluate_all("els => els.map(e => e.dataset.countFrom)")
        assert "49.99" not in froms
        assert "49.99" not in page.content()


# ------------------------------------------------------------------ copy + layout

BANNED = [r"top\s*1%", r"guarantee", r"<\s*2\s*hrs", r"\bSLA\b", r"verified", r"no account needed",
          r"no account required", r"49\.99"]


@pytest.mark.parametrize("path,cookie", [("/", None), ("/explore", None), ("/explore", "empty"),
                                         ("/c/maya-films", None), ("/c/marcus-vance", "empty"), ("/pricing", None)])
def test_no_banned_phrases(make, path, cookie):
    page = make(cookie=cookie).goto(path)
    text = " ".join([page.title(), page.locator("body").inner_text(),
                     page.locator('meta[name="description"]').first.get_attribute("content") or ""])
    for pat in BANNED:
        assert not re.search(pat, text, re.I), (path, pat)
    # the raw HTML too (hidden markup, aria labels, the description)
    html = page.content()
    for pat in [r"top\s*<em>\s*1%", r"top 1%", r"guaranteed", r"Guarantee", r"&lt;\s*2 hrs", r"No account needed",
                r"no account required", r"49\.99", r"aria-label=\"Verified\""]:
        assert not re.search(pat, html), (path, pat)


@pytest.mark.parametrize("width", [1440, 390])
@pytest.mark.parametrize("path", ["/", "/explore", "/c/maya-films", "/pricing"])
def test_pages_have_no_console_errors_or_overflow(make, path, width):
    p = make(width=width)
    page = p.goto(path)
    page.wait_for_timeout(300)
    sw = page.evaluate("document.documentElement.scrollWidth")
    cw = page.evaluate("document.documentElement.clientWidth")
    assert sw <= cw + 1, (path, width, sw, cw)
    assert p.errors == [], (path, width, p.errors)


@pytest.mark.parametrize("width", [1440, 390])
def test_inquiry_modal_fits_on_phone_and_desktop(make, width):
    p = make(width=width, me=dict(CLIENT_ME, adult_confirmed=False))
    page = p.goto("/c/maya-films")
    page.locator(".cpx-dock [data-request]" if width < 800 else ".cpx-card [data-request]").click()
    box = page.locator("#inquiryModal").bounding_box()
    assert box["width"] <= width
    page.locator("#inquirySubmitBtn").scroll_into_view_if_needed()
    expect(page.locator("#inquirySubmitBtn")).to_be_in_viewport()
    assert p.errors == []


# ------------------------------------------------------------------ founding counters use the API's total

@pytest.mark.parametrize("width", [1440, 390])
def test_founding_counters_show_the_api_total_not_100(make, width):
    p = make(width=width)
    p.variant("**/api/founding", "limit_50")
    page = p.goto("/")
    expect(page.locator("#jnCount")).to_have_text("20 of 50 founding spots open")
    expect(page.locator("#founding [data-founding-left]")).to_have_text("20 of 50 open")
    page = p.goto("/pricing")
    expect(page.locator("[data-founding-left]").first).to_have_text("20 of 50 open")
    page = p.goto("/signup?intent=creator")
    expect(page.locator("#creatorFoundingCount")).to_have_text("20 of 50 founding spots open (90 days free)")
    assert page.locator("#creatorFoundingTrack i").evaluate("i => i.style.width") == "60%"
    assert p.errors == [], p.errors


def test_signup_founding_counter_stays_hidden_on_error(make):
    p = make()
    p.variant("**/api/founding", "error")
    page = p.goto("/signup?intent=creator")
    expect(page.locator("#creatorFoundingCount")).to_be_hidden()
    expect(page.locator("#creatorFoundingTrack")).to_be_hidden()
    assert "100" not in page.locator("#creatorFoundingCount").inner_text()


def test_public_page_actions_work_without_inline_handlers(make):
    p = make()
    page = p.goto("/")
    page.locator('#founding [data-action="flip-founding"][data-flip="back"]').click()
    expect(page.locator("#foundingBanner")).to_have_class(re.compile(r"is-flipped"))
    page.locator('#founding [data-action="flip-founding"][data-flip="front"]').click()
    expect(page.locator("#foundingBanner")).not_to_have_class(re.compile(r"is-flipped"))
    page.locator('[data-action="join-creator"]').click()
    expect(page.locator('.jn-tab[data-side=be]')).to_have_attribute("aria-selected", "true")
    assert page.evaluate("document.querySelector('link[data-media-swap]').media") == "all"
    page = p.goto("/pricing")
    with page.expect_request(lambda r: r.url in (BASE_URL + "/", BASE_URL + "/#join") and r.resource_type == "document"):
        page.locator('#founding [data-action="go"]').click()
    page.wait_for_url(re.compile(re.escape(BASE_URL) + r"/(#join)?$"))
    assert p.errors == [], p.errors
