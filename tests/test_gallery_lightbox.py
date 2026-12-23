import os
from playwright.sync_api import sync_playwright

BASE_URL = os.environ.get("KINLO_BASE_URL", "http://localhost:3000")


def test_work_gallery_and_lightbox():
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome", headless=True)
        page = browser.new_page(viewport={"width": 1280, "height": 900})
        page.goto(f"{BASE_URL}/c/maya-films", wait_until="networkidle")

        # No kit list: the backend has no kit data, so the section is not shown
        assert page.locator(".cpx-kit-grid").count() == 0

        # Gallery stills (approved media with an image src) and the lightbox
        shots = page.locator(".cpx-thumb")
        assert shots.count() >= 3
        shots.nth(1).click()
        lightbox = page.locator("#cpxLb")
        assert not lightbox.is_hidden()

        img_before = lightbox.locator("img").get_attribute("src")
        page.keyboard.press("ArrowRight")
        page.wait_for_timeout(100)
        img_after = lightbox.locator("img").get_attribute("src")
        assert img_before != img_after

        page.keyboard.press("Escape")
        page.wait_for_timeout(100)
        assert lightbox.is_hidden()

        # Video links open on the video site
        assert page.locator('.cpx-video-links a[href="https://vimeo.com/123456789"]').count() == 1
        browser.close()
