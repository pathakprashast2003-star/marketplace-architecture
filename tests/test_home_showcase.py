"""Home page showcase (js/showcase-carousel.js): real creators from GET /api/creators, else the labelled samples.

Never mixed: with one or more real creators no sample shows; with zero creators or a failed request only samples show.
"""
import json
import os
import re

import pytest
from playwright.sync_api import sync_playwright

BASE_URL = os.environ.get("KINLO_BASE_URL", "http://localhost:3000")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CREATORS_RE = re.compile(r".*/api/creators(\?.*)?$")
SAMPLE_NAMES = {"Marcus Vance", "Elena Rostova", "Valerie Laurent"}
TURNSTILE_STUB = "window.turnstile={render:function(){return 1},execute:function(){},reset:function(){}};"

with open(os.path.join(ROOT, "mocks", "GET", "api__creators.json")) as f:
    LIVE = json.load(f)["body"]
LIVE_NAMES = {c["display_name"] for c in LIVE["results"]}


@pytest.fixture(scope="module")
def browser():
    with sync_playwright() as p:
        b = p.chromium.launch()
        yield b
        b.close()


def creator(slug, name, **kw):
    c = {"id": slug, "slug": slug, "display_name": name, "headline": name + " headline", "category_slug": "film",
         "city": "Austin", "region": "TX", "works_remote": False, "starting_price_cents": 50000,
         "price_on_request": False, "avatar_path": None, "cover_path": None, "founding_number": None, "tags": [],
         "avatar_src": None, "cover_src": None}
    c.update(kw)
    return c


def home(browser, answer=None, width=1440, hold=None):
    """answer: None = the dev server mock; a dict = that JSON body; an int = that status; 'abort' = no network."""
    ctx = browser.new_context(viewport={"width": width, "height": 900})
    ctx.route("https://challenges.cloudflare.com/**", lambda r: r.fulfill(status=200, content_type="text/javascript",
                                                                         body=TURNSTILE_STUB))
    ctx.route("https://fonts.googleapis.com/**", lambda r: r.fulfill(status=200, content_type="text/css", body=""))
    page = ctx.new_page()
    page.errors = []
    page.api = []
    page.on("pageerror", lambda e: page.errors.append(str(e)))
    page.on("request", lambda r: page.api.append(r.url) if CREATORS_RE.match(r.url) else None)

    def handler(route):
        if hold is not None:
            return hold.append(route)
        if answer == "abort":
            return route.abort()
        if isinstance(answer, int):
            return route.fulfill(status=answer, content_type="application/json", body='{"error":"server_error"}')
        if answer is None:
            return route.fallback()
        route.fulfill(status=200, content_type="application/json", body=json.dumps(answer))
    page.route(CREATORS_RE, handler)
    page.route(re.compile(r".*/broken/.*"), lambda r: r.fulfill(status=404, body="nope"))
    page.goto(BASE_URL + "/")
    return ctx, page


def settled(page):
    page.wait_for_function("!/Loading/.test(document.getElementById('dirCountBadge').textContent)")


def open_grid(page):
    page.locator("#lzGridToggle").click()
    page.locator("#dirGrid .dir-card").first.wait_for()


def names(page, sel):
    return {t.strip() for t in page.locator(sel + " .ws-name").all_text_contents()}   # parked carousel cards are hidden


def test_real_creators_replace_the_samples(browser):
    ctx, page = home(browser)
    settled(page)
    assert page.locator("#dirCountBadge").inner_text() == "3 creators"
    assert names(page, "#lzStage") == LIVE_NAMES
    open_grid(page)
    assert names(page, "#dirGrid") == LIVE_NAMES
    assert page.locator("#showcase .ws-sample").count() == 0
    assert not any(n in page.locator("#showcase").inner_text() for n in SAMPLE_NAMES)
    assert "Sample profiles" not in page.locator("#showcase .cr-sub").inner_text()
    assert page.locator("#lzStage").get_attribute("aria-label") == "Creator profiles"
    # the same unfiltered query js/explore.js starts with
    assert [u.split("/api/creators")[1] for u in page.api] == [""]
    maya = page.locator("#dirGrid .dir-card", has_text="Maya Films")
    assert maya.locator(".ws-stage img").get_attribute("src") == "/assets/card/cinema_posters/poster_0_director.webp"
    assert "From $1,500" in maya.locator(".ws-price").inner_text()
    assert "Film & video · Austin, TX" in maya.locator(".ws-kicker").text_content()
    assert "Founding #7" in maya.inner_text()
    clay = page.locator("#dirGrid .dir-card", has_text="Clay and Kiln Studio")
    assert clay.locator(".ws-stage img").count() == 0          # no cover, no avatar: no broken <img>
    assert "Price on request" in clay.inner_text()
    assert page.errors == []
    ctx.close()


