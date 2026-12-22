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

test('unsupported account types and unknown platforms are refused', () => {
  // LinkedIn Company Pages are supported through the Community Management API.
  assert.equal(validateDestinationContent({ ...destination, accountType: 'PAGE' }), null)
  assert.match(validateDestinationContent({ ...destination, accountType: 'GROUP' }) ?? '', /LinkedIn personal profile or Company Page/)
  assert.match(validateDestinationContent({ ...destination, platform: 'FACEBOOK', accountType: 'GROUP' }) ?? '', /Facebook Page/)
  assert.match(validateDestinationContent({ ...destination, platform: 'MASTODON' }) ?? '', /unavailable/)
  assert.match(validateDestinationContent({ ...destination, platform: 'constructor' }) ?? '', /unavailable/)
})

test('attachment limits enforce count, image formats and verified sizes', () => {
  assert.equal(validateDestinationContent({ ...destination, mediaUrls: [jpeg], mediaSizesBytes: [MANAGED_IMAGE_MAX_BYTES] }), null)
  assert.match(validateDestinationContent({ ...destination, mediaUrls: [jpeg], mediaSizesBytes: [MANAGED_IMAGE_MAX_BYTES + 1] }) ?? '', /8 MiB/)
  assert.match(validateDestinationContent({ ...destination, mediaUrls: [jpeg, png] }) ?? '', /single image/)
  assert.match(validateDestinationContent({ ...destination, mediaUrls: [mp4], mediaTypes: ['image'] }) ?? '', /image formats/)
  assert.match(validateDestinationContent({ ...destination, mediaUrls: [jpeg], mediaTypes: ['video'] }) ?? '', /MP4/)
  assert.match(validateDestinationContent({ ...destination, platform: 'TWITTER', mediaUrls: [jpeg] }) ?? '', /media publishing is not available/)
  assert.match(validateDestinationContent({ ...destination, platform: 'INSTAGRAM' }) ?? '', /requires at least one image/)
  assert.match(validateDestinationContent({ ...destination, platform: 'INSTAGRAM', mediaUrls: [png] }) ?? '', /JPEG/)
  assert.equal(validateDestinationContent({ ...destination, platform: 'INSTAGRAM', mediaUrls: [jpeg] }), null)
  const blueskyLimit = PLATFORMS.BLUESKY.mediaSupport.maxImageSizeBytes
  assert.match(validateDestinationContent({ ...destination, platform: 'BLUESKY', mediaUrls: [jpeg], mediaSizesBytes: [blueskyLimit + 1] }) ?? '', /1 MB/)
})

test('Telegram enforces text, caption, album, format and URL-fetch size limits', () => {
  const telegram = { platform: 'TELEGRAM', accountType: 'CHANNEL', text: 'Ready', mediaUrls: [] as string[] }
  const mov = 'https://res.cloudinary.com/test/video/upload/v1/postify/owner/clip.mov'
  const album = (n: number) => Array.from({ length: n }, (_, i) => jpeg.replace('photo.jpg', `photo${i}.jpg`))

  assert.equal(validateDestinationContent({ ...telegram, text: 'a'.repeat(4096) }), null)
  assert.match(validateDestinationContent({ ...telegram, text: 'a'.repeat(4097) }) ?? '', /4096 characters/)
  // Captions are capped below the text limit once media is attached.
  assert.match(validateDestinationContent({ ...telegram, text: 'a'.repeat(1025), mediaUrls: [jpeg] }) ?? '', /1024 caption characters/)
  assert.equal(validateDestinationContent({ ...telegram, text: 'a'.repeat(1024), mediaUrls: [jpeg] }), null)
  // Telegram fetches URLs itself: 5 MB photos, 20 MB video.
  assert.equal(validateDestinationContent({ ...telegram, mediaUrls: [jpeg], mediaSizesBytes: [5_000_000] }), null)
  assert.match(validateDestinationContent({ ...telegram, mediaUrls: [jpeg], mediaSizesBytes: [5_000_001] }) ?? '', /5 MB/)
  assert.equal(validateDestinationContent({ ...telegram, mediaUrls: [mp4], mediaTypes: ['video'], mediaSizesBytes: [20_000_000] }), null)
  assert.match(
    validateDestinationContent({ ...telegram, mediaUrls: [mp4], mediaTypes: ['video'], mediaSizesBytes: [20_000_001] }) ?? '',
    /20 MB per video/,
  )
  assert.match(validateDestinationContent({ ...telegram, mediaUrls: [mov], mediaTypes: ['video'] }) ?? '', /video formats: MP4/)
  assert.match(validateDestinationContent({ ...telegram, mediaUrls: [png.replace('.png', '.gif')] }) ?? '', /JPEG, PNG/)
  assert.equal(validateDestinationContent({ ...telegram, mediaUrls: album(10) }), null)
  assert.match(validateDestinationContent({ ...telegram, mediaUrls: album(11) }) ?? '', /up to 10 images/)
  assert.match(validateDestinationContent({ ...telegram, accountType: 'PERSONAL' }) ?? '', /unavailable/)
})

