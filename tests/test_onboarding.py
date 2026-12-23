"""Seller onboarding (/seller/onboarding, /apply): guard, removed fakes, the full submit sequence, partial failure + retry."""
import json
import os
import re

import pytest
from playwright.sync_api import sync_playwright

BASE_URL = os.environ.get("KINLO_BASE_URL", "http://localhost:3000")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DRAFT_KEY = "nexus_seller_onboarding_draft_v1"
STORAGE = "https://example.supabase.co/storage/v1/object/upload/sign/media/**"
STORAGE_PATH = "7f3c2a10-5b1e-4c7d-9a8e-2d4f6b8c0e11/0b8f3c2e-6d1a-4f5b-9e7c-2a1b3c4d5e6f.jpg"
DEST_RE = re.compile(r"^https?://[^/]+/(seller/(?!onboarding)[^?#]*|seeker/[^?#]*|admin/[^?#]*|login|signup)(\?.*)?$")
TURNSTILE_STUB = """
window.turnstile = {
  render: function (el, o) { el._cb = o.callback; return 'w1'; }, reset: function () {},
  execute: function (el) { setTimeout(function () { el._cb && el._cb('test-turnstile-token'); }, 5); }
};"""
JPEG = bytes.fromhex("ffd8ffe000104a46494600010100000100010000ffd9")


def me_mock(variant):
    with open(os.path.join(ROOT, "mocks", "GET", f"api__me--{variant}.json"), encoding="utf-8") as f:
        return json.load(f)["body"]


def json_route(body, status=200):
    return lambda r: r.fulfill(status=status, content_type="application/json", body=json.dumps(body))


@pytest.fixture()
def browser():
    with sync_playwright() as p:
        b = p.chromium.launch()
        yield b
        b.close()


def open_page(browser, mock=None, width=1440, init=None):
    ctx = browser.new_context(viewport={"width": width, "height": 900})
    if mock:
        ctx.add_cookies([{"name": "kinlo_mock", "value": mock, "url": BASE_URL}])
    if init:
        ctx.add_init_script(init)
    page = ctx.new_page()
    page.errors = []
    page.on("console", lambda m: page.errors.append(m.text) if m.type == "error" else None)
    page.on("pageerror", lambda e: page.errors.append(str(e)))
    page.route(DEST_RE, lambda r: r.fulfill(status=200, content_type="text/html", body="<p id='dest'>destination</p>"))
    page.route("https://challenges.cloudflare.com/**", lambda r: r.fulfill(
        status=200, content_type="application/javascript", body=TURNSTILE_STUB))
    page.route("https://fonts.googleapis.com/**", lambda r: r.fulfill(status=200, content_type="text/css", body=""))
    return page


def record_writes(page):
    """Every non-GET request to /api/* and to the storage upload link, in order."""
    writes = []

    def on_request(req):
        if req.method == "GET":
            return
        url = req.url
        if url.startswith(BASE_URL + "/api/"):
            body = req.post_data
            writes.append((req.method, url[len(BASE_URL):].split("?")[0], json.loads(body) if body else None))
        elif url.startswith("https://example.supabase.co/"):
            writes.append((req.method, "STORAGE", {"content-type": req.headers.get("content-type"),
                                                   "size": len(req.post_data_buffer or b"")}))
    page.on("request", on_request)
    return writes


def wait_ready(page):
    page.wait_for_function("document.documentElement.dataset.guard === 'ok'")


