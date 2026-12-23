import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// Every unknown URL gets the front end's not-found.html (copied into public/ by scripts/sync-frontend.mjs),
// rendered here so the answer keeps its 404 status. The file is read once per server instance; the page is
// rendered per request so Next can put the Content-Security-Policy nonce (src/middleware.ts) on its scripts.
// next.config.mjs (outputFileTracingIncludes) ships public/not-found.html with the server code.
export const dynamic = 'force-dynamic'

type Parts = { title: string; styles: string[]; links: string[]; body: string }

function load(): Parts {
  try {
    const html = readFileSync(join(process.cwd(), 'public', 'not-found.html'), 'utf8')
    const title = /<title>([\s\S]*?)<\/title>/i.exec(html)?.[1]?.trim() ?? 'Page not found · Kinlo'
    const styles = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/gi)].map((m) => m[1] ?? '')
    const links = [...html.matchAll(/<link[^>]+rel=["']stylesheet["'][^>]*>/gi)]
      .map((m) => /href=["']([^"']+)["']/i.exec(m[0])?.[1] ?? '')
      .filter((href) => href.startsWith('/') || href.startsWith('https://'))
    const body = /<body[^>]*>([\s\S]*?)<\/body>/i.exec(html)?.[1] ?? ''
    return { title: title.replace(/&middot;/g, '·'), styles, links, body }
  } catch {
    return {
      title: 'Page not found · Kinlo',
      styles: ['body{font-family:system-ui,sans-serif;text-align:center;padding:80px 24px}'],
      links: [],
      body: '<h1>This page isn\'t here.</h1><p><a href="/explore">Browse all creators</a></p>',
    }
  }
}

const page = load()

export const metadata = { title: { absolute: page.title }, robots: { index: false } }

export default function NotFound() {
  return (
    <>
      {page.links.map((href) => (
        <link key={href} rel="stylesheet" href={href} precedence="default" />
      ))}
      {page.styles.map((css, i) => (
        <style key={i} dangerouslySetInnerHTML={{ __html: css }} />
      ))}
      <div style={{ display: 'contents' }} dangerouslySetInnerHTML={{ __html: page.body }} />
    </>
  )
}