test('WordPress validates the article fields instead of the social caption', () => {
  const wp = { platform: 'WORDPRESS', accountType: 'BLOG', text: '', mediaUrls: [] as string[] }
  const article = { title: 'Article title', content: 'Long-form body' }

  assert.equal(validateDestinationContent({ ...wp, article }), null)
  // The social caption is irrelevant to a WordPress article.
  assert.equal(validateDestinationContent({ ...wp, text: 'social caption', mediaUrls: [jpeg], article }), null)
  assert.match(validateDestinationContent({ ...wp }) ?? '', /article title/)
  assert.match(validateDestinationContent({ ...wp, article: { title: 'T' } }) ?? '', /article content/)
  assert.match(validateDestinationContent({ ...wp, article: { ...article, title: 'a'.repeat(201) } }) ?? '', /200 characters/)
  assert.match(validateDestinationContent({ ...wp, article: { ...article, slug: 'Not A Slug' } }) ?? '', /lowercase slug/)
  assert.match(
    validateDestinationContent({ ...wp, article: { ...article, categories: Array.from({ length: 21 }, (_, i) => i + 1) } }) ?? '',
    /categories/,
  )
  assert.match(validateDestinationContent({ ...wp, accountType: 'PAGE', article }) ?? '', /Reconnect this WordPress site/)
})

test('Threads validates text, media and carousel rules', () => {
  const threads = { platform: 'THREADS', accountType: 'PERSONAL', text: 'Hello', mediaUrls: [] as string[] }
  const png = jpeg.replace('.jpg', '.png')
  assert.equal(validateDestinationContent({ ...threads, text: 'a'.repeat(500) }), null)
  assert.match(validateDestinationContent({ ...threads, text: 'a'.repeat(501) }) ?? '', /500 characters/)
  // Multilingual text counts by character, not by UTF-8 byte length.
  assert.equal(validateDestinationContent({ ...threads, text: 'ế'.repeat(500) }), null)
  assert.match(validateDestinationContent({ ...threads, text: 'ế'.repeat(501) }) ?? '', /500 characters/)
  assert.equal(validateDestinationContent({ ...threads, text: '中'.repeat(500) }), null)
  // Emoji are charged their UTF-8 byte length.
  assert.equal(validateDestinationContent({ ...threads, text: 'a'.repeat(496) + '😀' }), null)
  assert.match(validateDestinationContent({ ...threads, text: 'a'.repeat(497) + '😀' }) ?? '', /500 characters/)
  assert.match(validateDestinationContent({ ...threads, text: '😀'.repeat(126) }) ?? '', /500 characters/)
  assert.equal(validateDestinationContent({ ...threads, mediaUrls: [jpeg] }), null)
  assert.equal(validateDestinationContent({ ...threads, mediaUrls: [jpeg, png] }), null)
  assert.equal(validateDestinationContent({ ...threads, mediaUrls: [jpeg, png, mp4], mediaTypes: ['image', 'image', 'video'], videoDurationSeconds: 30 }), null)
  assert.match(validateDestinationContent({ ...threads, mediaUrls: [jpeg], threads: { topicTag: 'has.dot' } }) ?? '', /topic tags cannot/)
  assert.match(validateDestinationContent({ ...threads, mediaUrls: [jpeg], threads: { replyControl: 'friends' as any } }) ?? '', /reply control/)
  assert.match(validateDestinationContent({ ...threads, mediaUrls: [jpeg.replace('.jpg', '.gif')] }) ?? '', /JPEG or PNG/)
  assert.match(validateDestinationContent({ ...threads, mediaUrls: [mp4], mediaTypes: ['video'], videoDurationSeconds: 301 }) ?? '', /5 minutes/)
  assert.equal(validateDestinationContent({ ...threads, mediaUrls: Array.from({ length: 20 }, (_, i) => jpeg.replace('photo.jpg', `p${i}.jpg`)) }), null)
  assert.match(validateDestinationContent({ ...threads, mediaUrls: Array.from({ length: 21 }, (_, i) => jpeg.replace('photo.jpg', `q${i}.jpg`)) }) ?? '', /up to 20 items/)
})