def fill_everything(page, with_photo=True):
    page.goto(f"{BASE_URL}/seller/onboarding")
    wait_ready(page)
    # Step 1
    page.locator("#obName").fill("Maya Lin Films")
    page.locator("#obCategory").select_option("film")
    page.locator("#obCity").fill("Aus")
    page.locator(".ob-city-opt", has_text="Austin").dispatch_event("mousedown")
    assert page.locator("#obCity").input_value() == "Austin"
    assert page.locator("#obRegion").input_value() == "TX"
    assert page.locator("#obCountry").input_value() == "US"
    page.locator("#obHeadline").fill("Wedding films and documentary portraits")
    page.locator("#obRemote").check()
    page.locator("[data-panel='1'] [data-next='2']").click()
    # Step 2
    page.locator("#obPortfolio").fill("vimeo.com/mayalin")
    page.locator("#obVideo").fill("https://www.youtube.com/watch?v=abc123")
    if with_photo:
        page.locator("#obFileInput").set_input_files(
            [{"name": "wedding.jpg", "mimeType": "image/jpeg", "buffer": JPEG}])
        page.locator("#obThumbs .ob-thumb").first.wait_for()   # photos are added after KinloApp.shrinkImage
        assert page.locator("#obThumbs .ob-thumb").count() == 1
    page.locator("#obAbout").fill("Ten years of wedding films in Texas.")
    page.locator("[data-panel='2'] [data-next='3']").click()
    assert page.locator("#obPortfolio").input_value() == "https://vimeo.com/mayalin"
    # Step 3
    page.locator("#pkgTitle0").fill("Wedding film")
    page.locator("#pkgPrice0").fill("1500")
    page.locator("#obAddPkgBtn").click()
    page.locator("#obPkgList .ob-pkg-card").nth(1).locator("[data-k='class']").click()
    page.locator("#pkgTitle1").fill("Editing class")
    page.locator("[data-panel='3'] [data-next='4']").click()
    # Step 4
    for tag in ("Sony FX6", "Drone"):
        page.locator("#obGearInput").fill(tag)
        page.locator("#obAddGearBtn").click()
    page.locator("#obWebsite").fill("https://mayalin.com")
    page.locator("#obInstagram").fill("instagram.com/mayalin")
    page.locator("#obContactEmail").fill("Hello@MayaLin.com")
    page.locator("#obPhone").fill("+1 512 555 0194")
    page.locator("[data-panel='4'] [data-next='5']").click()
    # Step 5
    page.locator("[data-panel='5'].is-on").wait_for()
    page.locator("#obTermsCheck").check()


APPLY_BODY = {
    "display_name": "Maya Lin Films", "category": "film", "city": "Austin", "region": "TX", "country": "US",
    "portfolio_url": "https://vimeo.com/mayalin", "works_remote": True, "starting_price_cents": 150000,
    "headline": "Wedding films and documentary portraits", "terms_version": "2026-12-23",
    "turnstileToken": "test-turnstile-token",
}
PATCH_BODY = {
    "about": "Ten years of wedding films in Texas.", "website_url": "https://mayalin.com/",
    "instagram_url": "https://instagram.com/mayalin", "tags": ["Sony FX6", "Drone"],
    "contact_email": "hello@mayalin.com", "contact_phone": "+1 512 555 0194",
}
SERVICE_1 = {"kind": "service", "title": "Wedding film", "price_cents": 150000, "price_on_request": False, "sort": 0}
SERVICE_2 = {"kind": "class", "title": "Editing class", "price_cents": None, "price_on_request": True, "sort": 1}
VIDEO = {"kind": "video_link", "url": "https://www.youtube.com/watch?v=abc123"}


def to_step4(page):
    page.locator("#obCategory").select_option("film")
    page.locator("#obCity").fill("Austin")
    page.locator("[data-panel='1'] [data-next='2']").click()
    page.locator("#obPortfolio").fill("https://vimeo.com/mayalin")
    page.locator("[data-panel='2'] [data-next='3']").click()
    page.locator("[data-panel='3'] [data-next='4']").click()
    page.locator("[data-panel='4'].is-on").wait_for()


def run_submit(page):
    page.locator("#obSubmitBtn").click()


# ── Guard ───────────────────────────────────────────────────────────────────

def test_signed_out_goes_to_login(browser):
    page = open_page(browser)
    page.goto(f"{BASE_URL}/seller/onboarding")
    page.wait_for_url("**/login?redirect=%2Fseller%2Fonboarding")


@pytest.mark.parametrize("path", ["/apply", "/onboarding", "/seller/onboarding"])
def test_all_paths_serve_the_page(browser, path):
    page = open_page(browser, "creator-onboarding")
    page.goto(f"{BASE_URL}{path}")
    wait_ready(page)
    assert "Build your storefront" in page.locator("h1").inner_text()
    assert page.errors == [], page.errors


