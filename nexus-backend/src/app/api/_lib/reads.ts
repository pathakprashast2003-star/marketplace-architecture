// Shared bits for the read routes (GET). A private folder: Next.js never serves files under `_lib`.
import type { SupabaseClient } from '@supabase/supabase-js'
import type { NextRequest } from 'next/server'
import type { z } from 'zod'
import { rateLimit } from '@/lib/guards'

/** Signed image links live this long (seconds). Long enough to render a page, short enough not to be shared. */
export const SIGNED_URL_SECONDS = 300

/** Validates the query string. Repeated keys: the first value counts. */
export function query<T>(req: NextRequest, schema: z.ZodType<T>): T {
  const out: Record<string, string> = {}
  for (const [k, v] of new URL(req.url).searchParams) if (!(k in out)) out[k] = v
  return schema.parse(out)
}

/** Per-person limit for page reads (inbox, thread, saved list): generous for polling, stops scraping loops. */
export async function readLimit(userId: string, name: string, max = 300, windowSeconds = 300): Promise<void> {
  await rateLimit(`read:${name}:user:${userId}`, max, windowSeconds)
}

/**
 * Short-lived links for private images in the `media` bucket, keyed by storage path. Paths the
 * client may not read (or that no longer exist) are simply left out. Never throws on a missing file.
 */
export async function signPaths(client: SupabaseClient, paths: Array<string | null | undefined>): Promise<Record<string, string>> {
  const unique = [...new Set(paths.filter((p): p is string => typeof p === 'string' && p.length > 0))]
  if (unique.length === 0) return {}
  const { data, error } = await client.storage.from('media').createSignedUrls(unique, SIGNED_URL_SECONDS)
  if (error) throw new Error(`sign urls failed: ${error.message}`)
  const out: Record<string, string> = {}
  for (const r of data ?? []) if (r.path && r.signedUrl && !r.error) out[r.path] = r.signedUrl
  return out
}
