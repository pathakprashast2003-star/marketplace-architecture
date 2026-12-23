// Public image links. The `media` bucket is private; pages load images through GET /api/img/<path>,
// which checks the file may be public (0007_public_images.sql) and redirects to a short-lived signed link.

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
/** Exactly what the upload route makes: <creator_id>/<random uuid>.<jpg|png|webp>, lower case. */
const IMAGE_PATH = new RegExp(`^${UUID}/${UUID}\\.(jpg|png|webp)$`)

/** How long the signed storage link lives (seconds). */
export const IMG_SIGNED_SECONDS = 1800
/** Shared caches (CDN) keep the redirect at most this long... */
export const IMG_CDN_SECONDS = 60
/**
 * ...and browsers this long. Even a redirect a CDN held for its full time and a browser then kept
 * for its full time ends 5 minutes (clock slack) before the signed link it points to expires.
 */
export const IMG_BROWSER_SECONDS = IMG_SIGNED_SECONDS - IMG_CDN_SECONDS - 300

export function isImagePath(path: unknown): path is string {
  return typeof path === 'string' && path.length <= 100 && IMAGE_PATH.test(path)
}

/** The ready-to-use `src` for a storage path, or null when there is no (valid) image. */
export function imgSrc(path: unknown): string | null {
  return isImagePath(path) ? `/api/img/${path}` : null
}

type Row = Record<string, unknown>
const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Adds avatar_src / cover_src next to avatar_path / cover_path (only where the path field exists). */
export function withCardSrc<T>(row: T): T {
  if (!isRow(row)) return row
  const out: Row = { ...row }
  if ('avatar_path' in row) out.avatar_src = imgSrc(row.avatar_path)
  if ('cover_path' in row) out.cover_src = imgSrc(row.cover_path)
  return out as T
}

/** Adds `src` to a gallery item (images only; a video link gets null). */
export function withMediaSrc<T>(item: T): T {
  if (!isRow(item)) return item
  return { ...item, src: item.kind === 'image' ? imgSrc(item.storage_path) : null } as T
}

/**
 * Inbox rows and threads: adds `other.avatar_src` when `other` has an avatar_path (a client's view of
 * the creator). In a thread a creator who is no longer live (`available: false`) gets null, because
 * the image route would refuse it.
 */
export function withOtherAvatar<T>(row: T): T {
  if (!isRow(row) || !isRow(row.other) || !('avatar_path' in row.other)) return row
  const other = row.other
  const src = other.available === false ? null : imgSrc(other.avatar_path)
  return { ...row, other: { ...other, avatar_src: src } } as T
}
