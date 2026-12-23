import { randomUUID } from 'node:crypto'
import type { NextRequest } from 'next/server'
import { requireUser } from '@/lib/auth'
import { rateLimit } from '@/lib/guards'
import { HttpError, json, readJson, route } from '@/lib/http'
import { IMAGE_TYPES, MAX_IMAGE_BYTES, uploadUrlRequest } from '@/lib/schemas'
import { serverClient } from '@/lib/supabase-server'

// Step 1 of adding an image: a one-time upload link for a new file in the creator's own folder
// (media/<creator_id>/<random>.<ext>). The page PUTs the file to `signed_url` with the same
// Content-Type, then calls POST /api/creator/media { kind: 'image', storage_path }.
// The link is made with the creator's own session, so the storage rules in 0004_storage.sql decide
// (own folder only, at most 60 files, never a name already in use); the bucket itself refuses
// anything over 8 MB or not JPEG/PNG/WebP when the file arrives. A link cannot overwrite a file.
export const POST = route(async (req: NextRequest) => {
  const user = await requireUser()
  const body = await readJson(req, uploadUrlRequest, 1_000)
  await rateLimit(`media_upload_url:user:${user.id}`, 40, 3600)
  const supabase = await serverClient()
  const { data: creator, error } = await supabase.from('creators').select('id, status').eq('user_id', user.id).maybeSingle()
  if (error) throw new Error(`creator read failed: ${error.message}`)
  if (!creator) throw new HttpError(403, 'not_a_creator')
  if (creator.status === 'rejected') throw new HttpError(409, 'invalid_state')
  const path = `${creator.id}/${randomUUID()}.${IMAGE_TYPES[body.content_type]}`
  const { data, error: signError } = await supabase.storage.from('media').createSignedUploadUrl(path)
  if (signError || !data) {
    // Refused by the storage rules: in practice the 60-file cap (the path is new and in their folder).
    const status = Number((signError as { status?: unknown; statusCode?: unknown } | null)?.status ?? (signError as { statusCode?: unknown } | null)?.statusCode)
    if (status === 400 || status === 403) throw new HttpError(409, 'limit_reached')
    throw new Error(`signed upload url failed: ${signError?.message ?? 'no data'}`)
  }
  return json({
    signed_url: data.signedUrl,
    token: data.token,
    storage_path: data.path,
    method: 'PUT',
    headers: { 'content-type': body.content_type },
    max_bytes: MAX_IMAGE_BYTES,
    expires_in: 7200, // Supabase upload links are valid for two hours
  })
})