@pytest.mark.parametrize("variant,home", [
    ("creator-applied", "/seller/pending-review"),
    ("creator-approved", "/seller/activate"),
    ("creator-trialing", "/seller/dashboard"),
    ("creator-active", "/seller/dashboard"),
    ("creator-past_due", "/seller/dashboard"),
    ("creator-canceled", "/seller/activate"),
    ("admin", "/admin/queue"),
])
def test_existing_creators_go_to_their_home(browser, variant, home):
    page = open_page(browser, variant)
    page.goto(f"{BASE_URL}/seller/onboarding")
    page.wait_for_url(f"**{home}")


def test_age_gate_not_done_goes_to_signup_first(browser):
    page = open_page(browser)
    me = dict(me_mock("client"), profile={"display_name": "Sam", "age_gate": "pending", "dob_required": False})
    page.route("**/api/me", json_route(me))
    page.goto(f"{BASE_URL}/apply")
    page.wait_for_url("**/signup?intent=creator&redirect=%2Fseller%2Fonboarding")


def test_blocked_age_gate_shows_under_age_message(browser):
    page = open_page(browser)
    me = dict(me_mock("client"), profile={"display_name": "Sam", "age_gate": "blocked", "dob_required": False})
    page.route("**/api/me", json_route(me))
    page.goto(f"{BASE_URL}/seller/onboarding")
    wait_ready(page)
    assert page.locator("#obBlocked").is_visible()
    assert "18 or older" in page.locator("#obBlocked").inner_text()


def test_client_visiting_apply_gets_creator_intent(browser):
    page = open_page(browser, "client")
    page.goto(f"{BASE_URL}/apply")
    wait_ready(page)
    assert page.evaluate("localStorage.getItem('kinlo_intent')") == "creator"
    assert page.locator("#obName").input_value() == "Priya Shah"


def test_load_error_is_shown(browser):
    page = open_page(browser)
    page.route("**/api/me", json_route({"error": "server_error"}, 500))
    page.goto(f"{BASE_URL}/seller/onboarding")
    page.locator(".app-modal").wait_for()
    assert "Something went wrong on our side" in page.locator(".app-modal").inner_text()


# ── Re-applying ─────────────────────────────────────────────────────────────

SERVER_CREATOR = {
    "creator": {"id": "7f3c2a10-5b1e-4c7d-9a8e-2d4f6b8c0e11", "slug": "maya-lin", "status": "rejected",
                "display_name": "Maya Lin", "headline": "Films", "about": "Old about", "category_slug": "photo",
                "city": "Denver", "region": "CO", "country": "US", "works_remote": True, "starting_price_cents": 50000,
                "price_on_request": False, "portfolio_url": "https://maya.example.com/work", "website_url": None,
                "instagram_url": "https://instagram.com/mayalin", "vimeo_url": None, "youtube_url": None,
                "tags": ["Drone"], "contact_email": None, "contact_phone": None,
                "reject_reason": "Portfolio link broken"},
    "services": [{"id": "s1", "kind": "service", "title": "Portraits", "price_cents": 50000, "price_on_request": False}],
    "media": [{"id": "m1", "kind": "image", "status": "pending", "storage_path": "x/y.jpg", "signed_url": None}],
    "claims": [], "signed_url_expires_in": 300,
}


def test_rejected_creator_can_reapply_with_server_data(browser):
    page = open_page(browser, "creator-rejected")
    page.route("**/api/creator", json_route(SERVER_CREATOR))
    page.goto(f"{BASE_URL}/seller/onboarding")
    wait_ready(page)
    assert page.locator("#obReapplyNote").is_visible()
    assert "couldn't open your portfolio link" in page.locator("#obRejectReason").inner_text()
    assert "usekinlo.com/c/maya-lin" in page.locator("#obSlugNote").inner_text()
    assert page.locator("#obName").input_value() == "Maya Lin"
    assert page.locator("#obCategory").input_value() == "photo"
    assert page.locator("#obCity").input_value() == "Denver"
    assert page.locator("#obRegion").input_value() == "CO"
    assert page.locator("#obInstagram").input_value() == "https://instagram.com/mayalin"
    assert "Portraits" in page.locator("#obExistingServices").inner_text()
    assert page.locator("#obExistingMedia").get_attribute("hidden") is None
    assert "1 photo or video" in page.locator("#obExistingMedia").text_content()


