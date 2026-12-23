import json
import os
import re

import pytest
from playwright.sync_api import sync_playwright

BASE_URL = os.environ.get("KINLO_BASE_URL", "http://localhost:3000")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

# Pages people are sent to after sign-in. Stubbed so their own guards don't move the browser on.
DEST_RE = re.compile(r"^https?://[^/]+/(seller|seeker|admin|c)/[^?#]*")
TURNSTILE_STUB = """
window.turnstile = {
  _cb: [], render: function (el, o) { el._cb = o.callback; return 'w1'; }, reset: function () {},
  execute: function (el) { setTimeout(function () { el._cb && el._cb('test-turnstile-token'); }, 5); }
};"""


def me_mock(variant):
    with open(os.path.join(ROOT, "mocks", "GET", f"api__me--{variant}.json"), encoding="utf-8") as f:
        return json.load(f)["body"]


ME_PENDING = {"email_verified": True, "terms": {"current_version": "2026-12-23", "accepted": True},
              "adult_confirmed": False, "profile": {"display_name": "Maya Chen", "age_gate": "pending", "dob_required": False},
              "role": "client", "creator": None, "billing": None}


def json_route(body, status=200):
    return lambda r: r.fulfill(status=status, content_type="application/json", body=json.dumps(body))


def stub_destinations(page):
    page.route(DEST_RE, lambda r: r.fulfill(status=200, content_type="text/html",
                                            body="<!doctype html><title>dest</title><p id='dest'>destination</p>"))
    page.route("https://challenges.cloudflare.com/**", lambda r: r.fulfill(
        status=200, content_type="application/javascript", body=TURNSTILE_STUB))


def sign_in_on_verify(page, me_body):
    """/api/me answers 401 until the code is verified, then me_body (like a real session cookie would)."""
    state = {"in": False}

    def me(route):
        if state["in"]:
            route.fulfill(status=200, content_type="application/json", body=json.dumps(me_body))
        else:
            route.fulfill(status=401, content_type="application/json", body='{"error":"unauthenticated"}')

    def verify(route):
        state["in"] = True
        route.continue_()

    page.route("**/api/me", me)
    page.route("**/api/auth/verify", verify)
    return state


def login_with_code(page, query="", code="123456"):
    page.goto(f"{BASE_URL}/login{query}")
    page.locator("#loginEmail").fill("person@example.com")
    page.locator("#loginSendCodeBtn").click()
    page.locator("#stepLoginCode.is-on").wait_for()
    for i, d in enumerate(code):
        page.locator("#loginCodeInputs input").nth(i).fill(d)


@pytest.fixture()
def browser():
    with sync_playwright() as p:
        b = p.chromium.launch()
        yield b
        b.close()


def test_login_page_renders_and_functions(browser):
    page = browser.new_page()
    console_errors = []
    page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)

    response = page.goto(f"{BASE_URL}/login")
    assert response.status == 200
    assert "kinlo." in page.locator(".nx-auth-brand").inner_text().lower()
    assert page.locator(".nx-auth-nav a:has-text('Sign up')").is_visible()
    google_btn = page.locator(".btn-google")
    assert google_btn.is_visible()
    assert "Continue with Google" in google_btn.inner_text()
    # no intent unless the link or this device says so
    assert google_btn.get_attribute("href") == "/api/auth/google"

    email_input = page.locator("#loginEmail")
    send_btn = page.locator("#loginSendCodeBtn")
    assert "Send me a code" in send_btn.inner_text()
    email_input.fill("not-an-email")
    send_btn.click()
    assert "valid email" in page.locator("#msgLoginStart").inner_text().lower()

    email_input.fill("testuser@agency.com")
    send_btn.click()
    page.locator("#stepLoginCode").wait_for(state="visible")
    assert "Check your email" in page.locator("#h1LoginCode").inner_text()
    assert "testuser@agency.com" in page.locator("#loginSentTo").inner_text()
    assert page.locator("#loginCodeInputs input").count() == 6

    critical = [e for e in console_errors if "favicon" not in e.lower() and "turnstile" not in e.lower()]
    assert critical == [], critical


