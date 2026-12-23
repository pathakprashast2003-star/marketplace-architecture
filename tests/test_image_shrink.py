"""Photos are scaled down in the browser before upload (KinloApp.shrinkImage, js/kinlo-app.js).

Real images from tests/fixtures/make_images.py go through the storefront editor gallery and the onboarding form;
the signed PUT is intercepted, so the asserts look at the exact bytes the browser sent.
"""
import io
import json
import os
import re
import sys

import pytest
from PIL import Image
from playwright.sync_api import sync_playwright

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures"))
import make_images  # noqa: E402
from test_onboarding import STORAGE, STORAGE_PATH, fill_everything, record_writes, run_submit  # noqa: E402
from test_onboarding import open_page as onboarding_page  # noqa: E402

BASE_URL = os.environ.get("KINLO_BASE_URL", "http://localhost:3000")
IMG = make_images.ensure()
MAX = 8 * 1024 * 1024
SIGNED = "https://storage.example.test/object/upload/sign/media/x?token=t"


def img(name):
    return os.path.join(IMG, name)


def raw(name):
    with open(img(name), "rb") as f:
        return f.read()


def decode(buf):
    im = Image.open(io.BytesIO(buf))
    im.load()
    return im


@pytest.fixture(scope="module")
def browser():
    with sync_playwright() as p:
        b = p.chromium.launch()
        yield b
        b.close()


def editor(browser, init=None):
    ctx = browser.new_context(viewport={"width": 1440, "height": 900})
    ctx.add_cookies([{"name": "kinlo_mock", "value": "creator-trialing", "url": BASE_URL}])
    if init:
        ctx.add_init_script(init)
    page = ctx.new_page()
    page.errors = []
    page.on("pageerror", lambda e: page.errors.append(str(e)))
    log = {"upload_url": [], "put": [], "media": []}

    def upload_url(route):
        body = json.loads(route.request.post_data)
        log["upload_url"].append(body)
        route.fulfill(status=200, content_type="application/json", body=json.dumps({
            "signed_url": SIGNED, "token": "t", "storage_path": "c/" + str(len(log["upload_url"])), "method": "PUT",
            "headers": {"content-type": body["content_type"]}, "max_bytes": MAX, "expires_in": 7200}))

    def put(route):
        log["put"].append({"method": route.request.method, "type": route.request.headers.get("content-type"),
                           "body": route.request.post_data_buffer or b""})
        route.fulfill(status=200, content_type="application/json", body="{}", headers={"access-control-allow-origin": "*"})

    def media(route):
        if route.request.method != "POST":
            return route.fallback()
        log["media"].append(json.loads(route.request.post_data))
        route.fulfill(status=201, content_type="application/json", body='{"ok":true,"id":"m","status":"pending"}')

    page.route("**/api/creator/media/upload-url", upload_url)
    page.route("https://storage.example.test/**", put)
    page.route(re.compile(r".*/api/creator/media$"), media)
    page.goto(BASE_URL + "/seller/storefront-editor")
    page.wait_for_function("document.documentElement.dataset.guard === 'ok'")
    page.wait_for_function("document.getElementById('f_display_name').value === 'Maya Lin'")
    return ctx, page, log


def add_to_gallery(page, *names, done=None):
    page.set_input_files("#galleryFile", [img(n) for n in names])
    if done:
        page.locator("#uploadStatus").get_by_text(done).wait_for(timeout=30000)


def sent(log, i=0):
    """The upload-url body and the PUT for upload i, checked to agree with each other."""
    up, put = log["upload_url"][i], log["put"][i]
    assert put["method"] == "PUT"
    assert up["size"] == len(put["body"]), "size sent to upload-url must be the size of the uploaded body"
    assert up["content_type"] == put["type"]
    return up, put


# ------------------------------------------------------------------ storefront editor

def test_big_jpeg_is_shrunk_to_2000px_and_the_shrunk_bytes_are_uploaded(browser):
    ctx, page, log = editor(browser)
    add_to_gallery(page, "big.jpg", done="1 photo added")
    up, put = sent(log)
    im = decode(put["body"])
    assert up["content_type"] == "image/jpeg" and im.format == "JPEG"
    assert im.size == (2000, 1500)
    assert len(put["body"]) < len(raw("big.jpg"))
    assert log["media"] == [{"kind": "image", "storage_path": "c/1"}]
    assert page.errors == []
    ctx.close()


def test_big_webp_stays_webp_and_shrinks(browser):
    ctx, page, log = editor(browser)
    add_to_gallery(page, "big.webp", done="1 photo added")
    up, put = sent(log)
    im = decode(put["body"])
    assert up["content_type"] == "image/webp" and im.format == "WEBP"
    assert im.size == (2000, 1333)
    assert len(put["body"]) < len(raw("big.webp"))
    ctx.close()


