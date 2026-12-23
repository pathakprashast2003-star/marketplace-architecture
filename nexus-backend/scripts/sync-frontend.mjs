#!/usr/bin/env node
// Copies the live front end (repo root) into nexus-backend/public/ so Next serves it in production.
// Runs before `next build` and `next dev` (package.json prebuild/predev). Re-run it after front-end edits
// while `next dev` is running: node scripts/sync-frontend.mjs
//
// ALLOW-LIST only: the pages below, the folders below, and the files under assets/ that those files
// actually reference. Experiments (index-v2/v3, ninjax, dunes, scratch, research, ...) are never copied.
// Files copied last time are listed in nexus-backend/.synced-files.json (outside public/, so it is never
// served) and removed first, so a page deleted from the repo disappears from public/ too. Other files in
// public/ are left alone.
//
// While copying HTML it also:
//   * puts the real Cloudflare Turnstile site key into <meta name="turnstile-sitekey"> from
//     TURNSTILE_SITE_KEY (or NEXT_PUBLIC_TURNSTILE_SITE_KEY). A production build (NODE_ENV or VERCEL_ENV =
//     production) FAILS when the key is missing or is one of Cloudflare's test keys.
//   * records the sha256 of every inline <script> (and every inline event handler attribute, which the
//     Content-Security-Policy blocks) in nexus-backend/.csp-hashes.json, which next.config.mjs reads.
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, normalize, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const BACKEND = resolve(HERE, '..')
const REPO = resolve(BACKEND, '..')
const PUBLIC = join(BACKEND, 'public')
const MANIFEST = join(BACKEND, '.synced-files.json')
const OLD_MANIFEST = join(PUBLIC, '.synced-files.json') // where earlier versions kept it (served!): removed below
const CSP_FILE = join(BACKEND, '.csp-hashes.json')