def test_rejected_creator_falls_back_to_draft(browser):
    draft = {"step": 2, "name": "Draft Name", "category": "aerial", "city": "Miami", "region": "FL", "country": "US",
             "portfolio": "https://draft.example.com/reel", "gearList": ["Drone", "bad tag!!"]}
    init = f"localStorage.setItem('{DRAFT_KEY}', {json.dumps(json.dumps(draft))})"
    page = open_page(browser, "creator-rejected", init=init)
    page.route("**/api/creator", json_route({"error": "server_error"}, 500))
    page.goto(f"{BASE_URL}/seller/onboarding")
    wait_ready(page)
    assert page.locator("#obName").input_value() == "Draft Name"
    assert page.locator("#obCategory").input_value() == "aerial"
    assert page.locator("#obGearChips .ob-chip").count() == 1


# ── Removed fakes and honest copy ───────────────────────────────────────────

def test_removed_fakes_are_gone(browser):
    page = open_page(browser, "creator-onboarding")
    page.goto(f"{BASE_URL}/seller/onboarding")
    wait_ready(page)
    for gone in ("#obCardNum", "#obCardExp", "#obCardCvc", "#obSendSmsBtn", "#obVerifySmsBtn", "#obSmsCode", "#obSmsOk",
                 "#obSlug", "#obNsfwGate", "#obNsfwRow", "#obFillDemoBtn", "#obLocateCityBtn", "#pvNsfw", "#obDoneSlug"):
        assert page.locator(gone).count() == 0, gone
    html = page.content()
    for text in ("Phone verified", "Fill sample data", "Nothing is charged today", "starting today", "Card number",
                 "Your card reserves", "Use current location", "3\u00d7 more", "Marcus Vance", "18+ / Sensitive"):
        assert text not in html, text
    assert page.locator("input[type=tel]#obPhone").count() == 1  # plain contact phone, no verification
    trial = page.locator("#obTrialCopy").inner_text()
    assert "No card is taken now" in trial
    assert "activate your profile after approval" in trial
    assert "$19.99/month" in trial and "renews automatically" in trial and "cancel any time" in trial
    assert page.locator("#obClearDraftBtn").count() == 1


def test_preview_opens_and_shows_usekinlo(browser):
    page = open_page(browser, "creator-onboarding")
    page.goto(f"{BASE_URL}/seller/onboarding")
    wait_ready(page)
    page.evaluate("document.querySelectorAll('.ob-panel').forEach(p => p.classList.toggle('is-on', p.dataset.panel === '5'))")
    page.locator("#obOpenPreviewBtn").click()
    assert page.locator("#obPreviewModal").is_visible()
    assert "usekinlo.com" in page.locator("#pvSlug").inner_text()
    assert page.locator("#pvName").inner_text() == "Maya Lin"
    page.keyboard.press("Escape")
    assert page.locator("#obPreviewModal").is_hidden()


# ── Client-side validation mirrors schemas.ts ───────────────────────────────

def test_name_needs_two_characters(browser):
    page = open_page(browser, "creator-onboarding")
    page.goto(f"{BASE_URL}/seller/onboarding")
    wait_ready(page)
    page.locator("#obName").fill("M")
    page.locator("[data-panel='1'] [data-next='2']").click()
    assert "at least 2 characters" in page.locator("#obMsg1").inner_text()


@pytest.mark.parametrize("field,value", [
    ("#obInstagram", "https://example.com/mayalin"),
    ("#obInstagram", "http://instagram.com/mayalin"),
    ("#obInstagram", "https://instagram.com/"),
    ("#obYoutube", "https://youtube.com/"),
    ("#obVimeo", "https://vimeo.com.evil.com/x"),
    ("#obWebsite", "ftp://mayalin.com"),
    ("#obWebsite", "https://user:pw@mayalin.com"),
    ("#obWebsite", "https://mayalin.com:8080/"),
    ("#obContactEmail", "not-an-email"),
])
def test_bad_links_are_refused(browser, field, value):
    page = open_page(browser, "creator-onboarding")
    page.goto(f"{BASE_URL}/seller/onboarding")
    wait_ready(page)
    to_step4(page)
    page.locator(field).fill(value)
    page.locator("[data-panel='4'] [data-next='5']").click()
    assert page.locator("#obMsg4").inner_text() != ""
    assert page.locator(field).evaluate("el => el.classList.contains('is-invalid')")


