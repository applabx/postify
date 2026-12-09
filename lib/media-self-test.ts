import { createHash } from 'node:crypto'
import { getPublishQueue } from './scheduler'
import { storeMediaUpload, type StoredMedia } from './cloudinary-upload'
import { detectVideoMime } from './image-upload'

/**
 * Operator-triggered Cloudinary self-test.
 *
 * Runs only when MEDIA_SELF_TEST=true. Uploads one tiny PNG and one small
 * public-domain MP4 through the same storeMediaUpload pipeline as the app,
 * checks that both delivery URLs are publicly fetchable, reads the account's
 * plan/media limits, then deletes the temporary assets. Results are written to
 * Redis so /api/health can show them without exposing credentials.
 */

const RESULT_KEY = 'postify:media-self-test:last'
const LOCK_KEY = 'postify:media-self-test:lock'
const IMAGE_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII='
const VIDEO_URLS = [
  'https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4',
  'https://media.w3.org/2010/05/sintel/trailer.mp4',
]

type DeliveryCheck = { ok: boolean; status: number; contentType: string }

async function checkDelivery(url: string, kind: 'image' | 'video'): Promise<DeliveryCheck> {
  try {
    const res = await fetch(url, {
      method: 'GET',
      headers: kind === 'video' ? { Range: 'bytes=0-1023' } : {},
      redirect: 'follow',
      signal: AbortSignal.timeout(25_000),
    })
    const contentType = String(res.headers.get('content-type') || '')
    await res.body?.cancel()
    return {
      ok: (res.ok || res.status === 206) && contentType.toLowerCase().startsWith(`${kind}/`),
      status: res.status,
      contentType,
    }
  } catch {
    return { ok: false, status: 0, contentType: '' }
  }
}

async function deleteAsset(params: {
  cloudName: string
  apiKey: string
  apiSecret: string
  resourceType: 'image' | 'video'
  publicId: string
}): Promise<boolean> {
  try {
    const auth = Buffer.from(`${params.apiKey}:${params.apiSecret}`).toString('base64')
    const url = `https://api.cloudinary.com/v1_1/${params.cloudName}/resources/${params.resourceType}/upload?public_ids[]=${encodeURIComponent(params.publicId)}`
    const res = await fetch(url, {
      method: 'DELETE',
      headers: { Authorization: `Basic ${auth}` },
      signal: AbortSignal.timeout(20_000),
    })
    await res.body?.cancel()
    return res.ok
  } catch {
    return false
  }
}

