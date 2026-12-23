"""Local dev server for the Kinlo front end.

  python3 dev_server.py [port]        (default 3000, or $PORT)

Pages: clean URLs come from routes.json (the same list nexus-backend/next.config.mjs reads).
Real files are served as they are. Anything else gets not-found.html with HTTP 404.

API: /api/* answers come from mocks/ (see mocks/README.md):
  mocks/<METHOD>/<path, "/" -> "__">.json          e.g. mocks/GET/api__me.json
  mocks/<METHOD>/<path>--<variant>.json            picked by ?mock=<variant>, an X-Mock header,
                                                   or a kinlo_mock cookie (in that order)
  A segment written [name] matches any one segment: mocks/GET/api__inquiries__[id].json
  File body: {"status": 200, "body": {...}, "headers": {...}, "delay_ms": 0}
A few routes whose answer depends on what was sent (sign-in codes, birth dates: under 13 -> 403) are handled in
DYNAMIC below unless a variant file is asked for. Unknown /api/* -> 404 {"error": "not_mocked"}.
"""
import datetime
import http.cookies
import http.server
import json
import os
import re
import socketserver
import sys
import time
from urllib.parse import parse_qsl, urlencode, urlsplit

ROOT = os.path.dirname(os.path.abspath(__file__))
ROUTES_FILE = os.path.join(ROOT, 'routes.json')
MOCKS_DIR = os.path.join(ROOT, 'mocks')
VARIANT_RE = re.compile(r'^[A-Za-z0-9_-]{1,64}$')


# ---------------------------------------------------------------- routes.json

def load_routes():
    # Read on every request so edits show up without a restart.
    try:
        with open(ROUTES_FILE, encoding='utf-8') as f:
            data = json.load(f)
    except (OSError, ValueError):
        return [], '/not-found.html'
    return data.get('rewrites', []), data.get('notFound', '/not-found.html')


def match_source(source, path):
    """Match a Next-style source ('/c/:slug') against a path. Returns params or None."""
    src = [s for s in source.split('/') if s]
    got = [s for s in path.split('/') if s]
    if len(src) != len(got):
        return None
    params = {}
    for s, g in zip(src, got):
        if s.startswith(':'):
            params[s[1:]] = g
        elif s != g:
            return None
    return params


def fill_destination(dest, params):
    return re.sub(r':([A-Za-z_][A-Za-z0-9_]*)', lambda m: params.get(m.group(1), m.group(0)), dest)


def merge_query(dest, query):
    d = urlsplit(dest)
    pairs = parse_qsl(d.query, keep_blank_values=True)
    names = {k for k, _ in pairs}
    pairs += [(k, v) for k, v in parse_qsl(query, keep_blank_values=True) if k not in names]
    return d.path + ('?' + urlencode(pairs) if pairs else '')


def is_file(url_path):
    full = os.path.realpath(os.path.join(ROOT, url_path.lstrip('/')))
    return (full == ROOT or full.startswith(ROOT + os.sep)) and os.path.isfile(full)


def resolve(path, query):
    """URL path -> served path (with query), or None for a 404."""
    if path != '/' and is_file(path):
        return path + ('?' + query if query else '')
    clean = path.rstrip('/') or '/'
    rewrites, _ = load_routes()
    for rule in rewrites:
        params = match_source(rule['source'], clean)
        if params is None:
            continue
        if any(('/' in v or v in ('.', '..') or v.endswith('.html')) for v in params.values()):
            continue
        dest = fill_destination(rule['destination'], params)
        if is_file(urlsplit(dest).path):
            return merge_query(dest, query)
    return None


# ---------------------------------------------------------------- dynamic API answers

def _age(dob):
    today = datetime.date.today()
    return today.year - dob.year - ((today.month, today.day) < (dob.month, dob.day))


def auth_otp(data):
    # Imitates the real backend so pages can't fake success.
    if data.get('intent') not in (None, 'creator', 'client') or '@' not in str(data.get('email', '')):
        return 400, {'error': 'invalid_input'}
    return 200, {'ok': True}


def auth_verify(data):
    # The only correct code locally is 123456.
    if data.get('intent') not in (None, 'creator', 'client'):
        return 400, {'error': 'invalid_input'}
    if data.get('code') != '123456':
        return 400, {'error': 'invalid_code'}
    return 200, {'ok': True, 'next': '/signup?intent=' + (data.get('intent') or 'client')}


def profile(data):
    # Mirrors complete_profile (migration 0002): a birth date in the future or more than 120 years ago is
    # invalid; under 13 is blocked (403 age_restricted, no retry); 13 and over is saved (age_gate 'passed').
    # Being 18+ is checked later by the routes that need it (/api/apply, contacting creators), so 13-17 get 200
    # here and the page shows its own under-18 screen.
    try:
        dob = datetime.date.fromisoformat(str(data.get('date_of_birth')))
    except ValueError:
        return 400, {'error': 'invalid_input'}
    today = datetime.date.today()
    if dob > today or _age(dob) > 120:
        return 400, {'error': 'invalid_input'}
    if _age(dob) < 13:
        return 403, {'error': 'age_restricted'}
    return 200, {'ok': True}


DYNAMIC = {
    ('POST', '/api/auth/otp'): auth_otp,
    ('POST', '/api/auth/verify'): auth_verify,
    ('POST', '/api/profile'): profile,
    ('PATCH', '/api/profile'): profile,
}