def test_gear_chips_limit_and_rule(browser):
    page = open_page(browser, "creator-onboarding")
    page.goto(f"{BASE_URL}/seller/onboarding")
    wait_ready(page)
    page.evaluate("document.querySelectorAll('.ob-panel').forEach(p => p.classList.toggle('is-on', p.dataset.panel === '4'))")
    page.locator("#obGearInput").fill("!bad")
    page.locator("#obAddGearBtn").click()
    assert "start with a letter or number" in page.locator("#obMsg4").inner_text()
    for i in range(16):
        page.locator("#obGearInput").fill(f"Lens {i}")
        page.locator("#obAddGearBtn").click()
    assert page.locator("#obGearChips .ob-chip").count() == 15
    assert "up to 15" in page.locator("#obMsg4").inner_text()


def test_photo_rules(browser):
    page = open_page(browser, "creator-onboarding")
    page.goto(f"{BASE_URL}/seller/onboarding")
    wait_ready(page)
    page.evaluate("document.querySelectorAll('.ob-panel').forEach(p => p.classList.toggle('is-on', p.dataset.panel === '2'))")
    page.locator("#obFileInput").set_input_files([{"name": "x.gif", "mimeType": "image/gif", "buffer": b"GIF89a"}])
    page.locator("#obMsg2").get_by_text("x.gif", exact=False).wait_for()
    assert page.locator("#obThumbs .ob-thumb").count() == 0


# ── Submit ──────────────────────────────────────────────────────────────────

def test_full_submit_sends_every_request_in_order(browser):
    page = open_page(browser, "creator-onboarding")
    puts = []

    def storage(route):
        puts.append(route.request.post_data_buffer)
        route.fulfill(status=200, content_type="application/json", body='{"Key":"media/x"}')

    page.route(STORAGE, storage)
    writes = record_writes(page)
    fill_everything(page)
    run_submit(page)
    page.wait_for_url("**/seller/pending-review")

    assert writes == [
        ("POST", "/api/apply", APPLY_BODY),
        ("PATCH", "/api/creator", PATCH_BODY),
        ("POST", "/api/creator/services", SERVICE_1),
        ("POST", "/api/creator/services", SERVICE_2),
        ("POST", "/api/creator/media", VIDEO),
        ("POST", "/api/creator/media/upload-url", {"content_type": "image/jpeg", "size": len(JPEG)}),
        ("PUT", "STORAGE", {"content-type": "image/jpeg", "size": len(JPEG)}),
        ("POST", "/api/creator/media", {"kind": "image", "storage_path": STORAGE_PATH}),
    ]
    assert puts == [JPEG]
    assert page.evaluate(f"localStorage.getItem('{DRAFT_KEY}')") is None


def test_progress_list_shows_each_step(browser):
    page = open_page(browser, "creator-onboarding")
    page.route(STORAGE, lambda r: r.fulfill(status=200, body="{}"))
    page.route("**/api/creator/services", lambda r: r.fulfill(
        status=201, content_type="application/json", body='{"ok":true,"id":"x"}'))
    page.route("**/seller/pending-review", lambda r: None)  # hold the final navigation so the list can be read
    fill_everything(page)
    run_submit(page)
    page.wait_for_function("document.querySelectorAll('#obRunList li.is-done').length === 6")
    labels = page.locator("#obRunList li").all_inner_texts()
    assert len(labels) == 6
    assert "Send your application" in labels[0]
    assert "Wedding film" in labels[2]
    assert "wedding.jpg" in labels[5]


def test_turnstile_token_and_terms_version_are_sent(browser):
    page = open_page(browser, "creator-onboarding", width=1280)
    fill_everything(page, with_photo=False)
    with page.expect_request("**/api/apply") as req:
        run_submit(page)
    body = json.loads(req.value.post_data)
    assert body["turnstileToken"] == "test-turnstile-token"
    assert body["terms_version"] == "2026-12-23"
    assert page.locator("meta[name=turnstile-sitekey]").count() == 1


def test_terms_box_is_required(browser):
    page = open_page(browser, "creator-onboarding")
    writes = record_writes(page)
    fill_everything(page, with_photo=False)
    page.locator("#obTermsCheck").uncheck()
    run_submit(page)
    assert "accept the Terms" in page.locator("#obMsg5").inner_text()
    assert writes == []


