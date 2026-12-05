import { test } from 'node:test'
import assert from 'node:assert/strict'
import { detectImageMime, detectVideoMime, readUploadForm, UploadTooLargeError } from '../lib/image-upload'
import { parseManagedVideo, validateManagedMedia } from '../lib/managed-media'
import { MAX_IMAGE_UPLOAD_BYTES, MAX_VIDEO_UPLOAD_BYTES } from '../lib/upload-limits'

const scope = { cloudName: 'fixture-cloud', ownerId: 'owner_1' }
const origin = 'https://res.cloudinary.com'
const videoUpload = `${origin}/fixture-cloud/video/upload`
const ownedVideo = `${videoUpload}/v123/postify/owner_1/32e7ed87-d371-486f-9f8a-5e29b7a24f44-3200.mp4`
const ownedImage = `${origin}/fixture-cloud/image/upload/v123/postify/owner_1/asset.jpg`

function ftyp(brand: string): Uint8Array {
  const header = Buffer.alloc(16)
  header.write('0000', 0, 'ascii')
  header.write('ftyp', 4, 'ascii')
  header.write(brand, 8, 'ascii')
  return new Uint8Array(header)
}

test('video sniffing recognises MP4 and QuickTime containers and nothing else', () => {
  assert.equal(detectVideoMime(ftyp('isom')), 'video/mp4')
  assert.equal(detectVideoMime(ftyp('mp42')), 'video/mp4')
  assert.equal(detectVideoMime(ftyp('M4V ')), 'video/mp4')
  assert.equal(detectVideoMime(ftyp('qt  ')), 'video/quicktime')
  for (const bytes of [
    new Uint8Array(0),
    new Uint8Array(4),
    ftyp('heic'),
    ftyp('avif'),
    new Uint8Array(Buffer.from('ffd8ffe001020304', 'hex')),
  ]) {
    assert.equal(detectVideoMime(bytes), null)
  }
  // Image sniffing keeps working independently of the video branch.
  assert.equal(detectImageMime(new Uint8Array(Buffer.from('ffd8ffe001020304', 'hex'))), 'image/jpeg')
  assert.equal(detectImageMime(ftyp('isom')), null)
})

test('the video limit stays inside the provider and proxy body caps', () => {
  assert.equal(MAX_IMAGE_UPLOAD_BYTES, 8 * 1024 * 1024)
  assert.ok(MAX_VIDEO_UPLOAD_BYTES > MAX_IMAGE_UPLOAD_BYTES)
  // Cloudinary free plan and Cloudflare both cap a request at 100 MB.
  assert.ok(MAX_VIDEO_UPLOAD_BYTES + 1024 * 1024 <= 100 * 1000 * 1000)
})

test('managed video URLs must be canonical, owner-namespaced video deliveries', () => {
  const media = parseManagedVideo(ownedVideo, scope)
  assert.equal(media?.url.href, ownedVideo)
  assert.equal(media?.mimeType, 'video/mp4')
  assert.equal(media?.publicId, 'postify/owner_1/32e7ed87-d371-486f-9f8a-5e29b7a24f44-3200')

  for (const raw of [
    'https://example.test/clip.mp4',
    `${ownedVideo}?x=1`,
    `${ownedVideo}#fragment`,
    `${origin}/other-cloud/video/upload/v123/postify/owner_1/clip.mp4`,
    `${videoUpload}/v123/postify/owner_2/clip.mp4`,
    `${videoUpload}/v123/postify/owner_1/clip.avi`,
    `${videoUpload}/f_mp4/v123/postify/owner_1/clip.mp4`,
    `${videoUpload}/v0/postify/owner_1/clip.mp4`,
    `${videoUpload}/v123/postify/owner_1/nested/clip.mp4`,
    `${origin}/fixture-cloud/image/upload/v123/postify/owner_1/clip.mp4`,
  ]) {
    assert.equal(parseManagedVideo(raw, scope), null, raw)
  }
})

test('the publish gate accepts one managed video and rejects unmanaged or mistyped media', () => {
  assert.equal(validateManagedMedia([ownedImage], ['image'], scope), null)
  assert.equal(validateManagedMedia([ownedVideo], ['video'], scope), null)

  assert.match(
    String(validateManagedMedia(['https://example.test/clip.mp4'], ['video'], scope)),
    /Only videos uploaded through your Postify account/,
  )
  // A video URL declared as an image cannot slip through the image parser.
  assert.match(
    String(validateManagedMedia([ownedVideo], ['image'], scope)),
    /Only image attachments uploaded through your Postify account/,
  )
  // Without an explicit type, media is treated as images — so a video URL fails.
  assert.match(
    String(validateManagedMedia([ownedVideo], undefined, scope)),
    /Only image attachments/,
  )
})

test('upload ingress honours the video request-body budget', async () => {
  const headers = { 'content-type': 'multipart/form-data; boundary=example' }
  const overVideo = new Request('https://postify.test/upload', {
    method: 'POST', headers: { ...headers, 'content-length': String(MAX_VIDEO_UPLOAD_BYTES + 1024 * 1024) }, body: '',
  })
  await assert.rejects(readUploadForm(overVideo, MAX_VIDEO_UPLOAD_BYTES + 64 * 1024), UploadTooLargeError)

  const form = new FormData()
  form.append('file', new File([Uint8Array.from([1, 2, 3])], 'clip.mp4', { type: 'video/mp4' }))
  const parsed = await readUploadForm(
    new Request('https://postify.test/upload', { method: 'POST', body: form }),
    MAX_VIDEO_UPLOAD_BYTES + 64 * 1024,
  )
  assert.ok(parsed.get('file') instanceof File)
})
