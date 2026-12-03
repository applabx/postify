import { test } from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import type { IncomingMessage } from 'node:http'
import { getManagedImageSize, parseManagedImage, validateManagedImages } from '../lib/managed-media'
import { downloadManagedImage, readManagedImageResponse } from '../lib/media-download'
import { MAX_IMAGE_UPLOAD_BYTES, readUploadForm, UploadTooLargeError } from '../lib/image-upload'

const scope = { cloudName: 'fixture-cloud', ownerId: 'owner_1' }
const origin = 'https://res.cloudinary.com'
const upload = `${origin}/fixture-cloud/image/upload`
const owned = `${upload}/v123/postify/owner_1/asset.jpg`
const jpeg = Buffer.from('ffd8ffe001020304', 'hex')

test('a configured tenant serves canonical owner-namespaced image uploads', () => {
  const media = parseManagedImage(owned, scope)
  assert.equal(media?.url.href, owned)
  assert.equal(media?.mimeType, 'image/jpeg')
  assert.equal(media?.publicId, 'postify/owner_1/asset')
  assert.equal(parseManagedImage(owned, { ...scope, cloudName: 'another-cloud' }), null)
  assert.equal(parseManagedImage(owned, { ...scope, ownerId: 'owner_2' }), null)
  assert.equal(getManagedImageSize(owned), undefined)
  assert.equal(getManagedImageSize(`${upload}/v123/postify/owner_1/32e7ed87-d371-486f-9f8a-5e29b7a24f44-3200.jpg`), 3200)
})

test('the media policy disallows external, transformed, cross-owner and alternate delivery URLs', async () => {
  for (const raw of [
    'https://example.test/a.jpg',
    'https://cdn.res.cloudinary.com/fixture-cloud/image/upload/v123/postify/owner_1/asset.jpg',
    'https://user:pass@res.cloudinary.com/fixture-cloud/image/upload/v123/postify/owner_1/asset.jpg',
    'https://res.cloudinary.com:8443/fixture-cloud/image/upload/v123/postify/owner_1/asset.jpg',
    'https://192.0.2.1/asset.jpg',
    `${origin}/other-cloud/image/upload/v123/postify/owner_1/asset.jpg`,
    `${origin}/fixture-cloud/image/fetch/example.test/asset.jpg`,
    `${origin}/fixture-cloud/image/private/v123/postify/owner_1/asset.jpg`,
    `${origin}/fixture-cloud/video/upload/v123/postify/owner_1/asset.mp4`,
    `${upload}/c_fill,w_100/v123/postify/owner_1/asset.jpg`,
    `${upload}/v123/postify/owner_2/asset.jpg`,
    `${upload}/v123/postify/owner_2/../owner_1/asset.jpg`,
    `${upload}/v123/postify/owner_1%2Fasset.jpg`,
    `${owned}?x=1`,
    `${owned}#fragment`,
    `${owned} `,
  ]) {
    assert.ok(validateManagedImages([raw], scope), raw)
    await assert.rejects(downloadManagedImage(raw, scope, 1024), /authorized managed upload/)
  }
})

function response(chunks: Buffer[], options: { status?: number; headers?: IncomingMessage['headers'] } = {}) {
  const body = Readable.from(chunks) as unknown as IncomingMessage
  body.statusCode = options.status ?? 200
  body.headers = options.headers ?? { 'content-type': 'image/jpeg' }
  return body
}

test('the download reader rejects redirects, oversized streams and MIME/signature mismatches', async () => {
  const valid = await readManagedImageResponse(response([jpeg.subarray(0, 2), jpeg.subarray(2)]), 'image/jpeg', 8)
  assert.deepEqual(valid, { buffer: jpeg, mimeType: 'image/jpeg' })
  for (const [body, error] of [
    [response([], { status: 302, headers: { location: 'https://example.test/other.jpg' } }), /did not return an image/],
    [response([], { headers: { 'content-type': 'image/jpeg', 'content-length': '9' } }), /size limit/],
    [response([jpeg, Buffer.from([0])]), /size limit/],
    [response([jpeg], { headers: { 'content-type': 'image/png' } }), /content type/],
    [response([Buffer.from('RIFF0000')]), /do not match/],
  ] as const) {
    await assert.rejects(readManagedImageResponse(body, 'image/jpeg', 8), error)
    assert.equal(body.destroyed, true)
  }
})

test('upload ingress caps declared and chunked request bodies before multipart parsing', async () => {
  const form = new FormData()
  form.append('file', new File([Uint8Array.from(jpeg)], 'example.jpg', { type: 'image/jpeg' }))
  const parsed = await readUploadForm(new Request('https://postify.test/upload', { method: 'POST', body: form }))
  assert.ok(parsed.get('file') instanceof File)

  const headers = { 'content-type': 'multipart/form-data; boundary=example' }
  const declared = new Request('https://postify.test/upload', {
    method: 'POST', headers: { ...headers, 'content-length': String(MAX_IMAGE_UPLOAD_BYTES * 2) }, body: '',
  })
  await assert.rejects(readUploadForm(declared), UploadTooLargeError)

  let cancelled = false
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(MAX_IMAGE_UPLOAD_BYTES))
      controller.enqueue(new Uint8Array(128 * 1024))
    },
    cancel() { cancelled = true },
  })
  const chunked = new Request('https://postify.test/upload', { method: 'POST', headers, body, duplex: 'half' } as RequestInit)
  await assert.rejects(readUploadForm(chunked), UploadTooLargeError)
  assert.equal(cancelled, true)
})