def test_partial_failure_then_retry_only_redoes_failed_steps(browser):
    page = open_page(browser, "creator-onboarding")
    page.route(STORAGE, lambda r: r.fulfill(status=200, body="{}"))
    fails = {"service": 1, "image": 1}

    def services(route):
        body = json.loads(route.request.post_data)
        if body["title"] == "Editing class" and fails["service"]:
            fails["service"] -= 1
            return route.fulfill(status=409, content_type="application/json", body='{"error":"limit_reached"}')
        route.continue_()

    def media(route):
        body = json.loads(route.request.post_data)
        if body["kind"] == "image" and fails["image"]:
            fails["image"] -= 1
            return route.fulfill(status=500, content_type="application/json", body='{"error":"server_error"}')
        route.continue_()

    page.route("**/api/creator/services", services)
    page.route("**/api/creator/media", media)
    writes = record_writes(page)
    fill_everything(page)
    run_submit(page)
    page.locator("#obRetryBtn").wait_for(state="visible")

    msg = page.locator("#obRunMsg").inner_text()
    assert "Your application is in" in msg and "2 parts" in msg
    assert page.locator("#obRunList li.is-failed").count() == 2
    assert "limit for this" in page.locator("#obRunList li.is-failed").first.inner_text()
    assert page.locator("#obRunSkip").is_visible()
    draft = json.loads(page.evaluate(f"localStorage.getItem('{DRAFT_KEY}')"))
    assert draft["submitted"]["applied"] is True
    assert "apply" in draft["submitted"]["done"] and "profile" in draft["submitted"]["done"]
    assert "service:1" not in draft["submitted"]["done"]
    # The form can no longer be changed or sent twice.
    assert page.locator("#obSubmitBtn").is_hidden()

    first_round = len(writes)
    page.locator("#obRetryBtn").click()
    page.wait_for_url("**/seller/pending-review")
    assert writes[first_round:] == [
        ("POST", "/api/creator/services", SERVICE_2),
        ("POST", "/api/creator/media", {"kind": "image", "storage_path": STORAGE_PATH}),
    ]
    assert page.evaluate(f"localStorage.getItem('{DRAFT_KEY}')") is None


def test_failed_upload_retries_the_whole_photo(browser):
    page = open_page(browser, "creator-onboarding")
    state = {"put": 0}

    def storage(route):
        state["put"] += 1
        route.fulfill(status=500 if state["put"] == 1 else 200, body="{}")

    page.route(STORAGE, storage)
    writes = record_writes(page)
    fill_everything(page)
    run_submit(page)
    page.locator("#obRetryBtn").wait_for(state="visible")
    assert "didn't finish uploading" in page.locator("#obRunList li.is-failed").inner_text()
    first_round = len(writes)
    page.locator("#obRetryBtn").click()
    page.wait_for_url("**/seller/pending-review")
    assert [w[:2] for w in writes[first_round:]] == [
        ("POST", "/api/creator/media/upload-url"), ("PUT", "STORAGE"), ("POST", "/api/creator/media")]


@pytest.mark.parametrize("variant,text", [
    ("too_many_applications", "limit of 3 applications"),
    ("already_applied", "already applied"),
    ("email_not_verified", "confirm your email"),
    ("bot_check_failed", "confirm you're a person"),
    ("terms_outdated", "Terms were just updated"),
    ("rate_limited", "Too many attempts"),
    ("unauthenticated", "sign in again"),
])
def test_apply_errors_are_explained_and_nothing_else_is_sent(browser, variant, text):
    page = open_page(browser, "creator-onboarding")
    page.route("**/api/apply", lambda r: r.continue_(headers={**r.request.headers, "x-mock": variant}))
    writes = record_writes(page)
    fill_everything(page, with_photo=False)
    run_submit(page)
    page.wait_for_function("document.getElementById('obMsg5').textContent.length > 0")
    assert text.lower() in page.locator("#obMsg5").inner_text().lower()
    assert [w[1] for w in writes] == ["/api/apply"]
    assert page.locator("#obRun").is_hidden()
    assert page.locator("#obSubmitBtn").is_enabled()
    assert page.evaluate(f"localStorage.getItem('{DRAFT_KEY}')") is not None