def test_small_image_is_uploaded_untouched(browser):
    ctx, page, log = editor(browser)
    add_to_gallery(page, "small.jpg", done="1 photo added")
    up, put = sent(log)
    assert put["body"] == raw("small.jpg")
    assert up == {"content_type": "image/jpeg", "size": len(raw("small.jpg"))}
    ctx.close()


def test_png_with_transparency_stays_png_and_keeps_alpha(browser):
    ctx, page, log = editor(browser)
    add_to_gallery(page, "alpha.png", done="1 photo added")
    up, put = sent(log)
    im = decode(put["body"])
    assert up["content_type"] == "image/png" and im.format == "PNG"
    assert im.size == (2000, 1333)
    assert im.mode == "RGBA"
    assert im.getpixel((100, 600))[3] == 0          # left third still transparent
    assert im.getpixel((1900, 600))[3] == 255
    assert len(put["body"]) < len(raw("alpha.png"))
    ctx.close()


def test_exif_rotated_photo_is_uploaded_the_right_way_up(browser):
    ctx, page, log = editor(browser)
    add_to_gallery(page, "exif6.jpg", done="1 photo added")
    _, put = sent(log)
    im = decode(put["body"])
    # stored 3000x2000 + Orientation 6 = shown 2000x3000: the shrunk copy is portrait, red on top
    assert im.size == (1333, 2000)
    assert (im.getexif().get(0x0112) or 1) == 1        # no rotation left for anyone to apply twice
    top, bottom = im.getpixel((666, 100)), im.getpixel((666, 1900))
    assert top[0] > 180 and top[2] < 80, top
    assert bottom[2] > 180 and bottom[0] < 80, bottom
    ctx.close()


def test_result_not_smaller_keeps_the_original(browser):
    ctx, page, log = editor(browser)
    add_to_gallery(page, "lowq.jpg", done="1 photo added")
    _, put = sent(log)
    assert put["body"] == raw("lowq.jpg")
    assert decode(put["body"]).size == (2400, 1800)
    ctx.close()


def test_corrupted_file_keeps_the_original_and_shows_the_server_message(browser):
    ctx, page, log = editor(browser)
    page.unroute(re.compile(r".*/api/creator/media$"))
    page.route(re.compile(r".*/api/creator/media$"), lambda r: r.fulfill(
        status=400, content_type="application/json", body='{"error":"invalid_input"}'))
    add_to_gallery(page, "corrupt.jpg")
    page.locator("#galleryError").get_by_text("That image wasn\u2019t accepted. Use a JPEG, PNG or WebP up to 8 MB.",
                                              exact=False).wait_for()
    _, put = sent(log)
    assert put["body"] == raw("corrupt.jpg")
    assert page.errors == []
    ctx.close()


def test_over_8mb_that_cannot_shrink_is_refused_before_asking(browser):
    ctx, page, log = editor(browser)
    assert len(raw("noise9mb.png")) > MAX
    add_to_gallery(page, "noise9mb.png")
    page.locator("#galleryError").get_by_text("Images must be 8 MB or smaller.", exact=False).wait_for(timeout=30000)
    assert log["upload_url"] == [] and log["put"] == []
    ctx.close()


def test_over_8mb_original_that_shrinks_under_8mb_is_accepted(browser):
    """The 8 MB limit is the server's limit on what is sent, so it applies to the shrunk copy."""
    ctx, page, log = editor(browser)
    assert len(raw("big9mb.jpg")) > MAX
    add_to_gallery(page, "big9mb.jpg", done="1 photo added")
    up, put = sent(log)
    assert up["size"] <= MAX
    assert decode(put["body"]).size == (2000, 1500)
    ctx.close()


def test_several_files_each_get_their_own_treatment(browser):
    ctx, page, log = editor(browser)
    add_to_gallery(page, "big.jpg", "small.jpg", "noise9mb.png", "alpha.png")
    page.locator("#uploadStatus").get_by_text("3 photos added").wait_for(timeout=30000)
    assert "noise9mb.png: Images must be 8 MB or smaller." in page.locator("#galleryError").inner_text()
    assert [u["content_type"] for u in log["upload_url"]] == ["image/jpeg", "image/jpeg", "image/png"]
    for i in range(3):
        sent(log, i)
    assert decode(log["put"][0]["body"]).size == (2000, 1500)
    assert log["put"][1]["body"] == raw("small.jpg")
    assert decode(log["put"][2]["body"]).size == (2000, 1333)
    ctx.close()


def test_wrong_type_is_refused_with_the_old_message(browser):
    ctx, page, log = editor(browser)
    page.set_input_files("#galleryFile", files=[{"name": "a.gif", "mimeType": "image/gif", "buffer": b"GIF89a"}])
    page.locator("#galleryError").get_by_text("Use a JPEG, PNG or WebP image.", exact=False).wait_for()
    assert log["upload_url"] == []
    ctx.close()