def test_signup_landing_page_structure_and_two_choices(browser):
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    console_errors = []
    page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
    response = page.goto(f"{BASE_URL}/signup")
    assert response.status == 200
    assert "Find your creative" in page.locator("#jnT").inner_text()
    assert page.locator("#tabClient").is_visible()
    assert page.locator("#tabCreator").is_visible()
    assert page.locator("#tabLogin").count() == 0
    assert page.locator("#jnSw").get_attribute("data-side") == "hire"
    assert page.locator("#viewClient").is_visible()
    assert "creator / business" in page.locator("#btnChooseCreator").inner_text().lower()
    assert page.locator("#topNavLoginLink").is_visible()
    page.wait_for_timeout(300)
    # Signed out, /api/me answers 401 (expected).
    critical = [e for e in console_errors if "favicon" not in e.lower() and "turnstile" not in e.lower()
                and "status of 401" not in e]
    assert critical == [], critical


def test_signup_client_flow_goes_home(browser):
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    stub_destinations(page)
    sign_in_on_verify(page, me_mock("client"))
    page.goto(f"{BASE_URL}/signup")
    assert "Find & hire talent" in page.locator("#clientTitle").inner_text()
    assert page.locator("#clientGoogleBtn").get_attribute("href") == "/api/auth/google?intent=client"
    page.locator("#clientEmail").fill("bad-email")
    page.locator("#clientSendBtn").click()
    assert "valid email" in page.locator("#clientMsg").inner_text().lower()
    page.locator("#clientEmail").fill("producer@studio.com")
    page.locator("#clientSendBtn").click()
    page.locator("#clientSentStage").wait_for(state="visible")
    assert "producer@studio.com" in page.locator("#clientSentEmail").inner_text()
    for i, d in enumerate("123456"):
        page.locator("#clientOtpGrid input").nth(i).fill(d)
    page.wait_for_url("**/seeker/dashboard")
    assert page.evaluate("localStorage.getItem('kinlo_intent')") is None


def test_signup_client_flow_honours_redirect(browser):
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    stub_destinations(page)
    sign_in_on_verify(page, me_mock("client"))
    page.goto(f"{BASE_URL}/signup?intent=client&redirect=%2Fc%2Fmaya-films%3Fask%3D1")
    page.locator("#clientEmail").fill("producer@studio.com")
    page.locator("#clientSendBtn").click()
    page.locator("#clientSentStage").wait_for(state="visible")
    for i, d in enumerate("123456"):
        page.locator("#clientOtpGrid input").nth(i).fill(d)
    page.wait_for_url("**/c/maya-films?ask=1")
    assert page.evaluate("sessionStorage.getItem('kinlo_redirect')") is None


def test_signup_creator_flow_to_onboarding(browser):
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    stub_destinations(page)
    page.route("**/seller/onboarding", lambda r: r.fulfill(status=200, content_type="text/html", body="<p>onboarding</p>"))
    sign_in_on_verify(page, ME_PENDING)
    page.goto(f"{BASE_URL}/signup")
    page.locator("#btnChooseCreator").click()
    assert page.locator("#jnSw").get_attribute("data-side") == "be"
    page.wait_for_timeout(650)
    assert "Claim your founding spot" in page.locator("#creatorTitle").inner_text()
    assert page.locator("#creatorGoogleBtn").get_attribute("href") == "/api/auth/google?intent=creator"
    page.locator("#creatorEmail").fill("director@visuals.co")
    page.locator("#creatorSendCodeBtn").click()
    page.locator("#creatorStep2").wait_for(state="visible")
    for i, d in enumerate("123456"):
        page.locator("#creatorOtpGrid input").nth(i).fill(d)
    page.locator("#creatorStep3").wait_for(state="visible")
    assert page.evaluate("localStorage.getItem('kinlo_intent')") == "creator"
    assert page.locator("#creatorName").input_value() == "Maya Chen"
    page.locator("#creatorName").fill("Marcus Vance")
    page.locator("#dobMonth").select_option("05")
    page.locator("#dobDay").select_option("15")
    page.locator("#dobYear").select_option("1998")
    with page.expect_request("**/api/profile") as req:
        page.locator("#creatorSaveAboutBtn").click()
    assert json.loads(req.value.post_data) == {"display_name": "Marcus Vance", "date_of_birth": "1998-05-15"}
    page.locator("#creatorStepDone").wait_for(state="visible")
    assert "Set up your profile" in page.locator("#creatorOnboardingLink").inner_text()
    page.wait_for_url("**/seller/onboarding")