def test_real_card_links_to_its_profile_by_slug(browser):
    ctx, page = home(browser)
    settled(page)
    open_grid(page)
    page.route(re.compile(r".*/c/north-sky-aerial$"), lambda r: r.fulfill(status=200, content_type="text/html",
                                                                         body="<p id=dest>ok</p>"))
    page.locator("#dirGrid .dir-card", has_text="North Sky Aerial").locator(".ws-book").click()
    page.wait_for_url("**/c/north-sky-aerial")
    ctx.close()


def test_real_spotlight_is_not_labelled_sample(browser):
    ctx, page = home(browser)
    settled(page)
    open_grid(page)
    page.locator("#dirGrid .dir-card", has_text="Maya Films").locator(".ws-stage").click()
    page.locator("#fxModal").wait_for()
    assert page.locator("#fxMK").text_content() == "Film & video"
    assert page.locator("#fxMT").inner_text() == "Maya Films"
    assert page.locator("#fxMMeta").inner_text() == "Austin, TX · From $1,500"
    assert page.locator("#fxMImg").get_attribute("src").endswith("poster_0_director.webp")
    assert page.locator("#fxMTags span").all_inner_texts() == ["Drone", "Weddings"]
    page.keyboard.press("ArrowRight")                        # next / previous stay within the real creators
    assert page.locator("#fxMT").inner_text() in LIVE_NAMES
    ctx.close()


@pytest.mark.parametrize("answer", [{"results": [], "total": 0, "page": 1, "page_size": 24}, 500, 404, "abort",
                                    {"unexpected": True}])
def test_zero_creators_or_a_failure_shows_only_samples(browser, answer):
    ctx, page = home(browser, answer)
    settled(page)
    assert re.match(r"^\d+ sample profiles · real ones at launch$", page.locator("#dirCountBadge").inner_text())
    open_grid(page)
    cards = page.locator("#dirGrid .dir-card")
    assert cards.count() == 9
    assert page.locator("#dirGrid .ws-sample").count() == 9          # every card labelled
    assert "Marcus Vance" in names(page, "#dirGrid")
    assert not (names(page, "#lzStage") | names(page, "#dirGrid")) & LIVE_NAMES
    assert "Sample profiles" in page.locator("#showcase .cr-sub").inner_text()
    cards.first.locator(".ws-stage").click()
    assert "Sample profile" in page.locator("#fxMK").text_content()
    assert page.errors == []
    ctx.close()


def test_loading_state_until_the_api_answers(browser):
    held = []
    ctx, page = home(browser, hold=held)
    page.wait_for_function("document.getElementById('dirCountBadge').textContent === 'Loading creators…'")
    assert page.locator("#lzStage .lz-card").count() == 0          # nothing (no samples) before the answer
    held[0].fulfill(status=200, content_type="application/json", body=json.dumps(LIVE))
    settled(page)
    assert page.locator("#dirCountBadge").inner_text() == "3 creators"
    assert page.locator("#lzStage .ws-sample").count() == 0
    ctx.close()


def test_broken_images_fall_back_cover_then_avatar_then_none(browser):
    body = {"results": [
        creator("a", "Cover Broken", cover_src="/broken/a-cover.webp",
                avatar_src="/assets/card/cinema_posters/pictura_cyan_director.webp"),
        creator("b", "Both Broken", cover_src="/broken/b-cover.webp", avatar_src="/broken/b-avatar.webp"),
        creator("c", "Avatar Only", avatar_src="/assets/card/cinema_posters/poster_1_drone.webp"),
    ], "total": 3, "page": 1, "page_size": 24}
    ctx, page = home(browser, body)
    settled(page)
    open_grid(page)
    a = page.locator("#dirGrid .dir-card", has_text="Cover Broken").locator(".ws-stage img")
    b = page.locator("#dirGrid .dir-card", has_text="Both Broken").locator(".ws-stage img")
    c = page.locator("#dirGrid .dir-card", has_text="Avatar Only").locator(".ws-stage img")
    page.wait_for_function("""() => [...document.querySelectorAll('#dirGrid .ws-stage img')].every(i => i.complete)""")
    page.wait_for_function("""(s) => document.querySelector(s).getAttribute('src').endsWith('pictura_cyan_director.webp')""",
                           arg="#dirGrid .dir-card:nth-child(1) .ws-stage img")
    assert a.evaluate("i => i.naturalWidth") > 0
    page.wait_for_function("(s) => document.querySelector(s).style.display === 'none'",
                           arg="#dirGrid .dir-card:nth-child(2) .ws-stage img")
    assert b.get_attribute("src") == "/broken/b-avatar.webp"
    assert c.get_attribute("src").endswith("poster_1_drone.webp")
    # the spotlight falls back the same way
    page.locator("#dirGrid .dir-card", has_text="Cover Broken").locator(".ws-stage").click()
    page.wait_for_function("document.getElementById('fxMImg').getAttribute('src').endsWith('pictura_cyan_director.webp')")
    page.locator("#fxClose").click()
    page.wait_for_function("document.getElementById('fxModal').hidden")
    page.locator("#dirGrid .dir-card", has_text="Both Broken").locator(".ws-stage").click()
    page.wait_for_function("document.getElementById('fxMImg').style.display === 'none'")
    page.locator("#fxClose").click()
    page.wait_for_function("document.getElementById('fxModal').hidden")
    page.locator("#dirGrid .dir-card", has_text="Avatar Only").locator(".ws-stage").click()
    page.wait_for_function("document.getElementById('fxMImg').style.display === ''")
    assert page.errors == []
    ctx.close()


