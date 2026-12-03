import parseTweet from 'twitter-text/dist/parseTweet'
import { validateServerDestinationContent as validateDestinationContent } from '../lib/platform-validation'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  countDestinationCharacters,
  effectiveDestinationText,
  MANAGED_IMAGE_MAX_BYTES,
  PLATFORMS,
  validateDestinationContent as validateClientDestinationContent,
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

test('X applies provider weights to CJK, joined emoji, and t.co links', () => {
  const x = { ...destination, platform: 'TWITTER' }
  const joinedEmoji = '👩‍🚀'
  const link = `https://example.com/${'a'.repeat(360)}`

  assert.equal(countDestinationCharacters('TWITTER', '漢'.repeat(140), parseTweet), 280)
  assert.equal(validateDestinationContent({ ...x, text: '漢'.repeat(140) }), null)
  assert.match(validateDestinationContent({ ...x, text: '漢'.repeat(141) }) ?? '', /280 weighted characters.*282/)
  assert.equal(countDestinationCharacters('TWITTER', joinedEmoji.repeat(140), parseTweet), 280)
  assert.equal(validateDestinationContent({ ...x, text: joinedEmoji.repeat(140) }), null)
  assert.match(validateDestinationContent({ ...x, text: joinedEmoji.repeat(141) }) ?? '', /280 weighted characters.*282/)
  assert.equal(countDestinationCharacters('TWITTER', link, parseTweet), 23)
  assert.equal(validateDestinationContent({ ...x, text: `${'a'.repeat(256)} ${link}` }), null)
  assert.match(validateDestinationContent({ ...x, text: `${'a'.repeat(257)} ${link}` }) ?? '', /280 weighted characters.*281/)
  assert.match(validateDestinationContent({ ...x, text: 'Hello\uffff' }) ?? '', /does not accept some characters/)
})

test('X composer blocks submission until weighted validation has loaded', () => {
  const x = { ...destination, platform: 'TWITTER', text: '漢'.repeat(141) }
  assert.match(validateClientDestinationContent(x) ?? '', /text validation is loading/)
  assert.match(validateClientDestinationContent(x, parseTweet) ?? '', /280 weighted characters.*282/)
})