test('Bluesky native video enforces MP4, one video, 10 minutes and alt text', () => {
  const video = {
    platform: 'BLUESKY', accountType: 'PERSONAL', text: 'Video', mediaUrls: [mp4],
    mediaTypes: ['video'] as const, mediaSizesBytes: [10_000_000],
    videoDurationSeconds: 30, videoWidth: 1080, videoHeight: 1920,
  }
  assert.equal(validateDestinationContent({ ...video, bluesky: { videoAlt: 'A clip' } }), null)
  assert.equal(validateDestinationContent({ ...video, text: 'a'.repeat(300) }), null)
  assert.match(validateDestinationContent({ ...video, text: 'a'.repeat(301) }) ?? '', /300 characters/)
  assert.match(validateDestinationContent({ ...video, mediaUrls: [mp4.replace('.mp4', '.mov')] }) ?? '', /MP4/)
  assert.match(validateDestinationContent({ ...video, mediaUrls: [jpeg, mp4], mediaTypes: ['image', 'video'] }) ?? '', /one video with no images/)
  assert.match(validateDestinationContent({ ...video, videoDurationSeconds: 601 }) ?? '', /10 minutes/)
  assert.match(validateDestinationContent({ ...video, bluesky: { videoAlt: 'a'.repeat(2001) } }) ?? '', /2,000 characters/)
  assert.match(validateDestinationContent({ ...video, mediaSizesBytes: [91 * 1024 * 1024] }) ?? '', /90 MiB/)
  assert.equal(validateDestinationContent({ platform: 'BLUESKY', accountType: 'PERSONAL', text: 'Ready', mediaUrls: [jpeg], mediaTypes: ['image'] }), null)
  assert.match(validateDestinationContent({
    platform: 'BLUESKY', accountType: 'PERSONAL', text: 'Album',
    mediaUrls: Array.from({ length: 5 }, (_, i) => jpeg.replace('photo.jpg', `p${i}.jpg`)),
    mediaTypes: ['image', 'image', 'image', 'image', 'image'],
  }) ?? '', /up to 4 images/)
})

test('one video validates for Threads and the other video destinations', () => {
  const reel = 'https://res.cloudinary.com/test/video/upload/v1/postify/owner/reel.mp4'
  const video = {
    text: 'Video', mediaUrls: [reel], mediaTypes: ['video'] as const, mediaSizesBytes: [10_000_000],
    videoDurationSeconds: 30, videoWidth: 1080, videoHeight: 1920,
  }
  const youtube = {
    title: 'Video title', description: 'Description', tags: ['one'], categoryId: '22',
    privacy: 'public' as const, madeForKids: false, syntheticMedia: false,
  }
  assert.equal(validateDestinationContent({ ...video, platform: 'THREADS', accountType: 'PERSONAL' }), null)
  assert.equal(validateDestinationContent({ ...video, platform: 'BLUESKY', accountType: 'PERSONAL', bluesky: { videoAlt: 'Clip' } }), null)
  assert.equal(validateDestinationContent({ ...video, platform: 'LINKEDIN', accountType: 'PERSONAL' }), null)
  assert.equal(validateDestinationContent({ ...video, platform: 'FACEBOOK', accountType: 'PAGE', facebook: { format: 'reel' } }), null)
  assert.equal(validateDestinationContent({ ...video, platform: 'INSTAGRAM', accountType: 'PERSONAL', instagram: { shareToFeed: true } }), null)
  assert.equal(validateDestinationContent({ ...video, platform: 'YOUTUBE', accountType: 'CHANNEL', youtube }), null)
  assert.equal(validateDestinationContent({ ...video, platform: 'TELEGRAM', accountType: 'CHANNEL' }), null)
  assert.equal(validateDestinationContent({ ...video, platform: 'TIKTOK', accountType: 'PERSONAL', tiktok: { delivery: 'inbox', consent: true } }), null)
})

