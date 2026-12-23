#!/usr/bin/env node
// Copies the live front end (repo root) into nexus-backend/public/ so Next serves it in production.
// Runs before `next build` and `next dev` (package.json prebuild/predev). Re-run it after front-end edits
// while `next dev` is running: node scripts/sync-frontend.mjs
//
// ALLOW-LIST only: the pages below, the folders below, and the files under assets/ that those files
// actually reference. Experiments (index-v2/v3, ninjax, dunes, scratch, research, ...) are never copied.
// Files copied last time are listed in public/.synced-files.json and removed first, so a page deleted
// from the repo disappears from public/ too. Other files in public/ are left alone.
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, normalize, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const BACKEND = resolve(HERE, '..')
const REPO = resolve(BACKEND, '..')
const PUBLIC = join(BACKEND, 'public')
const MANIFEST = join(PUBLIC, '.synced-files.json')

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

function copy(rel) {
  rel = normalize(rel).split(sep).join('/')
  if (copied.has(rel) || rel.startsWith('..') || blocked(rel)) return false
  const from = join(REPO, rel)
  if (!existsSync(from) || !statSync(from).isFile()) return false
  const to = join(PUBLIC, rel)
  mkdirSync(dirname(to), { recursive: true })
  copyFileSync(from, to)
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

// 1. Remove what the last run copied.
if (existsSync(MANIFEST)) {
  try {
    for (const rel of JSON.parse(readFileSync(MANIFEST, 'utf8'))) {
      const p = resolve(PUBLIC, rel)
      if (p.startsWith(PUBLIC + sep)) rmSync(p, { force: true })
    }
  } catch {
    // unreadable manifest: files are overwritten below anyway
  }
}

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
      if (copy(ref)) next.push(normalize(ref).split(sep).join('/'))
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

const missing = PAGES.filter((p) => !copied.has(p) && !/^(robots\.txt|favicon\.(ico|svg))$/.test(p))
console.log(`sync-frontend: copied ${list.length} files into ${relative(REPO, PUBLIC)}/`)
if (missing.length) console.warn(`sync-frontend: missing pages (not copied): ${missing.join(', ')}`)
