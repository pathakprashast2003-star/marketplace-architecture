import os
from playwright.sync_api import sync_playwright

BASE_URL = os.environ.get("KINLO_BASE_URL", "http://localhost:3000")


def test_split_hero_and_shortlist():
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome", headless=True)
        page = browser.new_page(viewport={"width": 1280, "height": 900})
        page.goto(f"{BASE_URL}/c/maya-films", wait_until="networkidle")

        # Hero identity
        assert page.locator(".cpx-title").inner_text().strip() == "Maya Films"
        assert "film & video" in page.locator(".cpx-facts-grid").inner_text().lower()
        assert page.locator(".cpx-facts-grid").is_visible()
        assert page.locator(".cpx-founding-badge").is_visible()

        # Signed out: saving keeps the creator on this device
        page.locator("#cpxSave").click()
        page.wait_for_function("() => (JSON.parse(localStorage.getItem('nexus_shortlist_v1') || '[]')).includes('maya-films')")
        assert page.locator("#cpxSave").get_attribute("aria-pressed") == "true"
        browser.close()