def test_no_createimagebitmap_uploads_the_original(browser):
    ctx, page, log = editor(browser, init="delete window.createImageBitmap;")
    add_to_gallery(page, "big.jpg", done="1 photo added")
    _, put = sent(log)
    assert put["body"] == raw("big.jpg")
    ctx.close()


def test_canvas_encode_failure_uploads_the_original(browser):
    ctx, page, log = editor(browser, init="HTMLCanvasElement.prototype.toBlob = function (cb) { cb(null); };")
    add_to_gallery(page, "big.jpg", done="1 photo added")
    _, put = sent(log)
    assert put["body"] == raw("big.jpg")
    ctx.close()


def test_shrink_helper_never_rejects(browser):
    ctx, page, _ = editor(browser)
    out = page.evaluate("""async () => {
        const r = [];
        for (const f of [null, undefined, new File([], 'e.jpg', {type: 'image/jpeg'}),
                         new File(['x'], 'a.gif', {type: 'image/gif'}), new File(['notanimage'], 'b.png', {type: 'image/png'})]) {
            const got = await KinloApp.shrinkImage(f);
            r.push(got === f);
        }
        return r;
    }""")
    assert out == [True] * 5
    ctx.close()


# ------------------------------------------------------------------ onboarding

def test_onboarding_shrinks_the_photo_before_upload(browser):
    page = onboarding_page(browser, "creator-onboarding")
    puts = []

    def storage(route):
        puts.append(route.request.post_data_buffer)
        route.fulfill(status=200, content_type="application/json", body='{"Key":"media/x"}')

    page.route(STORAGE, storage)
    writes = record_writes(page)
    fill_everything(page, with_photo=False)
    page.locator("#obFileInput").set_input_files([img("big.jpg"), img("small.jpg")])
    page.locator("#obThumbs .ob-thumb").nth(1).wait_for(state="attached", timeout=30000)
    run_submit(page)
    page.wait_for_url("**/seller/pending-review", timeout=30000)
    ups = [w[2] for w in writes if w[1] == "/api/creator/media/upload-url"]
    stored = [w[2] for w in writes if w[1] == "STORAGE"]
    assert len(ups) == len(stored) == len(puts) == 2
    assert [u["size"] for u in ups] == [len(b) for b in puts] == [s["size"] for s in stored]
    assert decode(puts[0]).size == (2000, 1500) and len(puts[0]) < len(raw("big.jpg"))
    assert puts[1] == raw("small.jpg")
    assert [w for w in writes if w[1] == "/api/creator/media" and w[2].get("kind") == "image"] == [
        ("POST", "/api/creator/media", {"kind": "image", "storage_path": STORAGE_PATH})] * 2


def test_onboarding_refuses_over_8mb_after_shrinking_and_wrong_types(browser):
    page = onboarding_page(browser, "creator-onboarding")
    page.goto(f"{BASE_URL}/seller/onboarding")
    page.wait_for_function("document.documentElement.dataset.guard === 'ok'")
    page.evaluate("document.querySelectorAll('.ob-panel').forEach(p => p.classList.toggle('is-on', p.dataset.panel === '2'))")
    page.locator("#obFileInput").set_input_files([img("noise9mb.png"), img("big9mb.jpg"), img("corrupt.jpg")])
    page.locator("#obMsg2").get_by_text("noise9mb.png (8 MB at most)", exact=False).wait_for(timeout=30000)
    assert page.locator("#obThumbs .ob-thumb").count() == 2       # big9mb shrinks under 8 MB; corrupt is kept as is
    assert page.locator("#obThumbs img").nth(0).get_attribute("alt") == "big9mb.jpg"
    size = page.evaluate("""() => new Promise(res => {
        const i = document.querySelector('#obThumbs img'); const c = () => res([i.naturalWidth, i.naturalHeight]);
        i.complete ? c() : i.addEventListener('load', c); })""")
    assert size == [2000, 1500]
    assert page.errors == []


def test_onboarding_submit_waits_for_photos_being_prepared(browser):
    hold = """
      const real = window.createImageBitmap.bind(window);
      window.__release = null;
      window.createImageBitmap = (...a) => new Promise(r => { window.__release = () => r(real(...a)); });
    """
    page = onboarding_page(browser, "creator-onboarding", init=hold)
    writes = record_writes(page)
    fill_everything(page, with_photo=False)
    page.locator("#obFileInput").set_input_files([img("big.jpg")])
    page.wait_for_function("typeof window.__release === 'function'")
    assert "Preparing photos" in page.locator("#obMsg2").text_content()
    run_submit(page)
    assert "still being prepared" in page.locator("#obMsg5").inner_text()
    assert writes == []
    page.evaluate("window.__release()")
    page.locator("#obThumbs .ob-thumb").first.wait_for(state="attached", timeout=30000)
    assert page.locator("#obMsg2").text_content() == ""