// ── Turnstile site key ───────────────────────────────────────────────────────
// Cloudflare's documented dummy site keys (always pass / always fail / interactive): never in production.
const TEST_SITE_KEYS = ['1x00000000000000000000AA', '2x00000000000000000000AB', '1x00000000000000000000BB', '2x00000000000000000000BB', '3x00000000000000000000FF']
const PRODUCTION = process.env.NODE_ENV === 'production' || process.env.VERCEL_ENV === 'production'
const SITE_KEY = (process.env.TURNSTILE_SITE_KEY || process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || '').trim()
if (SITE_KEY && !/^[A-Za-z0-9_-]{10,100}$/.test(SITE_KEY)) fail('TURNSTILE_SITE_KEY does not look like a Turnstile site key (letters, digits, _ and - only).')
if (PRODUCTION && (!SITE_KEY || TEST_SITE_KEYS.includes(SITE_KEY))) {
  fail('TURNSTILE_SITE_KEY is missing or is a Cloudflare test key. Set the real site key (Cloudflare dashboard > Turnstile) for production builds.')
}
const SITEKEY_META = /<meta\b(?=[^>]*\bname\s*=\s*["']turnstile-sitekey["'])[^>]*>/gi

function fail(message) {
  console.error(`sync-frontend: ${message}`)
  process.exit(1)
}

const PAGES = [
  'index.html', 'explore.html', 'creator.html', 'pricing.html', 'login.html', 'signup.html',
  'seller_onboarding.html', 'app.html', 'not-found.html', 'terms.html', 'privacy.html', 'unsubscribe.html',
  'robots.txt', 'favicon.ico', 'favicon.svg',
]
// assets/card holds small card copies whose paths js/explore.js and js/showcase-carousel.js build at run time.
const FOLDERS = ['js', 'css', 'seller', 'seeker', 'admin', 'assets/react-footer', 'assets/react-pricing', 'assets/card']
const BLOCKED = [
  /index-v\d/, /index_ai_app_backup/, /ninjax/, /nike_cloud_style/, /dunes/, /artisan_experience/, /(^|\/)preview\.html$/,
  /(^|\/)scratch(\/|$)/, /archive_rejected/, /(^|\/)research(\/|$)/, /craftwork/, /taste-skill/, /(^|\/)\.agents(\/|$)/,
]
const SKIP_NAMES = /^\.|\.map$|\.md$/ // dotfiles, source maps, notes
const TEXT = /\.(html|css|js|mjs|json|svg)$/i
const ASSET_REF = /(?:\.\.\/|\/)?(assets\/[A-Za-z0-9_\-./%]+?\.[A-Za-z0-9]{2,5})(?=[?#"'`)\s,]|$)/g

const blocked = (rel) => BLOCKED.some((re) => re.test(rel))
const copied = new Set()
const scriptHashes = new Set()
const inlineHandlers = [] // { file, line, attr }

/** A repo-relative path that is safe to copy: no '..', no hidden segment (.env, .git, ...), not absolute. */
export function cleanRel(rel) {
  const n = normalize(String(rel)).split(sep).join('/')
  if (!n || n.startsWith('/') || /^[A-Za-z]:/.test(n)) return null
  const parts = n.split('/')
  if (parts.some((p) => p === '' || p === '..' || p.startsWith('.'))) return null
  return n
}

/** An asset reference from a page: must still be under assets/ after normalising. */
export function cleanAssetRel(ref) {
  const n = cleanRel(ref)
  return n && n.startsWith('assets/') ? n : null
}

/** sha256 of each inline executable <script> (no src), as CSP source expressions. */
export function inlineScriptHashes(html) {
  const out = []
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    const attrs = m[1]
    if (/\bsrc\s*=/i.test(attrs)) continue
    const type = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(attrs)?.[1]?.toLowerCase() ?? ''
    if (type && !['module', 'text/javascript', 'application/javascript'].includes(type)) continue // JSON-LD etc. never run
    // The HTML parser turns CRLF / CR into LF before the browser hashes the script text.
    const text = m[2].replace(/\r\n?/g, '\n')
    out.push(`'sha256-${createHash('sha256').update(text, 'utf8').digest('base64')}'`)
  }
  return out
}

/** Inline event handler attributes (onclick=...) and javascript: links, which the CSP blocks. */
export function findInlineHandlers(text) {
  const found = []
  const re = /<[a-z][^>]*?\s(on[a-z]+)\s*=\s*["'][^>]*>|\s(href|src|action)\s*=\s*["']\s*javascript:/gi
  for (const m of text.matchAll(re)) {
    found.push({ line: text.slice(0, m.index).split('\n').length, attr: (m[1] || `${m[2]}=javascript:`).toLowerCase() })
  }
  return found
}

/** Puts the Turnstile site key into the page's meta tag (when one is configured). */
export function withSiteKey(html, key) {
  if (!key) return html
  return html.replace(SITEKEY_META, () => `<meta name="turnstile-sitekey" content="${key}">`)
}

function copy(rawRel) {
  const rel = cleanRel(rawRel)
  if (!rel || copied.has(rel) || blocked(rel)) return false
  const from = join(REPO, rel)
  if (!existsSync(from) || !statSync(from).isFile()) return false
  const to = join(PUBLIC, rel)
  if (!to.startsWith(PUBLIC + sep)) return false
  mkdirSync(dirname(to), { recursive: true })
  if (/\.html?$/i.test(rel)) {
    const html = withSiteKey(readFileSync(from, 'utf8'), SITE_KEY)
    if (PRODUCTION && TEST_SITE_KEYS.some((k) => html.includes(k))) fail(`${rel} still contains a Cloudflare Turnstile test key.`)
    for (const h of inlineScriptHashes(html)) scriptHashes.add(h)
    for (const h of findInlineHandlers(html)) inlineHandlers.push({ file: rel, ...h })
    writeFileSync(to, html)
  } else {
    copyFileSync(from, to)
    if (/\.m?js$/i.test(rel)) {
      // HTML built in scripts (innerHTML = '<button onclick=...>') is blocked by the CSP too.
      for (const h of findInlineHandlers(readFileSync(from, 'utf8'))) inlineHandlers.push({ file: rel, ...h })
    }
  }
  copied.add(rel)
  return true
}

function walk(relDir) {
  const abs = join(REPO, relDir)
  if (!existsSync(abs)) return
  for (const name of readdirSync(abs)) {
    if (SKIP_NAMES.test(name)) continue
    const rel = `${relDir}/${name}`
    if (blocked(rel)) continue
    if (statSync(join(REPO, rel)).isDirectory()) walk(rel)
    else copy(rel)
  }
}

// Runs when started as a script (node scripts/sync-frontend.mjs); tests import the helpers without running it.
function startedAsScript() {
  if (!process.argv[1]) return false
  const real = (p) => {
    try {
      return realpathSync(p)
    } catch {
      return resolve(p)
    }
  }
  return real(process.argv[1]) === real(fileURLToPath(import.meta.url))
}
if (startedAsScript()) main()

function main() {
// 1. Remove what the last run copied (the old manifest inside public/ too, once).
for (const file of [MANIFEST, OLD_MANIFEST]) {
  if (!existsSync(file)) continue
  try {
    for (const rel of JSON.parse(readFileSync(file, 'utf8'))) {
      const p = resolve(PUBLIC, String(rel))
      if (p.startsWith(PUBLIC + sep)) rmSync(p, { force: true })
    }
  } catch {
    // unreadable manifest: files are overwritten below anyway
  }
}
rmSync(OLD_MANIFEST, { force: true })

// 2. Pages and folders.
for (const page of PAGES) copy(page)
for (const folder of FOLDERS) walk(folder)

// 3. Every assets/ file the copied pages, styles and scripts point at (repeat until nothing new).
let queue = [...copied]
while (queue.length) {
  const next = []
  for (const rel of queue) {
    if (!TEXT.test(rel)) continue
    const text = readFileSync(join(REPO, rel), 'utf8')
    for (const m of text.matchAll(ASSET_REF)) {
      let ref = m[1]
      try { ref = decodeURIComponent(ref) } catch { /* keep as written */ }
      const rel = cleanAssetRel(ref) // assets/../.env or assets/.hidden never leave the repo
      if (rel && copy(rel)) next.push(rel)
    }
  }
  queue = next
}

// 4. Drop folders the removal left empty, then record what was copied.
function prune(dir) {
  if (!existsSync(dir) || !statSync(dir).isDirectory()) return
  for (const name of readdirSync(dir)) prune(join(dir, name))
  if (dir !== PUBLIC && readdirSync(dir).length === 0) rmSync(dir, { recursive: true })
}
prune(PUBLIC)
mkdirSync(PUBLIC, { recursive: true })
const list = [...copied].sort()
writeFileSync(MANIFEST, JSON.stringify(list, null, 2) + '\n')

writeFileSync(CSP_FILE, JSON.stringify({ scriptHashes: [...scriptHashes].sort(), inlineHandlers }, null, 2) + '\n')

const missing = PAGES.filter((p) => !copied.has(p) && !/^(robots\.txt|favicon\.(ico|svg))$/.test(p))
console.log(`sync-frontend: copied ${list.length} files into ${relative(REPO, PUBLIC)}/; ${scriptHashes.size} inline script hashes`)
if (!SITE_KEY) console.warn('sync-frontend: TURNSTILE_SITE_KEY not set: pages keep the Cloudflare test key (fine for local work only)')
if (inlineHandlers.length) {
  console.warn(`sync-frontend: ${inlineHandlers.length} inline event handler(s) found; the Content-Security-Policy is sent as Report-Only until they are gone:`)
  for (const h of inlineHandlers) console.warn(`  ${h.file}:${h.line} ${h.attr}`)
}
if (missing.length) console.warn(`sync-frontend: missing pages (not copied): ${missing.join(', ')}`)
}