test('LinkedIn native video validates MP4, duration and single-video rules', () => {
  const li = { platform: 'LINKEDIN', accountType: 'PERSONAL', text: 'Commentary', mediaUrls: [mp4], mediaTypes: ['video'] as const }
  assert.equal(validateDestinationContent({ ...li, videoDurationSeconds: 60 }), null)
  assert.equal(validateDestinationContent({ ...li, videoDurationSeconds: 60, linkedin: { videoTitle: 'Title' } }), null)
  assert.match(validateDestinationContent({ ...li, videoDurationSeconds: 2 }) ?? '', /3 seconds and 30 minutes/)
  assert.match(validateDestinationContent({ ...li, videoDurationSeconds: 1801 }) ?? '', /3 seconds and 30 minutes/)
  assert.match(validateDestinationContent({ ...li, mediaUrls: [mp4.replace('.mp4', '.mov')], mediaTypes: ['video'] }) ?? '', /MP4/)
  assert.match(validateDestinationContent({ ...li, mediaUrls: [mp4, mp4], mediaTypes: ['video', 'video'] }) ?? '', /single video/)
})

test('TikTok requires consent and applies creator-specific limits', () => {
  const tt = { platform: 'TIKTOK', accountType: 'PERSONAL', text: 'Caption', mediaUrls: [mp4], mediaTypes: ['video'] as const }
  const base = {
    tiktok: {
      delivery: 'inbox' as const, consent: true,
      videoDurationSeconds: 30, videoWidth: 1080, videoHeight: 1920,
    },
  }
  assert.equal(validateDestinationContent({ ...tt, ...base }), null)
  assert.match(validateDestinationContent({ ...tt, ...base, tiktok: { delivery: 'inbox' } }) ?? '', /permission to send this video/)
  assert.match(
    validateDestinationContent({ ...tt, ...base, tiktok: { ...base.tiktok, delivery: 'direct' } }) ?? '',
    /privacy options/,
  )
  assert.equal(validateDestinationContent({
    ...tt, ...base,
    tiktok: { ...base.tiktok, delivery: 'direct', privacy: 'PUBLIC_TO_EVERYONE' },
  }), null)
  assert.match(
    validateDestinationContent({ ...tt, ...base, tiktok: { ...base.tiktok, creatorMaxDurationSeconds: 30 }, videoDurationSeconds: 31 }) ?? '',
    /up to 30 seconds/,
  )
  assert.match(validateDestinationContent({ ...tt, ...base, videoWidth: 100, videoHeight: 1920 }) ?? '', /360 and 4096/)
  assert.match(validateDestinationContent({ ...tt, mediaUrls: [mp4, mp4], mediaTypes: ['video', 'video'], tiktok: base.tiktok }) ?? '', /exactly one video/)
  assert.match(validateDestinationContent({ ...tt, mediaUrls: [jpeg], mediaTypes: ['image'], tiktok: base.tiktok }) ?? '', /video attachments/)
})

test('Facebook Reels enforce the documented 9:16, 3-90s and resolution rules', () => {
  const fb = { platform: 'FACEBOOK', accountType: 'PAGE', text: 'Caption', mediaUrls: [] as string[] }
  const reel = {
    mediaUrls: [mp4], mediaTypes: ['video'], facebook: { format: 'reel' as const },
    videoDurationSeconds: 30, videoWidth: 1080, videoHeight: 1920, mediaSizesBytes: [1_000_000],
  }
  assert.equal(validateDestinationContent({ ...fb, ...reel }), null)
  assert.match(validateDestinationContent({ ...fb, ...reel, videoDurationSeconds: 2 }) ?? '', /3 and 90 seconds/)
  assert.match(validateDestinationContent({ ...fb, ...reel, videoDurationSeconds: 91 }) ?? '', /3 and 90 seconds/)
  assert.match(validateDestinationContent({ ...fb, ...reel, videoWidth: 480, videoHeight: 854 }) ?? '', /540×960/)
  assert.match(validateDestinationContent({ ...fb, ...reel, videoWidth: 1080, videoHeight: 1080 }) ?? '', /9:16/)
  assert.match(validateDestinationContent({ ...fb, mediaUrls: [mp4.replace('.mp4', '.mov')], mediaTypes: ['video'], facebook: { format: 'reel' } }) ?? '', /MP4/)
  assert.match(validateDestinationContent({ ...fb, mediaUrls: [jpeg], mediaTypes: ['image'], facebook: { format: 'reel' } }) ?? '', /need a single video/)
  // Native Page video keeps accepting MP4/MOV without Reels-only restrictions.
  assert.equal(validateDestinationContent({ ...fb, mediaUrls: [mp4], mediaTypes: ['video'], facebook: { format: 'video' } }), null)
  assert.equal(validateDestinationContent({ ...fb, mediaUrls: [mp4.replace('.mp4', '.mov')], mediaTypes: ['video'], facebook: { format: 'video' } }), null)
})

