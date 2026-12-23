"""billing.current_period_end from GET /api/me: "Renews on <date>" / "Ends on <date>" on billing and the dashboard.

Shown for active and past_due when the date is there; null (or unreadable) falls back to the old wording.
"""
import json
import os
import re

import pytest
from playwright.sync_api import sync_playwright

BASE_URL = os.environ.get("KINLO_BASE_URL", "http://localhost:3000")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
END = "2027-02-14T12:00:00.000Z"
END_TEXT = "Feb 14, 2027"


@pytest.fixture(scope="module")
def browser():
    with sync_playwright() as p:
        b = p.chromium.launch()
        yield b
        b.close()


def me(variant, period_end, cancel=False):
    with open(os.path.join(ROOT, "mocks", "GET", "api__me--" + variant + ".json")) as f:
        body = json.load(f)["body"]
    body["billing"]["current_period_end"] = period_end
    body["billing"]["cancel_at_period_end"] = cancel
    return body


def open_with(browser, body, path):
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    page = ctx.new_page()
    page.errors = []
    page.on("pageerror", lambda e: page.errors.append(str(e)))
    page.route(re.compile(r".*/api/me(\?.*)?$"), lambda r: r.fulfill(status=200, content_type="application/json",
                                                                     body=json.dumps(body)))
    page.goto(BASE_URL + path)
    page.wait_for_function("document.documentElement.dataset.guard === 'ok'")
    return ctx, page


def renewal_fact(page):
    """(term, value) of the #nextRenewal fact, or None."""
    dd = page.locator("#facts #nextRenewal")
    if not dd.count():
        return None
    return dd.evaluate("d => [d.previousElementSibling.textContent, d.textContent]")


@pytest.mark.parametrize("variant", ["creator-active", "creator-past_due"])
@pytest.mark.parametrize("cancel,term", [(False, "Renews on"), (True, "Ends on")])
def test_billing_shows_the_date(browser, variant, cancel, term):
    ctx, page = open_with(browser, me(variant, END, cancel), "/seller/billing")
    assert renewal_fact(page) == [term, END_TEXT]
    assert page.errors == []
    ctx.close()


@pytest.mark.parametrize("period_end", [None, "", "not-a-date"])
def test_billing_active_without_a_date_keeps_the_old_text(browser, period_end):
    ctx, page = open_with(browser, me("creator-active", period_end), "/seller/billing")
    assert renewal_fact(page) == ["Renews", "Every month, automatically"]
    ctx.close()
    ctx, page = open_with(browser, me("creator-active", period_end, cancel=True), "/seller/billing")
    assert renewal_fact(page) == ["Renews", "No, it ends at the end of this billing period"]
    ctx.close()


def test_billing_past_due_without_a_date_has_no_renewal_line(browser):
    ctx, page = open_with(browser, me("creator-past_due", None), "/seller/billing")
    assert renewal_fact(page) is None
    assert page.locator("#pastDue").is_visible()
    ctx.close()


@pytest.mark.parametrize("cancel", [False, True])
def test_billing_trialing_keeps_the_trial_wording(browser, cancel):
    ctx, page = open_with(browser, me("creator-trialing", END, cancel), "/seller/billing")
    assert renewal_fact(page) == ["Subscription ends" if cancel else "First charge", "Mar 20, 2027"]
    assert "Renews on" not in page.locator("#facts").inner_text()
    ctx.close()


@pytest.mark.parametrize("variant", ["creator-hidden_admin", "creator-hidden_payment", "creator-canceled",
                                     "creator-approved"])
def test_billing_other_statuses_show_no_date(browser, variant):
    ctx, page = open_with(browser, me(variant, END), "/seller/billing")
    facts = page.locator("#facts").inner_text()
    assert "Renews on" not in facts and "Ends on" not in facts and END_TEXT not in facts
    ctx.close()


@pytest.mark.parametrize("variant", ["creator-active", "creator-past_due"])
@pytest.mark.parametrize("cancel,text", [(False, "Renews on"), (True, "Ends on")])
def test_dashboard_shows_the_date(browser, variant, cancel, text):
    ctx, page = open_with(browser, me(variant, END, cancel), "/seller/dashboard")
    assert (text + " " + END_TEXT + ".") in page.locator("#sub").inner_text()
    assert page.errors == []
    ctx.close()


@pytest.mark.parametrize("variant,period_end", [("creator-active", None), ("creator-past_due", None),
                                                ("creator-active", "not-a-date"), ("creator-trialing", END),
                                                ("creator-hidden_admin", END)])
def test_dashboard_without_a_date_or_other_status_keeps_the_old_text(browser, variant, period_end):
    ctx, page = open_with(browser, me(variant, period_end), "/seller/dashboard")
    sub = page.locator("#sub").inner_text()
    assert "Renews on" not in sub and "Ends on" not in sub
    assert sub.startswith({"creator-active": "Your profile is live.", "creator-past_due": "Your profile is live, but",
                           "creator-trialing": "Your profile is live and", "creator-hidden_admin": "Your profile is hidden"}[variant])
    ctx.close()


def test_default_mocks_carry_the_field():
    for variant in ["creator-active", "creator-past_due", "creator-trialing", "creator-approved", "creator-canceled"]:
        with open(os.path.join(ROOT, "mocks", "GET", "api__me--" + variant + ".json")) as f:
            assert "current_period_end" in json.load(f)["body"]["billing"]