def test_creator_under_18_comes_from_the_server(browser):
    """An adult birth date the server refuses shows the under-age screen: the server decides."""
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    page.route("**/api/me", json_route(ME_PENDING))
    page.route("**/api/profile", json_route({"error": "age_restricted"}, 403))
    page.goto(f"{BASE_URL}/signup?intent=creator")
    page.locator("#creatorStep3").wait_for(state="visible")
    page.locator("#dobMonth").select_option("05")
    page.locator("#dobDay").select_option("15")
    page.locator("#dobYear").select_option("1990")
    assert page.locator("#creatorDobHint").is_hidden()
    page.locator("#creatorSaveAboutBtn").click()
    page.locator("#creatorStepUnderage").wait_for(state="visible")
    assert "18" in page.locator("#creatorStepUnderage").inner_text()


def test_creator_16_saved_by_server_still_sees_under_age_screen(browser):
    """The server saves 13-17 (age_gate passed); creators must be 18, so the page stops after the save."""
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    stub_destinations(page)
    page.route("**/seller/onboarding", lambda r: r.fulfill(status=200, content_type="text/html", body="<p>onboarding</p>"))
    page.route("**/api/me", json_route(ME_PENDING))
    page.route("**/api/profile", json_route({"ok": True}))
    page.goto(f"{BASE_URL}/signup?intent=creator")
    page.locator("#creatorStep3").wait_for(state="visible")
    year = str(page.evaluate("new Date().getFullYear()") - 16)
    page.locator("#dobMonth").select_option("01")
    page.locator("#dobDay").select_option("01")
    page.locator("#dobYear").select_option(year)
    assert page.locator("#creatorDobHint").is_visible()
    with page.expect_request("**/api/profile"):
        page.locator("#creatorSaveAboutBtn").click()
    page.locator("#creatorStepUnderage").wait_for(state="visible")
    assert page.locator("#creatorStepDone").is_hidden()
    page.wait_for_timeout(1200)  # the done step would move on after 900 ms
    assert "/signup" in page.url


def _birth(page, age):
    """Month, day, year strings for someone `age` today (birthday a few days ago)."""
    return page.evaluate("""(age) => {
      const d = new Date(); d.setDate(d.getDate() - 3); d.setFullYear(d.getFullYear() - age);
      if (d.getDate() > 28) d.setDate(28);
      const p = (n) => String(n).padStart(2, '0');
      return [p(d.getMonth() + 1), p(d.getDate()), String(d.getFullYear())];
    }""", age)


@pytest.mark.parametrize("age,step", [(12, "#creatorStepUnderage"), (15, "#creatorStepUnderage"), (18, "#creatorStepDone")])
def test_creator_age_with_real_dev_server_answer(browser, age, step):
    """dev_server.py answers like complete_profile: under 13 -> 403, 13 and over -> 200. Creators need 18."""
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    page.route("**/seller/onboarding", lambda r: r.fulfill(status=200, content_type="text/html", body="<p>onboarding</p>"))
    page.route("**/api/me", json_route(ME_PENDING))
    answers = []
    page.on("response", lambda r: answers.append(r.status) if r.url.endswith("/api/profile") else None)
    page.goto(f"{BASE_URL}/signup?intent=creator")
    page.locator("#creatorStep3").wait_for(state="visible")
    m, d, y = _birth(page, max(age, 14))
    if age < 14:
        # The year list starts at 14 years ago, so send the younger date to the real dev server answer.
        real = "-".join(_birth(page, age)[i] for i in (2, 0, 1))

        def younger(route):
            body = json.loads(route.request.post_data)
            route.continue_(post_data=json.dumps(dict(body, date_of_birth=real)))
        page.route("**/api/profile", younger)
    page.locator("#creatorName").fill("Some Person")
    page.locator("#dobYear").select_option(y)
    page.locator("#dobMonth").select_option(m)
    page.locator("#dobDay").select_option(d)
    page.locator("#creatorSaveAboutBtn").click()
    page.locator(step).wait_for(state="visible")
    assert answers == [403 if age < 13 else 200]
    if age >= 18:
        page.wait_for_url(f"{BASE_URL}/seller/onboarding")
    else:
        assert page.locator("#creatorStepDone").is_hidden()


