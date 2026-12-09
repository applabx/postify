import { createHash, randomUUID } from 'node:crypto'
import { detectImageMime, detectVideoMime } from '@/lib/image-upload'
import { managedMediaNamespace, parseManagedImage, parseManagedVideo } from '@/lib/managed-media'

export type StoredMedia = {
  url: string
  publicId: string
  mimeType: string
  resourceType: 'image' | 'video'
  width?: number
  height?: number
  format?: string
}

/** A failure the operator can act on (wrong file, provider rejection). */
export class MediaUploadError extends Error {
  constructor(message: string, readonly status: number) {
    super(message)
  }
}

type StoreMediaInput = {
  file: File
  ownerId: string
  cloudName: string
  apiKey: string
  apiSecret: string
  fetchImpl?: typeof fetch
}

/**
 * Verifies the uploaded bytes, stores them in Cloudinary under the caller's
 * managed namespace and returns the canonical delivery URL. Images and videos
 * share the pipeline; only `resource_type` and the sniffing differ, so further
 * video destinations (YouTube, TikTok, Instagram, ...) can reuse it as-is.
 */
/** Cloudinary's universal default: SHA-1 hex of sorted params + API secret. */
export function cloudinarySignature(params: Record<string, string>, apiSecret: string): string {
  const input = Object.keys(params).sort().map(name => `${name}=${params[name]}`).join('&')
  return createHash('sha1').update(input + apiSecret).digest('hex')
}

function cloudinaryCredentialError(status: number, providerMessage: string): string {
  if (status === 401 || status === 403) {
    if (/api.?key/i.test(providerMessage)) return 'Cloudinary did not recognize CLOUDINARY_API_KEY. Check the key and cloud name.'
    if (/signature/i.test(providerMessage)) return 'Cloudinary rejected the upload signature. Check CLOUDINARY_API_SECRET.'
    if (/cloud/i.test(providerMessage)) return 'Cloudinary did not recognize CLOUDINARY_CLOUD_NAME.'
    return 'Cloudinary rejected the upload credentials. Check the cloud name, API key and API secret.'
  }
  if (status === 420 || status === 429) return 'Cloudinary rate-limited this upload. Wait and try again.'
  if (status === 413) return "Cloudinary rejected the file size. The account's plan limit may be lower than Postify's caps."
  return ''
}

export async function storeMediaUpload(input: StoreMediaInput): Promise<StoredMedia> {
  const file = input.file
  const ownerId = input.ownerId
  // Copy/paste often adds a trailing newline; Cloudinary keys never contain
  // whitespace, and an untrimmed secret produces an opaque 401.
  const cloudName = input.cloudName.trim()
  const apiKey = input.apiKey.trim()
  const apiSecret = input.apiSecret.trim()
  const fetchImpl = input.fetchImpl ?? fetch
  const namespace = managedMediaNamespace(ownerId)
  if (!namespace) throw new MediaUploadError('Media uploads are unavailable', 503)

  const isVideo = file.type.startsWith('video/')
  const head = new Uint8Array(await file.slice(0, 16).arrayBuffer())
  const mimeType = isVideo ? detectVideoMime(head) : detectImageMime(head)
  if (!mimeType || file.type !== mimeType) {
    throw new MediaUploadError(
      isVideo
        ? 'That file is not a valid MP4 or QuickTime video. Re-export the video and try again.'
        : 'Upload a JPEG, PNG, GIF or WebP image with a matching file type',
      400,
    )
  }

  // Set the delivery namespace explicitly in both Cloudinary folder modes.
  const publicId = `${namespace}/${randomUUID()}-${file.size}`
  const timestamp = String(Math.floor(Date.now() / 1000))
  const signedParams = { overwrite: 'false', public_id: publicId, timestamp }
  const signature = cloudinarySignature(signedParams, apiSecret)

  const cloudinaryForm = new FormData()
  cloudinaryForm.append('file', file)
  cloudinaryForm.append('api_key', apiKey)
  cloudinaryForm.append('signature', signature)
  for (const [name, value] of Object.entries(signedParams)) cloudinaryForm.append(name, value)

  let uploadRes: Response
  try {
    // Override is for local/CI fixtures only: the response is still validated
    // against the canonical res.cloudinary.com namespace before it is trusted.
    const uploadOrigin = process.env.CLOUDINARY_UPLOAD_ORIGIN || 'https://api.cloudinary.com'
    uploadRes = await fetchImpl(`${uploadOrigin}/v1_1/${cloudName}/${isVideo ? 'video' : 'image'}/upload`, {
      method: 'POST',
      body: cloudinaryForm,
      redirect: 'error',
      // Server-to-Cloudinary transfer: a 90 MiB video needs more than the 45 s image budget.
      signal: AbortSignal.timeout(isVideo ? 180_000 : 45_000),
    })
  } catch {
    throw new MediaUploadError('Could not reach the media service. Try again.', 502)
  }

  if (!uploadRes.ok) {
    const providerText = await uploadRes.text().catch(() => '')
    let providerMessage = ''
    try { providerMessage = String(JSON.parse(providerText)?.error?.message || '') } catch { /* non-JSON */ }
    const actionable = cloudinaryCredentialError(uploadRes.status, providerMessage)
    throw new MediaUploadError(
      actionable || (isVideo
        ? `The video host rejected this file (HTTP ${uploadRes.status}). Try a smaller file or re-export it as MP4.`
        : `The image host rejected this file (HTTP ${uploadRes.status}).`),
      uploadRes.status === 413 ? 413 : uploadRes.status === 401 || uploadRes.status === 403 ? 503 : 422,
    )
  }

  const result = await uploadRes.json().catch(() => null)
  const managed = typeof result?.secure_url === 'string'
    ? (isVideo
        ? parseManagedVideo(result.secure_url, { ownerId, cloudName })
        : parseManagedImage(result.secure_url, { ownerId, cloudName }))
    : null
  if (!managed || managed.publicId !== publicId || result.public_id !== publicId || managed.mimeType !== mimeType) {
    throw new MediaUploadError('The media service returned an unexpected asset. Try again.', 502)
  }

  return {
    url: managed.url.href,
    publicId,
    mimeType,
    resourceType: isVideo ? 'video' : 'image',
    width: result.width,
    height: result.height,
    format: result.format,
  }
}