def test_apply_age_restricted_shows_under_age_message(browser):
    page = open_page(browser, "creator-onboarding")
    page.route("**/api/apply", lambda r: r.continue_(headers={**r.request.headers, "x-mock": "age_restricted"}))
    fill_everything(page, with_photo=False)
    run_submit(page)
    page.locator("#obBlocked").wait_for(state="visible")


def test_apply_invalid_input_goes_to_the_field_step(browser):
    page = open_page(browser, "creator-onboarding")
    page.route("**/api/apply", lambda r: r.continue_(headers={**r.request.headers, "x-mock": "invalid_input"}))
    fill_everything(page, with_photo=False)
    run_submit(page)
    page.locator("[data-panel='2'].is-on").wait_for()
    assert "portfolio link" in page.locator("#obMsg2").inner_text()


def test_resume_after_reload_finishes_remaining_steps(browser):
    draft = {"step": 5, "name": "Maya Lin Films", "category": "film", "city": "Austin", "portfolio": "https://vimeo.com/mayalin",
             "about": "About text", "packages": [{"kind": "service", "title": "Wedding film", "price": "1500"}],
             "gearList": [], "submitted": {"applied": True, "done": ["apply", "profile"]}}
    init = f"localStorage.getItem('{DRAFT_KEY}') || localStorage.setItem('{DRAFT_KEY}', {json.dumps(json.dumps(draft))})"
    page = open_page(browser, "creator-applied", init=init)
    writes = record_writes(page)
    page.goto(f"{BASE_URL}/seller/onboarding")
    wait_ready(page)
    page.locator("#obRetryBtn").wait_for(state="visible")
    assert "still need saving" in page.locator("#obRunMsg").inner_text()
    page.locator("#obRetryBtn").click()
    page.wait_for_url("**/seller/pending-review")
    assert writes == [("POST", "/api/creator/services", SERVICE_1)]


def test_reapply_sends_cleared_fields_as_null_and_sorts_after_existing_services(browser):
    page = open_page(browser, "creator-rejected")
    page.route("**/api/creator", lambda r: r.fulfill(status=200, content_type="application/json", body=json.dumps(SERVER_CREATOR))
               if r.request.method == "GET" else r.continue_())
    writes = record_writes(page)
    page.goto(f"{BASE_URL}/seller/onboarding")
    wait_ready(page)
    page.locator("[data-panel='1'] [data-next='2']").click()
    page.locator("#obAbout").fill("New about")
    page.locator("[data-panel='2'] [data-next='3']").click()
    page.locator("#pkgTitle0").fill("Headshots")
    page.locator("#pkgPrice0").fill("250.50")
    page.locator("[data-panel='3'] [data-next='4']").click()
    page.locator("#obInstagram").fill("")
    page.locator("[data-panel='4'] [data-next='5']").click()
    page.locator("#obTermsCheck").check()
    run_submit(page)
    page.wait_for_url("**/seller/pending-review")
    apply = writes[0][2]
    assert apply["display_name"] == "Maya Lin" and apply["category"] == "photo" and apply["starting_price_cents"] == 25050
    assert writes[1] == ("PATCH", "/api/creator", {"about": "New about", "instagram_url": None, "tags": ["Drone"]})
    assert writes[2] == ("POST", "/api/creator/services",
                         {"kind": "service", "title": "Headshots", "price_cents": 25050, "price_on_request": False, "sort": 1})


# ── Phone ───────────────────────────────────────────────────────────────────

def test_usable_at_390px(browser):
    page = open_page(browser, "creator-onboarding", width=390)
    page.route(STORAGE, lambda r: r.fulfill(status=200, body="{}"))
    fill_everything(page)
    for step in ("1", "2", "3", "4", "5"):
        page.evaluate(f"document.querySelectorAll('.ob-panel').forEach(p => p.classList.toggle('is-on', p.dataset.panel === '{step}'))")
        assert page.evaluate("document.documentElement.scrollWidth") <= 390, step
    assert page.locator("#obSubmitBtn").is_visible()
    box = page.locator("#obSubmitBtn").bounding_box()
    assert box["x"] >= 0 and box["x"] + box["width"] <= 390
    run_submit(page)
    page.wait_for_url("**/seller/pending-review")
    assert [e for e in page.errors if "favicon" not in e.lower()] == []