def test_creator_text_is_escaped(browser):
    evil = '<img src=x id=pwn>'
    body = {"results": [creator("x", evil, headline=evil, city=evil, tags=[evil])], "total": 1, "page": 1,
            "page_size": 24}
    ctx, page = home(browser, body)
    settled(page)
    open_grid(page)
    assert page.locator("#pwn").count() == 0
    assert page.locator("#dirGrid .ws-name").inner_text() == evil
    assert page.locator("#dirCountBadge").inner_text() == "1 creator"
    assert re.match(r"^01 / 01 · ", page.locator("#lzStatusPill").inner_text())
    page.locator("#dirGrid .dir-card .ws-stage").click()
    assert page.locator("#fxMTags span").all_inner_texts() == [evil]
    assert page.locator("#pwn").count() == 0
    ctx.close()


def test_tabs_and_search_filter_real_creators(browser):
    body = {"results": [
        creator("f", "Film Person", category_slug="film", city="Austin"),
        creator("d", "Drone Person", category_slug="aerial", city="Denver", region="CO"),
        creator("p", "Photo Person", category_slug="photo", city="Denver", region="CO", tags=["Portraits"]),
        creator("k", "Pottery Person", category_slug="pottery", city="Austin", price_on_request=True,
                starting_price_cents=None),
    ], "total": 4, "page": 1, "page_size": 24}
    ctx, page = home(browser, body)
    settled(page)
    open_grid(page)
    page.locator('#dirTabs [data-dir-cat="aerial"]').click()
    assert names(page, "#dirGrid") == {"Drone Person"}
    page.locator('#dirTabs [data-dir-cat="art"]').click()          # "Art & Photo" includes photographers
    assert names(page, "#dirGrid") == {"Photo Person"}
    page.locator('#dirTabs [data-dir-cat="action"]').click()
    assert page.locator("#dirCountBadge").inner_text() == "No matching creators"
    assert page.locator("#dirGrid .dir-card").count() == 0
    page.locator('#dirTabs [data-dir-cat="all"]').click()
    assert page.locator("#dirCountBadge").inner_text() == "4 creators"
    page.fill("#fxQ", "denver")
    assert names(page, "#dirGrid") == {"Drone Person", "Photo Person"}
    page.fill("#fxQ", "portraits")
    assert names(page, "#dirGrid") == {"Photo Person"}
    assert page.locator("#dirCountBadge").inner_text() == "1 creator"
    assert page.errors == []
    ctx.close()


def test_creator_with_missing_optional_fields(browser):
    bare = {"id": "z", "slug": "z", "display_name": None, "category_slug": None, "city": None, "region": None,
            "starting_price_cents": None, "price_on_request": False, "tags": None}
    ctx, page = home(browser, {"results": [bare], "total": 1, "page": 1, "page_size": 24})
    settled(page)
    open_grid(page)
    card = page.locator("#dirGrid .dir-card")
    assert card.locator(".ws-name").inner_text() == "Creator"
    assert "Price on request" in card.inner_text()
    assert "null" not in card.inner_text() and "undefined" not in card.inner_text()
    page.fill("#fxQ", "x")                                         # search must not crash on missing fields
    assert page.locator("#dirCountBadge").inner_text() == "No matching creators"
    assert page.errors == []
    ctx.close()


@pytest.mark.parametrize("width", [1440, 390])
def test_showcase_fits_the_screen(browser, width):
    ctx, page = home(browser, width=width)
    settled(page)
    assert page.locator("#lzStage .lz-card").count() > 0
    assert page.evaluate("document.documentElement.scrollWidth <= window.innerWidth")
    assert page.errors == []
    ctx.close()