async function readUsage(cloudName: string, apiKey: string, apiSecret: string) {
  try {
    const auth = Buffer.from(`${apiKey}:${apiSecret}`).toString('base64')
    const res = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/usage`, {
      headers: { Authorization: `Basic ${auth}` },
      signal: AbortSignal.timeout(20_000),
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      let message = ''
      try { message = String(JSON.parse(text)?.error?.message || '') } catch { /* non-JSON */ }
      return {
        plan: null,
        mediaLimits: null,
        usageStatus: res.status,
        usageError: /api.?key/i.test(message) ? 'Cloudinary did not recognize the API key'
          : /cloud/i.test(message) ? 'Cloudinary did not recognize the cloud name'
            : /signature/i.test(message) ? 'Cloudinary rejected the signature'
              : 'Cloudinary rejected the credentials',
      }
    }
    const usage = await res.json() as { plan?: string; media_limits?: Record<string, number> }
    return {
      plan: usage.plan ? String(usage.plan) : null,
      mediaLimits: usage.media_limits ? {
        imageMaxBytes: usage.media_limits.image_max_size_bytes ?? null,
        videoMaxBytes: usage.media_limits.video_max_size_bytes ?? null,
        rawMaxBytes: usage.media_limits.raw_max_size_bytes ?? null,
      } : null,
      usageStatus: 200,
      usageError: null,
    }
  } catch {
    return { plan: null, mediaLimits: null, usageStatus: 0, usageError: 'Usage request failed' }
  }
}

async function fetchVideoSample(): Promise<Buffer> {
  for (const url of VIDEO_URLS) {
    try {
      const res = await fetch(url, { redirect: 'follow', signal: AbortSignal.timeout(40_000) })
      if (!res.ok) continue
      const buffer = Buffer.from(await res.arrayBuffer())
      if (buffer.length < 1024 || detectVideoMime(buffer) !== 'video/mp4') continue
      return buffer
    } catch {
      // Try the next sample.
    }
  }
  throw new Error('Could not download a public MP4 sample for the media self-test')
}

async function storeAndCheck(params: {
  file: File
  kind: 'image' | 'video'
  ownerId: string
  cloudName: string
  apiKey: string
  apiSecret: string
}) {
  let stored: StoredMedia | null = null
  try {
    stored = await storeMediaUpload(params)
    const delivery = await checkDelivery(stored.url, params.kind)
    return {
      ok: true,
      bytes: params.file.size,
      width: stored.width ?? null,
      height: stored.height ?? null,
      format: stored.format ?? null,
      delivery,
      publicId: stored.publicId,
    }
  } catch (error) {
    if (stored) {
      await deleteAsset({
        cloudName: params.cloudName,
        apiKey: params.apiKey,
        apiSecret: params.apiSecret,
        resourceType: params.kind,
        publicId: stored.publicId,
      })
    }
    throw error
  }
}

export async function runMediaSelfTest(): Promise<void> {
  if (process.env.MEDIA_SELF_TEST !== 'true') return
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim()
  const apiKey = process.env.CLOUDINARY_API_KEY?.trim()
  const apiSecret = process.env.CLOUDINARY_API_SECRET?.trim()
  let redis
  try {
    redis = getPublishQueue().client
  } catch (error) {
    console.error('[MediaSelfTest] Redis unavailable:', error instanceof Error ? error.message : 'unknown')
    return
  }
  const lock = await redis.set(LOCK_KEY, '1', 'EX', 600, 'NX')
  if (lock !== 'OK') return

  const at = new Date().toISOString()
  const result: Record<string, unknown> = { at, stage: 'starting', plan: null, mediaLimits: null, image: null, video: null, error: null }
  const write = async (value: Record<string, unknown>) => {
    try { await redis.set(RESULT_KEY, JSON.stringify({ ...value, fingerprint: createHash('sha256').update(at).digest('hex').slice(0, 12) }), 'EX', 7 * 24 * 3600) } catch { /* ignore */ }
  }
  console.log('[MediaSelfTest] starting')
  await write(result)
  try {
    if (!cloudName || !apiKey || !apiSecret) {
      throw new Error('Cloudinary environment variables are incomplete')
    }
    result.stage = 'usage'
    await write(result)
    const usage = await readUsage(cloudName, apiKey, apiSecret)
    result.plan = usage.plan
    result.mediaLimits = usage.mediaLimits
    result.usageStatus = usage.usageStatus
    result.usageError = usage.usageError
    await write(result)

    result.stage = 'image'
    await write(result)
    const imageFile = new File([Uint8Array.from(Buffer.from(IMAGE_BASE64, 'base64'))], 'postify-self-test.png', { type: 'image/png' })
    const image = await storeAndCheck({
      file: imageFile, kind: 'image', ownerId: 'media-self-test', cloudName, apiKey, apiSecret,
    })
    result.image = {
      ...image,
      cleaned: await deleteAsset({
        cloudName, apiKey, apiSecret, resourceType: 'image', publicId: image.publicId,
      }),
    }

    result.stage = 'video'
    await write(result)
    const videoBuffer = await fetchVideoSample()
    const videoFile = new File([Uint8Array.from(videoBuffer)], 'postify-self-test.mp4', { type: 'video/mp4' })
    const video = await storeAndCheck({
      file: videoFile, kind: 'video', ownerId: 'media-self-test', cloudName, apiKey, apiSecret,
    })
    result.video = {
      ...video,
      cleaned: await deleteAsset({
        cloudName, apiKey, apiSecret, resourceType: 'video', publicId: video.publicId,
      }),
    }
  } catch (error) {
    result.error = error instanceof Error ? error.message.slice(0, 300) : 'Media self-test failed'
    console.error('[MediaSelfTest] failed:', result.error)
  } finally {
    result.stage = result.error ? 'failed' : 'done'
    await write(result)
    try { await redis.del(LOCK_KEY) } catch { /* ignore */ }
    console.log('[MediaSelfTest] result', JSON.stringify({
      stage: result.stage,
      plan: result.plan,
      image: result.image,
      video: result.video,
      error: result.error,
    }).slice(0, 800))
  }
}