# ---------------------------------------------------------------- mocks/

def _mock_names(method):
    folder = os.path.join(MOCKS_DIR, method)
    try:
        return [n[:-5] for n in os.listdir(folder) if n.endswith('.json')]
    except OSError:
        return []


def find_mock(method, path, variant=None):
    """The mock file for this request (exact names win over [param] names), or None.
    With a variant, only that variant's files are considered."""
    want = [s for s in path.split('/') if s]
    suffix = '--' + variant if variant else ''
    names = _mock_names(method)
    found = None
    if '__'.join(want) + suffix in names:
        found = '__'.join(want) + suffix
    else:
        for name in sorted(names):
            base, sep, var = name.partition('--')
            if (var if sep else '') != (variant or ''):
                continue
            segs = base.split('__')
            if len(segs) == len(want) and all(
                    s == w or (s.startswith('[') and s.endswith(']')) for s, w in zip(segs, want)):
                found = name
                break
    return os.path.join(MOCKS_DIR, method, found + '.json') if found else None


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    # ---- helpers
    def _send(self, status, body_bytes, content_type, extra_headers=None, head=False):
        self.send_response(status)
        self.send_header('Content-Type', content_type)
        self.send_header('Content-Length', str(len(body_bytes)))
        for k, v in (extra_headers or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if not head:
            self.wfile.write(body_bytes)

    def _json(self, status, payload, extra_headers=None, head=False):
        self._send(status, json.dumps(payload).encode(), 'application/json; charset=utf-8', extra_headers, head)

    def _not_found_page(self, head=False):
        _, nf = load_routes()
        try:
            with open(os.path.join(ROOT, nf.lstrip('/')), 'rb') as f:
                body = f.read()
        except OSError:
            body = b'<!DOCTYPE html><title>Not found</title><h1>Not found</h1>'
        self._send(404, body, 'text/html; charset=utf-8', head=head)

    def _variant(self, query):
        v = dict(parse_qsl(query)).get('mock') or self.headers.get('X-Mock')
        if not v:
            jar = http.cookies.SimpleCookie()
            try:
                jar.load(self.headers.get('Cookie', ''))
            except http.cookies.CookieError:
                pass
            if 'kinlo_mock' in jar:
                v = jar['kinlo_mock'].value
        return v if v and VARIANT_RE.match(v) else None

    def _read_body(self):
        length = int(self.headers.get('Content-Length') or 0)
        raw = self.rfile.read(length) if length > 0 else b''
        if not raw:
            return {}
        try:
            data = json.loads(raw)
        except ValueError:
            return None
        return data if isinstance(data, dict) else None

    def _api(self, method):
        split = urlsplit(self.path)
        path = split.path
        head = method == 'HEAD'
        lookup = 'GET' if head else method
        data = {} if lookup in ('GET', 'DELETE') and not self.headers.get('Content-Length') else self._read_body()

        variant = self._variant(split.query)
        target = find_mock(lookup, path, variant) if variant else None
        if not target:
            dyn = DYNAMIC.get((lookup, path))
            if dyn:
                if data is None:
                    return self._json(400, {'error': 'invalid_input'}, head=head)
                status, payload = dyn(data)
                return self._json(status, payload, head=head)
            target = find_mock(lookup, path)
        if not target:
            return self._json(404, {'error': 'not_mocked', 'method': lookup, 'path': path}, head=head)
        try:
            with open(target, encoding='utf-8') as f:
                mock = json.load(f)
        except (OSError, ValueError) as e:
            return self._json(500, {'error': 'bad_mock', 'file': os.path.relpath(target, ROOT), 'detail': str(e)}, head=head)
        if mock.get('delay_ms'):
            time.sleep(min(int(mock['delay_ms']), 10000) / 1000)
        status = int(mock.get('status', 200))
        headers = mock.get('headers') or {}
        if status == 204:
            return self._send(204, b'', 'application/json', headers, head=True)
        return self._json(status, mock.get('body', {}), headers, head=head)

    def _page(self, head=False):
        split = urlsplit(self.path)
        target = resolve(split.path, split.query)
        if target is None:
            return self._not_found_page(head=head)
        self.path = target
        return super().do_HEAD() if head else super().do_GET()

    # ---- verbs
    def do_GET(self):
        if self.path.startswith('/api/'):
            return self._api('GET')
        return self._page()

    def do_HEAD(self):
        if self.path.startswith('/api/'):
            return self._api('HEAD')
        return self._page(head=True)

    def _write(self, method):
        if self.path.startswith('/api/'):
            return self._api(method)
        return self._json(405, {'error': 'method_not_allowed'})

    def do_POST(self):
        return self._write('POST')

    def do_PUT(self):
        return self._write('PUT')

    def do_PATCH(self):
        return self._write('PATCH')

    def do_DELETE(self):
        return self._write('DELETE')

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0')
        self.send_header('Pragma', 'no-cache')
        self.send_header('Expires', '0')
        super().end_headers()


# Kept for anything that imported the old name.
NoCacheHandler = Handler


class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True
    allow_reuse_address = True


if __name__ == '__main__':
    port = int(sys.argv[1] if len(sys.argv) > 1 else os.environ.get('PORT', 3000))
    with Server(('', port), Handler) as httpd:
        print(f'Kinlo dev server on http://localhost:{port}', flush=True)
        httpd.serve_forever()
