import { lookup } from 'node:dns/promises'
import { get } from 'node:https'
import { basename, join } from 'node:path'
import { readFile } from 'node:fs/promises'
import type { IncomingMessage } from 'node:http'
import type { TLSSocket } from 'node:tls'
import { ipIsPrivate } from './media-url'
import { parseManagedImage } from './managed-media'
import { detectImageMime } from './image-upload'

const CONNECT_TIMEOUT_MS = 5_000
const DOWNLOAD_TIMEOUT_MS = 20_000

// Restrict this client to IPv4 and validate the address supplied to the socket.
// The URL hostname is retained for SNI and TLS certificate verification.
function publicIpv4(address: string): boolean {
  const [a, b, c] = address.split('.').map(Number)
  return !ipIsPrivate(address) &&
    !(a === 192 && b === 88 && c === 99) &&
    !(a === 198 && b === 51 && c === 100) &&
    !(a === 203 && b === 0 && c === 113)
}

export async function readManagedImageResponse(
  response: IncomingMessage,
  expectedMime: string,
  maximumBytes: number,
): Promise<{ buffer: Buffer; mimeType: string }> {
  try {
    if (response.statusCode !== 200) throw new Error('Media download did not return an image')
    const mimeType = response.headers['content-type']?.split(';')[0].trim().toLowerCase()
    if (mimeType !== expectedMime || (response.headers['content-encoding'] ?? 'identity') !== 'identity') {
      throw new Error('Media download has an unsupported content type')
    }
    if (Number(response.headers['content-length']) > maximumBytes) {
      throw new Error('Image exceeds the destination size limit')
    }

    const chunks: Buffer[] = []
    let size = 0
    for await (const chunk of response) {
      size += chunk.length
      if (size > maximumBytes) throw new Error('Image exceeds the destination size limit')
      chunks.push(chunk)
    }

    const buffer = Buffer.concat(chunks, size)
    if (detectImageMime(buffer) !== mimeType) throw new Error('Media bytes do not match the declared image type')
    return { buffer, mimeType }
  } finally {
    response.destroy()
  }
}

export async function downloadManagedImage(
  raw: string,
  scope: Parameters<typeof parseManagedImage>[1],
  maximumBytes: number,
) {
  const media = parseManagedImage(raw, scope)
  if (!media) throw new Error('Image is not an authorized managed upload')

  // Local fixture seam (never enabled in production): serve managed image bytes
  // from FAKE_CLOUDINARY_MEDIA_DIR for browser acceptance runs.
  if (process.env.ALLOW_MEDIA_FIXTURES === 'true' && process.env.MEDIA_DOWNLOAD_FIXTURE_DIR) {
    try {
      const buffer = await readFile(join(process.env.MEDIA_DOWNLOAD_FIXTURE_DIR, basename(media.url.pathname)))
      if (buffer.length > maximumBytes) throw new Error('Image exceeds the destination size limit')
      if (detectImageMime(buffer) !== media.mimeType) throw new Error('Media bytes do not match the declared image type')
      return { buffer, mimeType: media.mimeType }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }

  return new Promise<{ buffer: Buffer; mimeType: string }>((resolve, reject) => {
    const req = get(media.url, {
      agent: false,
      family: 4,
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
      headers: { Accept: media.mimeType, 'Accept-Encoding': 'identity' },
      lookup: (hostname, _options, callback) => {
        void lookup(hostname, { all: true, family: 4 }).then(records => {
          if (!records.length || records.some(record => !publicIpv4(record.address))) {
            callback(new Error('Media host has no acceptable public address'), '', 4)
            return
          }
          callback(null, records[0].address, 4)
        }, () => callback(new Error('Media host did not resolve'), '', 4))
      },
    }, response => {
      clearTimeout(connectTimer)
      void readManagedImageResponse(response, media.mimeType, maximumBytes).then(resolve, reject)
    })

    const connectTimer = setTimeout(() => req.destroy(new Error('Media connection timed out')), CONNECT_TIMEOUT_MS)
    req.on('socket', socket => {
      const tlsSocket = socket as TLSSocket
      tlsSocket.once('secureConnect', () => clearTimeout(connectTimer))
    })
    req.on('error', error => {
      clearTimeout(connectTimer)
      reject(error)
    })
  })
}