test('Instagram Reels validate format, duration, aspect and carousel limits', () => {
  const ig = { platform: 'INSTAGRAM', accountType: 'PERSONAL', text: 'Caption', mediaUrls: [] as string[] }
  const video = { mediaUrls: [mp4], mediaTypes: ['video'], videoDurationSeconds: 12, videoWidth: 1080, videoHeight: 1920 }
  assert.equal(validateDestinationContent({ ...ig, ...video }), null)
  assert.match(validateDestinationContent({ ...ig, ...video, videoDurationSeconds: 2 }) ?? '', /between 3 seconds and 15 minutes/)
  assert.match(validateDestinationContent({ ...ig, ...video, videoDurationSeconds: 901 }) ?? '', /between 3 seconds and 15 minutes/)
  assert.match(validateDestinationContent({ ...ig, ...video, videoWidth: 3, videoHeight: 1080 }) ?? '', /aspect ratio/)
  assert.match(validateDestinationContent({ ...ig, ...video, videoWidth: 4000, videoHeight: 300 }) ?? '', /aspect ratio/)
  assert.match(validateDestinationContent({ ...ig, mediaUrls: [mp4, mp4], mediaTypes: ['video', 'video'] }) ?? '', /single video/)
  assert.match(validateDestinationContent({ ...ig, mediaUrls: [mp4], mediaTypes: ['video'], mediaSizesBytes: [91 * 1024 * 1024] }) ?? '', /90 MiB/)
  assert.match(validateDestinationContent({ ...ig, mediaUrls: [mp4], mediaTypes: ['image'] }) ?? '', /image formats: JPEG/)
  assert.match(validateDestinationContent({ ...ig, mediaUrls: [jpeg, mp4], mediaTypes: ['image', 'video'] }) ?? '', /single video/)
  assert.match(validateDestinationContent({ ...ig, mediaUrls: [jpeg], instagram: { coverUrl: 'http://insecure.test/a.jpg' } }) ?? '', /cover image/)
  const album = Array.from({ length: 10 }, (_, i) => jpeg.replace('photo.jpg', `photo${i}.jpg`))
  assert.equal(validateDestinationContent({ ...ig, mediaUrls: album }), null)
  assert.match(validateDestinationContent({ ...ig, mediaUrls: [...album, jpeg.replace('.jpg', '-x.jpg')] }) ?? '', /up to 10 images/)
})

test('YouTube requires one video and its own metadata', () => {
  const youtube = {
    platform: 'YOUTUBE', accountType: 'CHANNEL', text: '', mediaUrls: [] as string[],
    youtube: {
      title: 'Video title', description: 'Description', tags: ['one', 'two'], categoryId: '22',
      privacy: 'public' as const, madeForKids: false, syntheticMedia: false,
    },
  }
  assert.equal(validateDestinationContent({ ...youtube, mediaUrls: [mp4], mediaTypes: ['video'], mediaSizesBytes: [64] }), null)
  assert.match(validateDestinationContent({ ...youtube, mediaUrls: [] }) ?? '', /exactly one video/)
  assert.match(validateDestinationContent({ ...youtube, mediaUrls: [jpeg], mediaTypes: ['image'] }) ?? '', /only accepts video/)
  assert.match(
    validateDestinationContent({ ...youtube, mediaUrls: [mp4], mediaTypes: ['video'], mediaSizesBytes: [91 * 1024 * 1024] }) ?? '',
    /90 MiB/,
  )
  assert.match(
    validateDestinationContent({ ...youtube, mediaUrls: [mp4], mediaTypes: ['video'], youtube: { ...youtube.youtube, title: '' } }) ?? '',
    /video title/,
  )
  assert.match(
    validateDestinationContent({ ...youtube, mediaUrls: [mp4], mediaTypes: ['video'], youtube: { ...youtube.youtube, madeForKids: undefined } }) ?? '',
    /made for kids/,
  )
  assert.match(validateDestinationContent({ ...youtube, mediaUrls: [mp4], mediaTypes: ['video'], accountType: 'PERSONAL' }) ?? '', /unavailable/)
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
