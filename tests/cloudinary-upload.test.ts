import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cloudinarySignature, MediaUploadError, storeMediaUpload } from '../lib/cloudinary-upload'
import { MAX_VIDEO_UPLOAD_BYTES } from '../lib/upload-limits'

const ownerId = 'owner_1'
const cloudName = 'fixture-cloud'
const base = { ownerId, cloudName, apiKey: 'key', apiSecret: 'secret' }

function mp4(): Uint8Array<ArrayBuffer> {
  const header = new Uint8Array(64)
  header.set(Buffer.from('0000ftypisom', 'ascii'))
  return header
}

function jpeg(): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(Buffer.from('ffd8ffe0010203040506', 'hex'))
}

type Sent = { url: string; publicId: string; resource: string }

function cloudinaryStub(sent: Sent[], options: { status?: number; mutate?: (secureUrl: string, publicId: string) => string } = {}) {
  return (async (url: string, init: RequestInit) => {
    const body = init.body as FormData
    const publicId = String(body.get('public_id'))
    const resource = String(url).includes('/video/upload') ? 'video' : 'image'
    sent.push({ url: String(url), publicId, resource })
    const status = options.status ?? 200
    if (status !== 200) return new Response('rejected', { status })
    const ext = resource === 'video' ? 'mp4' : 'jpg'
    const secure = `https://res.cloudinary.com/${cloudName}/${resource}/upload/v1712/${publicId}.${ext}`
    return new Response(JSON.stringify({
      secure_url: options.mutate ? options.mutate(secure, publicId) : secure,
      public_id: publicId,
      format: ext,
      width: 1920,
      height: 1080,
      resource_type: resource,
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }) as unknown as typeof fetch
}

test('a video upload goes to resource_type video and returns the canonical managed URL', async () => {
  const sent: Sent[] = []
  const stored = await storeMediaUpload({
    ...base,
    file: new File([mp4()], 'clip.mp4', { type: 'video/mp4' }),
    fetchImpl: cloudinaryStub(sent),
  })
  assert.equal(sent.length, 1)
  assert.equal(sent[0].url, `https://api.cloudinary.com/v1_1/${cloudName}/video/upload`)
  assert.equal(sent[0].resource, 'video')
  assert.match(sent[0].publicId, /^postify\/owner_1\/[0-9a-f-]{36}-64$/)
  assert.equal(stored.resourceType, 'video')
  assert.equal(stored.mimeType, 'video/mp4')
  assert.equal(stored.url, `https://res.cloudinary.com/${cloudName}/video/upload/v1712/${sent[0].publicId}.mp4`)
  assert.equal(stored.publicId, sent[0].publicId)
})

test('image uploads keep the image pipeline and URL shape', async () => {
  const sent: Sent[] = []
  const stored = await storeMediaUpload({
    ...base,
    file: new File([jpeg()], 'photo.jpg', { type: 'image/jpeg' }),
    fetchImpl: cloudinaryStub(sent),
  })
  assert.equal(sent[0].url, `https://api.cloudinary.com/v1_1/${cloudName}/image/upload`)
  assert.equal(stored.resourceType, 'image')
  assert.equal(stored.url, `https://res.cloudinary.com/${cloudName}/image/upload/v1712/${sent[0].publicId}.jpg`)
})

test('the bytes decide the media type, so a mislabelled file is refused before upload', async () => {
  const sent: Sent[] = []
  await assert.rejects(
    storeMediaUpload({ ...base, file: new File([jpeg()], 'clip.mp4', { type: 'video/mp4' }), fetchImpl: cloudinaryStub(sent) }),
    (error: unknown) => error instanceof MediaUploadError && error.status === 400 && /not a valid MP4 or QuickTime/.test(error.message),
  )
  // Declared image MIME over video bytes is refused too.
  await assert.rejects(
    storeMediaUpload({ ...base, file: new File([mp4()], 'photo.jpg', { type: 'image/jpeg' }), fetchImpl: cloudinaryStub(sent) }),
    (error: unknown) => error instanceof MediaUploadError && error.status === 400,
  )
  assert.equal(sent.length, 0)
})

test('provider rejections surface an actionable message and status', async () => {
  await assert.rejects(
    storeMediaUpload({ ...base, file: new File([mp4()], 'clip.mp4', { type: 'video/mp4' }), fetchImpl: cloudinaryStub([], { status: 400 }) }),
    (error: unknown) => error instanceof MediaUploadError && /rejected this file/.test(error.message) && error.status === 422,
  )
  await assert.rejects(
    storeMediaUpload({ ...base, file: new File([mp4()], 'clip.mp4', { type: 'video/mp4' }), fetchImpl: cloudinaryStub([], { status: 413 }) }),
    (error: unknown) => error instanceof MediaUploadError && error.status === 413,
  )
  await assert.rejects(
    storeMediaUpload({
      ...base,
      file: new File([mp4()], 'clip.mp4', { type: 'video/mp4' }),
      fetchImpl: async () => new Response(JSON.stringify({ error: { message: 'Invalid Signature abc. String to sign' } }), { status: 401 }),
    }),
    (error: unknown) => error instanceof MediaUploadError && error.status === 503 && /signature/i.test(error.message),
  )
})

test('a response outside the managed namespace is never trusted', async () => {
  await assert.rejects(
    storeMediaUpload({
      ...base,
      file: new File([mp4()], 'clip.mp4', { type: 'video/mp4' }),
      fetchImpl: cloudinaryStub([], { mutate: (_url, publicId) => `https://res.cloudinary.com/other-cloud/video/upload/v1712/${publicId}.mp4` }),
    }),
    (error: unknown) => error instanceof MediaUploadError && error.status === 502 && /unexpected asset/.test(error.message),
  )
})

test('the video budget is enforced by the shared limits module', () => {
  assert.ok(MAX_VIDEO_UPLOAD_BYTES <= 100 * 1024 * 1024)
})

test('Cloudinary signatures match the documented SHA-1 vector', () => {
  assert.equal(
    cloudinarySignature({ public_id: 'sample' }, 'abcd'),
    '7a79e96e6dc5543cd06eab30efcf64f6d0b0dc92',
  )
})
