import { NextRequest, NextResponse } from 'next/server'
import { getServerSession } from 'next-auth'
import { authOptions } from '@/lib/auth'
import { MAX_IMAGE_UPLOAD_BYTES, MAX_VIDEO_UPLOAD_BYTES, readUploadForm, UploadTooLargeError } from '@/lib/image-upload'
import { MediaUploadError, storeMediaUpload } from '@/lib/cloudinary-upload'
import { formatMiB } from '@/lib/upload-limits'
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

  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim()
  const apiKey = process.env.CLOUDINARY_API_KEY?.trim()
  const apiSecret = process.env.CLOUDINARY_API_SECRET?.trim()
  if (!cloudName || !/^[A-Za-z0-9_-]{1,128}$/.test(cloudName) || !apiKey || !apiSecret) {
    return NextResponse.json({ error: 'Media uploads are unavailable' }, { status: 503 })
  }

  let formData: FormData
  try {
    formData = await readUploadForm(req, MAX_VIDEO_UPLOAD_BYTES + 64 * 1024)
  } catch (error) {
    if (error instanceof UploadTooLargeError) {
      return NextResponse.json(
        { error: `File is too large. Videos are limited to ${formatMiB(MAX_VIDEO_UPLOAD_BYTES)} and images to ${formatMiB(MAX_IMAGE_UPLOAD_BYTES)}.` },
        { status: 413 },
      )
    }
    return NextResponse.json({ error: 'Invalid multipart upload' }, { status: 400 })
  }

  const [file, ...extraFiles] = formData.getAll('file')
  if (!(file instanceof File) || extraFiles.length) {
    return NextResponse.json({ error: 'Provide one image or video file' }, { status: 400 })
  }

  const isVideo = file.type.startsWith('video/')
  const limit = isVideo ? MAX_VIDEO_UPLOAD_BYTES : MAX_IMAGE_UPLOAD_BYTES
  if (file.size > limit) {
    return NextResponse.json(
      {
        error: isVideo
          ? `Video exceeds the ${formatMiB(MAX_VIDEO_UPLOAD_BYTES)} upload limit`
          : `Image exceeds the ${formatMiB(MAX_IMAGE_UPLOAD_BYTES)} upload limit`,
      },
      { status: 413 },
    )
  }

  try {
    const stored = await storeMediaUpload({ file, ownerId: session.user.id, cloudName, apiKey, apiSecret })
    return NextResponse.json(stored)
  } catch (error) {
    if (error instanceof MediaUploadError) {
      if (error.status >= 500) console.error('Upload error:', safeError(error))
      return NextResponse.json({ error: error.message }, { status: error.status })
    }
    console.error('Upload error:', safeError(error))
    return NextResponse.json({ error: 'Upload failed. Please try again.' }, { status: 502 })
  }
}
