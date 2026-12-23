import os
from playwright.sync_api import sync_playwright

BASE_URL = os.environ.get("KINLO_BASE_URL", "http://localhost:3000")


def test_packages_and_inquiry_flow():
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome", headless=True)
        page = browser.new_page(viewport={"width": 1280, "height": 900})
        page.goto(f"{BASE_URL}/c/maya-films", wait_until="networkidle")

        # Services from the backend
        services = page.locator(".cpx-svc-row")
        assert services.count() == 2

        # "Ask" on a service opens the request form with the service named
        services.nth(0).locator("button[data-request]").click()
        modal = page.locator("#inquiryModal")
        modal.wait_for()
        assert modal.is_visible()
        assert page.locator("#inqMessage").input_value().startswith("Wedding film")

        # Close with the x
        page.locator(".kp-modal .nx-modal-close").click()
        page.wait_for_timeout(200)
        assert page.locator("#inquiryModal").count() == 0

        # The side card's button opens it too; Escape closes
        page.locator(".cpx-card button[data-request]").click()
        page.locator("#inquiryModal").wait_for()
        page.keyboard.press("Escape")
        page.wait_for_timeout(200)
        assert page.locator("#inquiryModal").count() == 0
        browser.close()
