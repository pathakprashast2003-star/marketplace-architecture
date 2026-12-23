import os
from playwright.sync_api import sync_playwright

BASE_URL = os.environ.get("KINLO_BASE_URL", "http://localhost:3000")


def test_explore_to_creator_navigation_and_404():
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome", headless=True)

        # 1. Desktop Explore -> Profile Navigation (live creators from GET /api/creators)
        page = browser.new_page(viewport={"width": 1280, "height": 800})
        page.goto(f"{BASE_URL}/explore", wait_until="networkidle")
        first_card = page.locator(".dir-card").first
        first_name = first_card.locator(".ws-name").inner_text().strip()
        first_card.locator(".ws-stage").click()
        page.wait_for_url("**/c/*")
        page.locator(".cpx-title").wait_for()
        assert page.locator(".cpx-title").inner_text().strip() == first_name

        # 2. Check 404 view on unknown slug
        page.goto(f"{BASE_URL}/c/unknown-creator-xyz", wait_until="networkidle")
        assert "couldn't find that creator" in page.locator(".cpx-title").inner_text().lower()
        browse_all_btn = page.locator(".cpx-missing a")
        assert browse_all_btn.is_visible()
        browse_all_btn.click()
        page.wait_for_url("**/explore")

        # 3. Mobile Viewport Layout Verification
        mobile_page = browser.new_page(viewport={"width": 375, "height": 812})
        mobile_page.goto(f"{BASE_URL}/c/maya-films", wait_until="networkidle")
        assert mobile_page.locator(".cpx-title").is_visible()
        assert mobile_page.locator(".cpx-dock").is_visible()

        # 4. Other live profiles
        for slug in ["north-sky-aerial", "clay-and-kiln"]:
            page.goto(f"{BASE_URL}/c/{slug}", wait_until="networkidle")
            assert page.locator(".cpx-title").is_visible()
            assert page.locator(".cpx-facts-grid").is_visible()

        browser.close()
