"""CSP prep: no inline event handlers and no javascript: URLs in anything the site serves.

Scans the files nexus-backend/scripts/sync-frontend.mjs copies (its PAGES and FOLDERS lists) for markup with an
on<event>= attribute, in .html files and in HTML strings built in .js files, so a Content-Security-Policy
without 'unsafe-inline' does not break a click. Setting a handler from code (img.onerror = fn,
addEventListener) is fine and is not matched. No server needed.
"""
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

PAGES = [
    "index.html", "explore.html", "creator.html", "pricing.html", "login.html", "signup.html",
    "seller_onboarding.html", "app.html", "not-found.html", "terms.html", "privacy.html", "unsubscribe.html",
]
FOLDERS = ["js", "css", "seller", "seeker", "admin", "assets/react-footer", "assets/react-pricing"]

# A tag (<img ... onerror=, <button onclick=) with an on<event>= attribute, in markup or an HTML string.
HANDLER_ATTR = re.compile(r"<[a-zA-Z][\w:-]*(?:\s[^<>]*?)?[\s\"'/]on[a-z]+\s*=", re.S)
# javascript: as a link / src / action / formaction target.
JS_URL = re.compile(r"""(?:href|src|action|formaction|xlink:href)\s*=\s*["'`]?\s*javascript:""", re.I)
# setAttribute('onclick', ...) builds the same inline handler from code.
SET_ATTR = re.compile(r"""setAttribute\(\s*["']on[a-z]+["']""")


def served_files():
    files = [os.path.join(ROOT, p) for p in PAGES]
    for folder in FOLDERS:
        for base, _, names in os.walk(os.path.join(ROOT, folder)):
            for n in names:
                if n.endswith((".html", ".js")) and not n.startswith("."):
                    files.append(os.path.join(base, n))
    return [f for f in files if os.path.isfile(f)]


# Minified third-party code: React DOM feature-tests support for the oninput attribute; not our markup.
ALLOWED_SET_ATTR = {"assets/react-footer/nexus-footer-section.js", "assets/react-pricing/nexus-pricing-section.js"}


def test_scans_the_served_files():
    rel = {os.path.relpath(f, ROOT) for f in served_files()}
    assert "index.html" in rel and "js/kinlo-app.js" in rel and "seller/thread.html" in rel
    assert "seeker/client-thread.js" in rel and "js/page-actions.js" in rel


def test_no_inline_event_handler_attributes():
    found = []
    for f in served_files():
        text = open(f, encoding="utf-8", errors="replace").read()
        rel = os.path.relpath(f, ROOT)
        for m in HANDLER_ATTR.finditer(text):
            line = text.count("\n", 0, m.start()) + 1
            found.append(f"{rel}:{line}: {m.group(0)[-80:]!r}")
        if rel not in ALLOWED_SET_ATTR:
            for m in SET_ATTR.finditer(text):
                found.append(f"{rel}:{text.count(chr(10), 0, m.start()) + 1}: {m.group(0)!r}")
    assert not found, "Inline event handlers (CSP will block them):\n" + "\n".join(found)


def test_no_javascript_urls():
    found = []
    for f in served_files():
        text = open(f, encoding="utf-8", errors="replace").read()
        for m in JS_URL.finditer(text):
            found.append(f"{os.path.relpath(f, ROOT)}:{text.count(chr(10), 0, m.start()) + 1}: {m.group(0)!r}")
    assert not found, "javascript: URLs:\n" + "\n".join(found)


EXTERNAL_SCRIPT = re.compile(r"""<script\b[^>]*\bsrc\s*=\s*["']?(https?:)?//([^/"'\s>]+)""", re.I)


def test_no_external_scripts_except_turnstile():
    """The production CSP allows scripts only from this site and challenges.cloudflare.com (Turnstile)."""
    found = []
    for f in served_files():
        if not f.endswith(".html"):
            continue
        text = open(f, encoding="utf-8", errors="replace").read()
        for m in EXTERNAL_SCRIPT.finditer(text):
            if m.group(2).lower() != "challenges.cloudflare.com":
                found.append(f"{os.path.relpath(f, ROOT)}: {m.group(0)!r}")
    assert not found, "External scripts the CSP blocks:\n" + "\n".join(found)


def test_pattern_catches_the_usual_forms():
    for bad in ['<img src="x" onerror="go()">', "'<img alt=\"\" onerror=\"this.remove()\">'", "<button\n  onclick='a()'>",
                '<link rel="stylesheet" media="print" onload="this.media=\'all\'">', '<a href="#"onclick="x()">']:
        assert HANDLER_ATTR.search(bad), bad
    for ok in ["img.onerror = function () {}", "reader.onload = (evt) => {}", '<button data-action="founding">',
               "if (a < b) x.onload = f;", '<a href="/c/x" data-online="1">']:
        assert not HANDLER_ATTR.search(ok), ok
    assert JS_URL.search('<a href="javascript:void(0)">') and not JS_URL.search("// javascript: links go to the default")
