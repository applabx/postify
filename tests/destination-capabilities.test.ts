import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  countDestinationCharacters,
  effectiveDestinationText,
  MANAGED_IMAGE_MAX_BYTES,
  PLATFORMS,
  validateDestinationContent,
} from '../lib/platforms'

const jpeg = 'https://res.cloudinary.com/test/image/upload/v1/postify/owner/photo.jpg'
const png = jpeg.replace('.jpg', '.png')
const mp4 = jpeg.replace('.jpg', '.mp4')

const destination = { platform: 'LINKEDIN', accountType: 'PERSONAL', text: 'Ready', mediaUrls: [] }

test('destination limits apply to the effective override and use shared text for an empty override', () => {
  const shared = 'a'.repeat(3001)
  assert.match(validateDestinationContent({ ...destination, text: effectiveDestinationText(shared, ' ') }) ?? '', /3000 characters/)
  assert.equal(validateDestinationContent({ ...destination, text: effectiveDestinationText(shared, ' short ') }), null)
  assert.equal(effectiveDestinationText('shared', ' override '), 'override')
  assert.equal(countDestinationCharacters('BLUESKY', '👩‍🚀'.repeat(300)), 300)
  assert.match(validateDestinationContent({ ...destination, platform: 'BLUESKY', text: '👩‍🚀'.repeat(300) }) ?? '', /bytes/)
})

test('unsupported account types and unimplemented publishing are refused', () => {
  assert.match(validateDestinationContent({ ...destination, accountType: 'PAGE' }) ?? '', /requires approval/)
  assert.match(validateDestinationContent({ ...destination, platform: 'FACEBOOK', accountType: 'GROUP' }) ?? '', /Facebook Page/)
  assert.match(validateDestinationContent({ ...destination, platform: 'THREADS' }) ?? '', /unavailable/)
  assert.match(validateDestinationContent({ ...destination, platform: 'constructor' }) ?? '', /unavailable/)
})

test('attachment limits enforce count, image formats and verified sizes', () => {
  assert.equal(validateDestinationContent({ ...destination, mediaUrls: [jpeg], mediaSizesBytes: [MANAGED_IMAGE_MAX_BYTES] }), null)
  assert.match(validateDestinationContent({ ...destination, mediaUrls: [jpeg], mediaSizesBytes: [MANAGED_IMAGE_MAX_BYTES + 1] }) ?? '', /8 MiB/)
  assert.match(validateDestinationContent({ ...destination, mediaUrls: [jpeg, png] }) ?? '', /single image/)
  assert.match(validateDestinationContent({ ...destination, mediaUrls: [mp4], mediaTypes: ['image'] }) ?? '', /image formats/)
  assert.match(validateDestinationContent({ ...destination, mediaUrls: [jpeg], mediaTypes: ['video'] }) ?? '', /video publishing/)
  assert.match(validateDestinationContent({ ...destination, platform: 'TWITTER', mediaUrls: [jpeg] }) ?? '', /media publishing is not available/)
  assert.match(validateDestinationContent({ ...destination, platform: 'INSTAGRAM' }) ?? '', /requires at least one image/)
  assert.match(validateDestinationContent({ ...destination, platform: 'INSTAGRAM', mediaUrls: [png] }) ?? '', /JPEG/)
  assert.equal(validateDestinationContent({ ...destination, platform: 'INSTAGRAM', mediaUrls: [jpeg] }), null)
  const blueskyLimit = PLATFORMS.BLUESKY.mediaSupport.maxImageSizeBytes
  assert.match(validateDestinationContent({ ...destination, platform: 'BLUESKY', mediaUrls: [jpeg], mediaSizesBytes: [blueskyLimit + 1] }) ?? '', /1 MB/)
})