def test_signup_direct_intent_urls(browser):
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    page.goto(f"{BASE_URL}/signup?intent=client")
    assert page.locator("#jnSw").get_attribute("data-side") == "hire"
    page.goto(f"{BASE_URL}/signup?intent=creator")
    assert page.locator("#jnSw").get_attribute("data-side") == "be"
    page.goto(f"{BASE_URL}/signup?intent=login")
    page.wait_for_url("**/login")
    assert page.locator("#loginEmail").count() == 1


def test_wrong_code_is_rejected_on_login(browser):
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    login_with_code(page, code="000000")
    page.wait_for_function("document.getElementById('msgLoginCode').textContent.length > 0")
    assert "isn't right" in page.locator("#msgLoginCode").inner_text()
    assert "is-on" not in (page.locator("#stepLoginDone").get_attribute("class") or "")
    assert page.url.endswith("/login")


def test_wrong_code_is_rejected_on_creator_signup(browser):
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    page.goto(f"{BASE_URL}/signup?intent=creator")
    page.locator("#creatorEmail").fill("maker@visuals.co")
    page.locator("#creatorSendCodeBtn").click()
    page.locator("#creatorStep2").wait_for(state="visible")
    for i, d in enumerate("999999"):
        page.locator("#creatorOtpGrid input").nth(i).fill(d)
    page.wait_for_function("document.getElementById('creatorMsg2').textContent.length > 0")
    assert page.locator("#creatorStep3").is_hidden()


def test_honeypot_sends_nothing(browser):
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    calls = []
    page.on("request", lambda r: calls.append(r.url) if "/api/auth/otp" in r.url else None)
    page.goto(f"{BASE_URL}/login")
    page.evaluate("document.querySelector('#loginEmailForm input[name=company_website]').value = 'spam.biz'")
    page.locator("#loginEmail").fill("bot@spam.biz")
    page.locator("#loginSendCodeBtn").click()
    page.locator("#stepLoginCode.is-on").wait_for()
    assert calls == []


def test_back_from_google_creator_skips_to_name_and_dob(browser):
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    page.route("**/api/me", json_route(ME_PENDING))
    page.goto(f"{BASE_URL}/signup?intent=creator")
    page.locator("#creatorStep3").wait_for(state="visible")
    assert page.locator("#creatorStep1").is_hidden()
    assert page.locator("#creatorName").input_value() == "Maya Chen"


def test_back_from_google_client_goes_home(browser):
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    stub_destinations(page)
    page.route("**/api/me", json_route(ME_PENDING))
    page.goto(f"{BASE_URL}/signup?intent=client")
    page.wait_for_url("**/seeker/dashboard")


def test_back_from_google_restores_stored_redirect(browser):
    """Login stores ?redirect= before leaving for Google; Google returns to /signup?intent=…, which uses it."""
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    stub_destinations(page)
    signed_in = {"v": False}
    seen = []
    page.route("**/api/me", lambda r: r.fulfill(
        status=200 if signed_in["v"] else 401, content_type="application/json",
        body=json.dumps(me_mock("client") if signed_in["v"] else {"error": "unauthenticated"})))

    def google(route):
        # signing in records no intent; the server then returns to /signup?intent=client (nextForIntent(null))
        seen.append(route.request.url)
        signed_in["v"] = True
        route.fulfill(status=302, headers={"Location": f"{BASE_URL}/signup?intent=client"})

    page.route("**/api/auth/google**", google)
    page.goto(f"{BASE_URL}/login?redirect=%2Fc%2Fmaya-films")
    assert page.evaluate("sessionStorage.getItem('kinlo_redirect')") == "/c/maya-films"
    page.locator("#googleLoginBtn").click()
    page.wait_for_url("**/c/maya-films")
    assert page.evaluate("sessionStorage.getItem('kinlo_redirect')") is None
    assert seen and "intent=" not in seen[0]


