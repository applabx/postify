// Shared upload limits. Kept free of server-only APIs (Buffer, node:crypto) so
// the composer can show the same numbers the upload route enforces.

export const MAX_IMAGE_UPLOAD_BYTES = 8 * 1024 * 1024

// Video caps:
// - Cloudinary free plan accepts video files up to 100 MB.
// - Production is behind Cloudflare, whose request body limit is 100 MB.
// - Traefik (Coolify) does not cap request bodies.
// 90 MiB leaves room for multipart overhead under both provider limits.
export const MAX_VIDEO_UPLOAD_BYTES = 90 * 1024 * 1024

export function formatMiB(bytes: number): string {
  return `${Math.floor(bytes / (1024 * 1024))} MiB`
}
