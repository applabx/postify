const DELIVERY_ORIGIN = 'https://res.cloudinary.com'
const NAMESPACE_SEGMENT = /^[A-Za-z0-9_-]{1,128}$/

const VIDEO_FORMATS: Record<string, string> = { mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/x-m4v' }

const IMAGE_FORMATS: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
}

export function managedMediaNamespace(ownerId: string): string | null {
  return NAMESPACE_SEGMENT.test(ownerId) ? `postify/${ownerId}` : null
}

type ManagedMediaScope = {
  ownerId: string
  cloudName?: string
}

export function parseManagedImage(raw: string, scope: ManagedMediaScope) {
  const cloudName = scope.cloudName ?? process.env.CLOUDINARY_CLOUD_NAME
  const namespace = managedMediaNamespace(scope.ownerId)
  if (!cloudName || !NAMESPACE_SEGMENT.test(cloudName) || !namespace) return null

  // Match the canonical delivery URL itself. URL normalization must not turn
  // an encoded, decorated, transformed or otherwise noncanonical path into one.
  const prefix = `${DELIVERY_ORIGIN}/${cloudName}/image/upload/`
  if (!raw.startsWith(prefix)) return null
  const [version, app, owner, filename, ...extra] = raw.slice(prefix.length).split('/')
  if (!/^v[1-9][0-9]{0,15}$/.test(version) || `${app}/${owner}` !== namespace || extra.length) return null

  const match = filename?.match(/^([A-Za-z0-9_-]{1,128})\.(jpg|jpeg|png|gif|webp)$/)
  if (!match) return null

  return {
    url: new URL(raw),
    mimeType: IMAGE_FORMATS[match[2]],
    publicId: `${namespace}/${match[1]}`,
  }
}

// Signed uploads include their verified byte size in the issued public ID.
export function parseManagedVideo(raw: string, scope: ManagedMediaScope) {
  const cloudName = scope.cloudName ?? process.env.CLOUDINARY_CLOUD_NAME
  const namespace = managedMediaNamespace(scope.ownerId)
  if (!cloudName || !NAMESPACE_SEGMENT.test(cloudName) || !namespace) return null

  const prefix = `${DELIVERY_ORIGIN}/${cloudName}/video/upload/`
  if (!raw.startsWith(prefix)) return null
  const [version, app, owner, filename, ...extra] = raw.slice(prefix.length).split('/')
  if (!/^v[1-9][0-9]{0,15}$/.test(version) || `${app}/${owner}` !== namespace || extra.length) return null
  const match = filename?.match(/^([A-Za-z0-9_-]{1,128})\.(mp4|mov|m4v)$/)
  if (!match) return null
  return { url: new URL(raw), mimeType: VIDEO_FORMATS[match[2]], publicId: `${namespace}/${match[1]}` }
}

export function validateManagedMedia(urls: string[], mediaTypes: string[] | undefined, scope: ManagedMediaScope): string | null {
  for (const [i, url] of urls.entries()) {
    const kind = mediaTypes?.[i]
    const ok = kind === 'video' ? !!parseManagedVideo(url, scope) : !!parseManagedImage(url, scope)
    if (!ok) {
      return kind === 'video'
        ? 'Only videos uploaded through your Postify account are supported. Upload the video again.'
        : 'Only image attachments uploaded through your Postify account are supported. Upload the attachment again.'
    }
  }
  return null
}

// The signed upload embeds its verified byte size in the public id. Video
// extensions end in a digit (mp4, m4v), so the extension class includes digits.
export function getManagedImageSize(raw: string): number | undefined {
  const match = raw.match(/\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}-([1-9][0-9]{0,7})\.[a-z0-9]+$/)
  return match ? Number(match[1]) : undefined
}

export function validateManagedImages(urls: string[], scope: ManagedMediaScope): string | null {
  return urls.some(url => !parseManagedImage(url, scope))
    ? 'Only image attachments uploaded through your Postify account are supported. Upload the attachment again.'
    : null
}