def test_back_from_google_creator_with_status_goes_to_status_home(browser):
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    stub_destinations(page)
    page.route("**/api/me", json_route(me_mock("creator-applied")))
    page.goto(f"{BASE_URL}/signup?intent=creator")
    page.wait_for_url("**/seller/pending-review")


def test_signup_leaves_client_birth_date_to_the_consent_gate(browser):
    """A client whose birth date is required goes home; the consent gate there asks for it, not sign-up."""
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    stub_destinations(page)
    me = dict(ME_PENDING, profile={"display_name": "Sam", "age_gate": "pending", "dob_required": True})
    page.route("**/api/me", json_route(me))
    page.goto(f"{BASE_URL}/signup?intent=client")
    page.wait_for_url("**/seeker/dashboard")


def test_login_shows_google_error(browser):
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    page.goto(f"{BASE_URL}/login?error=sign_in_failed&redirect=%2Fsaved")
    assert "Google sign-in didn't work" in page.locator("#msgLoginStart").inner_text()
    assert "error=" not in page.url
    assert "redirect=%2Fsaved" in page.url


@pytest.mark.parametrize("code,text", [
    ("rate_limited", "Too many sign-in attempts from your network"),
    ("sign_in_unavailable", "Google sign-in isn't available right now"),
    ("constructor", "Something went wrong signing you in"),
])
def test_login_shows_google_route_errors(browser, code, text):
    page = browser.new_page(viewport={"width": 390, "height": 844})
    page.goto(f"{BASE_URL}/login?error={code}")
    assert text in page.locator("#msgLoginStart").inner_text()
    assert "error=" not in page.url
    page.close()


def test_dob_only_offers_real_days(browser):
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    page.route("**/api/me", json_route(ME_PENDING))
    page.goto(f"{BASE_URL}/signup?intent=creator")
    page.locator("#creatorStep3").wait_for(state="visible")
    page.select_option("#dobDay", "31")
    page.select_option("#dobMonth", "02")
    assert page.locator("#dobDay").input_value() == ""
    assert page.locator("#dobDay option[value='30']").is_disabled()
    page.select_option("#dobYear", "2001")
    assert page.locator("#dobDay option[value='29']").is_disabled()
    page.select_option("#dobYear", "2000")
    assert not page.locator("#dobDay option[value='29']").is_disabled()


# ── Login: where people go afterwards ────────────────────────────────────────

HOME_BY_ME = [
    ("client", "/seeker/dashboard"),
    ("terms-outdated", "/seeker/dashboard"),
    ("admin", "/admin/queue"),
    ("creator-onboarding", "/seller/onboarding"),
    ("creator-applied", "/seller/pending-review"),
    ("creator-rejected", "/seller/reapply"),
    ("creator-approved", "/seller/activate"),
    ("creator-canceled", "/seller/activate"),
    ("creator-hidden_payment", "/seller/activate"),
    ("creator-trialing", "/seller/dashboard"),
    ("creator-active", "/seller/dashboard"),
    ("creator-past_due", "/seller/dashboard"),
    ("creator-hidden_admin", "/seller/dashboard"),
]


@pytest.mark.parametrize("variant,home", HOME_BY_ME)
def test_login_goes_to_home_for_each_me(browser, variant, home):
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    stub_destinations(page)
    page.route("**/seller/onboarding", lambda r: r.fulfill(status=200, content_type="text/html", body="<p>onboarding</p>"))
    sign_in_on_verify(page, me_mock(variant))
    login_with_code(page)
    page.wait_for_url(f"**{home}")


def test_login_honours_safe_redirect(browser):
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    stub_destinations(page)
    sign_in_on_verify(page, me_mock("client"))
    login_with_code(page, "?redirect=%2Fseeker%2Fmessages%2Fabc%3Fi%3D2")
    page.wait_for_url("**/seeker/messages/abc?i=2")


