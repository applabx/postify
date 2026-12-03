import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { createHash, randomUUID } from 'node:crypto'
import { detectImageMime, MAX_IMAGE_UPLOAD_BYTES, readUploadForm, UploadTooLargeError } from '@/lib/image-upload'
import { managedMediaNamespace, parseManagedImage } from '@/lib/managed-media'
import { rateLimitAsync, rateLimitKey, RATE_LIMITS } from '@/lib/rate-limit'
import { safeError } from '@/lib/safe-error'

export async function POST(req: NextRequest) {
  const session = await getServerSession(authOptions)
  if (!session?.user?.id) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const rl = await rateLimitAsync(rateLimitKey(session.user.id, 'upload'), RATE_LIMITS.upload)
  if (!rl.allowed) {
    return NextResponse.json({ error: 'Upload limit reached. Please wait.' }, { status: 429 })
  }

  const cloudName = process.env.CLOUDINARY_CLOUD_NAME
  const apiKey = process.env.CLOUDINARY_API_KEY
  const apiSecret = process.env.CLOUDINARY_API_SECRET
  const namespace = managedMediaNamespace(session.user.id)
  if (!cloudName || !/^[A-Za-z0-9_-]{1,128}$/.test(cloudName) || !apiKey || !apiSecret || !namespace) {
    return NextResponse.json({ error: 'Media uploads are unavailable' }, { status: 503 })
  }

  let formData: FormData
  try {
    formData = await readUploadForm(req)
  } catch (error) {
    if (error instanceof UploadTooLargeError) {
      return NextResponse.json({ error: 'Image exceeds the 8 MiB upload limit' }, { status: 413 })
    }
    return NextResponse.json({ error: 'Invalid multipart upload' }, { status: 400 })
  }

  const [file, ...extraFiles] = formData.getAll('file')
  if (!(file instanceof File) || extraFiles.length) {
    return NextResponse.json({ error: 'Provide one image file' }, { status: 400 })
  }
  if (file.size > MAX_IMAGE_UPLOAD_BYTES) {
    return NextResponse.json({ error: 'Image exceeds the 8 MiB upload limit' }, { status: 413 })
  }
  const mimeType = detectImageMime(new Uint8Array(await file.slice(0, 12).arrayBuffer()))
  if (!mimeType || file.type !== mimeType) {
    return NextResponse.json({ error: 'Upload a JPEG, PNG, GIF or WebP image with a matching file type' }, { status: 400 })
  }

  // Set the delivery namespace explicitly in both Cloudinary folder modes.
  const publicId = `${namespace}/${randomUUID()}-${file.size}`
  const timestamp = String(Math.floor(Date.now() / 1000))
  const signedParams = { overwrite: 'false', public_id: publicId, timestamp }
  const signatureInput = Object.entries(signedParams).map(([name, value]) => `${name}=${value}`).join('&')
  const signature = createHash('sha256').update(signatureInput + apiSecret).digest('hex')

  const cloudinaryForm = new FormData()
  cloudinaryForm.append('file', file)
  cloudinaryForm.append('api_key', apiKey)
  cloudinaryForm.append('signature', signature)
  for (const [name, value] of Object.entries(signedParams)) cloudinaryForm.append(name, value)

  try {
    const uploadRes = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/image/upload`, {
      method: 'POST',
      body: cloudinaryForm,
      redirect: 'error',
      signal: AbortSignal.timeout(45_000),
    })
    if (!uploadRes.ok) {
      await uploadRes.body?.cancel()
      throw new Error(`Cloudinary upload returned HTTP ${uploadRes.status}`)
    }

    const result = await uploadRes.json()
    const managed = typeof result.secure_url === 'string'
      ? parseManagedImage(result.secure_url, { ownerId: session.user.id, cloudName })
      : null
    if (!managed || managed.publicId !== publicId || result.public_id !== publicId || managed.mimeType !== mimeType) {
      throw new Error('Cloudinary returned an unexpected asset')
    }

    return NextResponse.json({
      url: managed.url.href,
      publicId,
      width: result.width,
      height: result.height,
      format: result.format,
      resourceType: 'image',
    })
  } catch (error) {
    console.error('Upload error:', safeError(error))
    return NextResponse.json({ error: 'Upload failed' }, { status: 502 })
  }
}
