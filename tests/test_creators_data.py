import os
import pytest
from playwright.sync_api import sync_playwright

BASE_URL = os.environ.get("KINLO_BASE_URL", "http://localhost:3000")

def test_kinlo_creators_schema():
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome", headless=True)
        page = browser.new_page()
        page.goto(f"{BASE_URL}/creator.html?slug=marcus-vance")
        creators = page.evaluate("() => window.KINLO_CREATORS")
        assert len(creators) == 34
        for c in creators:
            assert "gear" in c and isinstance(c["gear"], list) and len(c["gear"]) >= 3
            assert "trust" not in c   # no invented ratings, reviews or billing figures
            assert "links" not in c   # no placeholder social links
            assert "gallery" in c and isinstance(c["gallery"], list) and len(c["gallery"]) == 4
            for g in c["gallery"]:
                assert "src" in g and "caption" in g and "credit" in g
        browser.close()