@pytest.mark.parametrize("bad", [
    "//evil.com", "https://evil.com", "http://evil.com/x", "/\\evil.com", "\\\\evil.com", "javascript:alert(1)",
    "evil.com", "/\t/evil.com", " //evil.com", "/login", "/signup?intent=client", "/api/auth/google",
])
def test_login_ignores_open_redirects(browser, bad):
    from urllib.parse import quote
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    stub_destinations(page)
    sign_in_on_verify(page, me_mock("client"))
    login_with_code(page, "?redirect=" + quote(bad, safe=""))
    page.wait_for_url("**/seeker/dashboard")
    assert page.url.startswith(BASE_URL)


def test_login_uses_redirect_stored_by_a_public_page(browser):
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    stub_destinations(page)
    sign_in_on_verify(page, me_mock("client"))
    page.goto(f"{BASE_URL}/terms")
    page.evaluate("sessionStorage.setItem('kinlo_redirect', '/c/maya-films#ask')")
    login_with_code(page)
    page.wait_for_url("**/c/maya-films#ask")


def test_login_ignores_unsafe_stored_redirect(browser):
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    stub_destinations(page)
    sign_in_on_verify(page, me_mock("client"))
    page.goto(f"{BASE_URL}/terms")
    page.evaluate("sessionStorage.setItem('kinlo_redirect', '//evil.com')")
    login_with_code(page)
    page.wait_for_url("**/seeker/dashboard")


def test_login_google_button_keeps_creator_intent(browser):
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    page.goto(f"{BASE_URL}/terms")
    page.evaluate("localStorage.setItem('kinlo_intent', 'creator')")
    page.goto(f"{BASE_URL}/login")
    assert page.locator("#googleLoginBtn").get_attribute("href") == "/api/auth/google?intent=creator"
    page.goto(f"{BASE_URL}/login?intent=client")
    assert page.locator("#googleLoginBtn").get_attribute("href") == "/api/auth/google?intent=client"


@pytest.mark.parametrize("variant,text", [
    ("rate_limited", "Too many attempts"),
    ("bot_check_failed", "confirm you're a person"),
    ("bot_check_unavailable", "bot check isn't answering"),
    ("bad_origin", "reload the page"),
    ("invalid_input", "check what you entered"),
])
def test_login_shows_the_right_message_for_each_send_error(browser, variant, text):
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    page.route("**/api/auth/otp", lambda r: r.continue_(headers={**r.request.headers, "x-mock": variant}))
    page.goto(f"{BASE_URL}/login")
    page.locator("#loginEmail").fill("person@example.com")
    page.locator("#loginSendCodeBtn").click()
    page.wait_for_function("document.getElementById('msgLoginStart').textContent.length > 0")
    assert text in page.locator("#msgLoginStart").inner_text()
    assert "is-on" in page.locator("#stepLoginStart").get_attribute("class")


def test_login_shows_rate_limit_on_verify(browser):
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    page.route("**/api/auth/verify", lambda r: r.continue_(headers={**r.request.headers, "x-mock": "rate_limited"}))
    login_with_code(page)
    page.wait_for_function("document.getElementById('msgLoginCode').textContent.length > 0")
    assert "Too many attempts" in page.locator("#msgLoginCode").inner_text()


def test_login_verify_answer_with_next_still_goes_home(browser):
    """The server's `next` (/signup?intent=…) is for Google; after a code, home comes from /api/me."""
    page = browser.new_page(viewport={"width": 1280, "height": 900})
    stub_destinations(page)
    state = sign_in_on_verify(page, me_mock("creator-trialing"))
    page.unroute("**/api/auth/verify")

    def verify(route):
        state["in"] = True
        route.continue_(headers={**route.request.headers, "x-mock": "next-creator"})

    page.route("**/api/auth/verify", verify)
    login_with_code(page, code="111111")
    page.wait_for_url("**/seller/dashboard")


@pytest.mark.parametrize("path", ["/login", "/signup"])
def test_auth_pages_fit_a_phone(browser, path):
    page = browser.new_page(viewport={"width": 390, "height": 844})
    page.goto(f"{BASE_URL}{path}")
    page.wait_for_timeout(200)
    assert page.evaluate("document.documentElement.scrollWidth") <= 390
