export const MAX_IMAGE_UPLOAD_BYTES = 8 * 1024 * 1024

export function detectImageMime(bytes: Uint8Array): string | null {
  const header = Buffer.from(bytes.subarray(0, 12))
  if (header.length >= 3 && header.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) return 'image/jpeg'
  if (header.length >= 8 && header.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png'
  const gif = header.toString('ascii', 0, 6)
  if (gif === 'GIF87a' || gif === 'GIF89a') return 'image/gif'
  if (header.length === 12 && header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8, 12) === 'WEBP') {
    return 'image/webp'
  }
  return null
}

export class UploadTooLargeError extends Error {}

export async function readUploadForm(req: Request): Promise<FormData> {
  const maxBodyBytes = MAX_IMAGE_UPLOAD_BYTES + 64 * 1024
  const length = req.headers.get('content-length')
  if (length && Number(length) > maxBodyBytes) throw new UploadTooLargeError()
  const contentType = req.headers.get('content-type')
  if (!contentType?.toLowerCase().startsWith('multipart/form-data;') || !req.body) {
    throw new Error('Expected a multipart upload')
  }

  const reader = req.body.getReader()
  const chunks: BlobPart[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.byteLength
      if (size > maxBodyBytes) {
        void reader.cancel().catch(() => {})
        throw new UploadTooLargeError()
      }
      chunks.push(Uint8Array.from(value))
    }
  } finally {
    reader.releaseLock()
  }

  return new Response(new Blob(chunks), { headers: { 'content-type': contentType } }).formData()
}
