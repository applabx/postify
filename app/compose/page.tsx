'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import { useSession } from 'next-auth/react'
import { useRouter } from 'next/navigation'
import styles from './compose.module.css'
import { countDestinationCharacters, detectMediaType, effectiveDestinationText, PLATFORMS, validateDestinationContent, type XTextParser } from '@/lib/platforms'
import { Icon, PlatformIcon } from '../icons'
import { APP_TZ, APP_TZ_LABEL, dayKeyInZone, formatInZone, validateSchedule, zonedTimeToUtc } from '@/lib/time'
import { formatMiB, MAX_IMAGE_UPLOAD_BYTES, MAX_VIDEO_UPLOAD_BYTES } from '@/lib/upload-limits'
import { YOUTUBE_SHORTS_GUIDANCE } from '@/lib/youtube-meta'
import { useBrand } from '../brand-ui/brand-context'

type MediaKind = 'image' | 'video'

type WordPressArticleState = {
  title: string
  content: string
  excerpt: string
  slug: string
  categories: number[]
  tags: number[]
  featuredImageUrl: string
  status: 'publish' | 'draft'
}

function emptyArticle(): WordPressArticleState {
  return { title: '', content: '', excerpt: '', slug: '', categories: [], tags: [], featuredImageUrl: '', status: 'publish' }
}

type WordPressTerm = { id: number; name: string; slug: string; count: number }

type TikTokState = {
  delivery: 'direct' | 'inbox'
  privacy: string
  disableComment: boolean
  disableDuet: boolean
  disableStitch: boolean
  coverSeconds: string
  brandContent: boolean
  brandOrganic: boolean
  aigc: boolean
  consent: boolean
}

function emptyTikTok(delivery: 'direct' | 'inbox' = 'inbox'): TikTokState {
  return {
    delivery,
    privacy: '',
    disableComment: false,
    disableDuet: false,
    disableStitch: false,
    coverSeconds: '',
    brandContent: false,
    brandOrganic: false,
    aigc: false,
    consent: false,
  }
}

type TikTokCreator = {
  nickname: string
  username: string
  avatarUrl: string | null
  privacyOptions: string[]
  commentDisabled: boolean
  duetDisabled: boolean
  stitchDisabled: boolean
  maxVideoPostDurationSeconds: number
}

type ThreadsState = { replyControl: string; topicTag: string }

function emptyThreads(): ThreadsState {
  return { replyControl: 'everyone', topicTag: '' }
}

type BlueskyState = { videoAlt: string; width?: number; height?: number }

function emptyBluesky(): BlueskyState {
  return { videoAlt: '' }
}

type LinkedInState = { videoTitle: string }

function emptyLinkedIn(): LinkedInState {
  return { videoTitle: '' }
}

type FacebookState = {
  format: 'video' | 'reel'
}

function emptyFacebook(): FacebookState {
  return { format: 'video' }
}

type InstagramState = {
  shareToFeed: boolean
  coverUrl: string
}

function emptyInstagram(): InstagramState {
  return { shareToFeed: true, coverUrl: '' }
}

type VideoMetadata = { duration: number; width: number; height: number }

type YouTubeState = {
  title: string
  description: string
  tags: string
  categoryId: string
  privacy: 'public' | 'unlisted' | 'private'
  madeForKids: boolean
  syntheticMedia: boolean
  thumbnailUrl: string
  playlistId: string
}

function emptyYouTube(): YouTubeState {
  return {
    title: '', description: '', tags: '', categoryId: '',
    // Private is the safe default: never assume public visibility was granted.
    privacy: 'private', madeForKids: false, syntheticMedia: false,
    thumbnailUrl: '', playlistId: '',
  }
}

const MAX_MEDIA_ATTACHMENTS = 4

function mediaKindOf(url: string): MediaKind {
  return detectMediaType(url) === 'video' ? 'video' : 'image'
}

/** Telegram (and similar providers) cap media captions below the text limit. */
function destinationLimit(platform: string, hasMedia: boolean): number {
  const capability = PLATFORMS[platform as keyof typeof PLATFORMS]
  if (!capability) return 0
  if (hasMedia && 'mediaCaptionLimit' in capability && typeof capability.mediaCaptionLimit === 'number') {
    return capability.mediaCaptionLimit
  }
  return capability.charLimit
}

interface SocialAccount {
  id: string
  platform: string
  accountType: string
  name: string
  handle?: string
  avatarUrl?: string
  isExpired?: boolean
  isActive?: boolean
  scopes?: string[]
}

interface GroupedAccounts {
  [platform: string]: SocialAccount[]
}

function getReadinessIssues(params: {
  accounts: GroupedAccounts
  selectedAccountIds: Set<string>
  mediaUrls: string[]
  text: string
  overrides: Record<string, string>
  articles: Record<string, WordPressArticleState>
  youtube: Record<string, YouTubeState>
  instagram: Record<string, InstagramState>
  facebook: Record<string, FacebookState>
  tiktok: Record<string, TikTokState>
  tiktokCreators: Record<string, TikTokCreator | null>
  linkedin: Record<string, LinkedInState>
  threads: Record<string, ThreadsState>
  bluesky: Record<string, BlueskyState>
  videoMeta: Record<string, VideoMetadata>
  parseXText?: XTextParser
  xValidationFailed: boolean
}): string[] {
  const { accounts, selectedAccountIds, mediaUrls, text, overrides, articles, youtube, instagram, facebook, tiktok, tiktokCreators, linkedin, threads, bluesky, videoMeta, parseXText, xValidationFailed } = params
  const videoUrl = mediaUrls.find(url => detectMediaType(url) === 'video')
  const video = videoUrl ? videoMeta[videoUrl] : undefined
  const issues: string[] = []
  for (const account of Object.values(accounts).flat()) {
    if (!selectedAccountIds.has(account.id)) continue
    if (account.platform === 'TWITTER' && xValidationFailed) {
      issues.push('Could not load X text validation. Reload the page to try again.')
      continue
    }
    if (account.isExpired) issues.push(`Reconnect ${account.name} before posting.`)
    const error = validateDestinationContent({
      platform: account.platform,
      accountType: account.accountType,
      text: effectiveDestinationText(text, overrides[account.id]),
      mediaUrls,
      ...(account.platform === 'WORDPRESS' && { article: articles[account.id] }),
      ...(account.platform === 'YOUTUBE' && { youtube: youtube[account.id] }),
      ...(account.platform === 'INSTAGRAM' && {
        instagram: instagram[account.id],
        ...(videoMeta[mediaUrls[0]] && {
          videoDurationSeconds: videoMeta[mediaUrls[0]].duration,
          videoWidth: videoMeta[mediaUrls[0]].width,
          videoHeight: videoMeta[mediaUrls[0]].height,
        }),
      }),
      ...(account.platform === 'BLUESKY' && {
        bluesky: {
          ...bluesky[account.id],
          ...(video && { width: video.width, height: video.height }),
        },
        ...(video && {
          videoDurationSeconds: video.duration,
          videoWidth: video.width,
          videoHeight: video.height,
        }),
      }),
      ...(account.platform === 'THREADS' && {
        threads: threads[account.id],
        ...(videoMeta[mediaUrls[0]] && {
          videoDurationSeconds: videoMeta[mediaUrls[0]].duration,
          videoWidth: videoMeta[mediaUrls[0]].width,
          videoHeight: videoMeta[mediaUrls[0]].height,
        }),
      }),
      ...(account.platform === 'LINKEDIN' && {
        linkedin: linkedin[account.id],
        ...(videoMeta[mediaUrls[0]] && {
          videoDurationSeconds: videoMeta[mediaUrls[0]].duration,
          videoWidth: videoMeta[mediaUrls[0]].width,
          videoHeight: videoMeta[mediaUrls[0]].height,
        }),
      }),
      ...(account.platform === 'TIKTOK' && {
        tiktok: {
          delivery: tiktok[account.id]?.delivery,
          privacy: tiktok[account.id]?.privacy,
          disableComment: tiktok[account.id]?.disableComment,
          disableDuet: tiktok[account.id]?.disableDuet,
          disableStitch: tiktok[account.id]?.disableStitch,
          coverTimestampMs: tiktok[account.id]?.coverSeconds
            ? Math.round(Number(tiktok[account.id].coverSeconds) * 1000)
            : undefined,
          brandContent: tiktok[account.id]?.brandContent,
          brandOrganic: tiktok[account.id]?.brandOrganic,
          aigc: tiktok[account.id]?.aigc,
          consent: tiktok[account.id]?.consent,
          creatorMaxDurationSeconds: tiktokCreators[account.id]?.maxVideoPostDurationSeconds,
        },
        ...(videoMeta[mediaUrls[0]] && {
          videoDurationSeconds: videoMeta[mediaUrls[0]].duration,
          videoWidth: videoMeta[mediaUrls[0]].width,
          videoHeight: videoMeta[mediaUrls[0]].height,
        }),
      }),
      ...(account.platform === 'FACEBOOK' && {
        facebook: facebook[account.id],
        ...(videoMeta[mediaUrls[0]] && {
          videoDurationSeconds: videoMeta[mediaUrls[0]].duration,
          videoWidth: videoMeta[mediaUrls[0]].width,
          videoHeight: videoMeta[mediaUrls[0]].height,
        }),
      }),
    }, parseXText)
    if (error) issues.push(`${account.name}: ${error}`)
  }
  return issues
}

export default function ComposePage() {
  const { data: session, status } = useSession()
  const router = useRouter()
  const { selectedBrandKey, selectedBrand, isAllBrands, loaded: brandsLoaded } = useBrand()

  const [text, setText] = useState('')
  const [mediaUrls, setMediaUrls] = useState<string[]>([])
  const [accounts, setAccounts] = useState<GroupedAccounts>({})
  const [mediaConfigured, setMediaConfigured] = useState<boolean | null>(null)
  const [selectedAccountIds, setSelectedAccountIds] = useState<Set<string>>(new Set())
  const [expandedPlatforms, setExpandedPlatforms] = useState<Set<string>>(new Set())
  const [scheduledAt, setScheduledAt] = useState('')
  const [scheduledTime, setScheduledTime] = useState('')
  const [publishing, setPublishing] = useState(false)
  const [result, setResult] = useState<{ type: 'success' | 'error' | 'partial'; msg: string } | null>(null)
  const [previewAccountId, setPreviewAccountId] = useState<string | null>(null)
  const uploadPending = useRef(false)
  const [uploadProgress, setUploadProgress] = useState<number | null>(null)
  const uploading = uploadProgress !== null
  const [overrides, setOverrides] = useState<Record<string, string>>({})
  const [articles, setArticles] = useState<Record<string, WordPressArticleState>>({})
  const [featuredUploads, setFeaturedUploads] = useState<Record<string, number | null>>({})
  const [youtube, setYouTube] = useState<Record<string, YouTubeState>>({})
  const [youtubeThumbUploads, setYoutubeThumbUploads] = useState<Record<string, number | null>>({})
  const [instagram, setInstagram] = useState<Record<string, InstagramState>>({})
  const [facebook, setFacebook] = useState<Record<string, FacebookState>>({})
  const [tiktok, setTikTok] = useState<Record<string, TikTokState>>({})
  const [linkedin, setLinkedIn] = useState<Record<string, LinkedInState>>({})
  const [threads, setThreads] = useState<Record<string, ThreadsState>>({})
  const [bluesky, setBluesky] = useState<Record<string, BlueskyState>>({})
  const [tiktokCreators, setTikTokCreators] = useState<Record<string, TikTokCreator | null>>({})
  const [tiktokCreatorErrors, setTikTokCreatorErrors] = useState<Record<string, string>>({})
  const tiktokRequested = useRef<Set<string>>(new Set())
  const [instagramCovers, setInstagramCovers] = useState<Record<string, number | null>>({})
  const [videoMeta, setVideoMeta] = useState<Record<string, VideoMetadata>>({})
  const [draftId, setDraftId] = useState<string | null>(null)
  const [accountsBrandKey, setAccountsBrandKey] = useState<string | null>(null)
  const [draftUpdatedAt, setDraftUpdatedAt] = useState<string | null>(null)
  const [autosave, setAutosave] = useState<'idle' | 'saving' | 'saved'>('idle')
  const [restorable, setRestorable] = useState<{ text: string; mediaUrls: string[]; overrides: Record<string, string>; articles?: Record<string, WordPressArticleState>; youtube?: Record<string, YouTubeState>; instagram?: Record<string, InstagramState>; facebook?: Record<string, FacebookState>; tiktok?: Record<string, TikTokState>; linkedin?: Record<string, LinkedInState>; threads?: Record<string, ThreadsState>; bluesky?: Record<string, BlueskyState>; targetAccountIds: string[] } | null>(null)
  const [draftBusy, setDraftBusy] = useState(false)
  // One stable key per submit intent: repeat clicks cannot create duplicates.
  const [submissionKey, setSubmissionKey] = useState(() => (globalThis.crypto?.randomUUID?.() ?? String(Date.now())))

  const [parseXText, setParseXText] = useState<XTextParser>()
  const [xValidationFailed, setXValidationFailed] = useState(false)
  const xSelected = accounts.TWITTER?.some(account => selectedAccountIds.has(account.id)) ?? false
  useEffect(() => {
    if (!xSelected || parseXText) return
    let cancelled = false
    void import('twitter-text/dist/parseTweet').then(
      module => { if (!cancelled) setParseXText(() => module.default) },
      () => { if (!cancelled) setXValidationFailed(true) },
    )
    return () => { cancelled = true }
  }, [xSelected, parseXText])

  const readinessIssues = getReadinessIssues({
    accounts, selectedAccountIds, mediaUrls, text, overrides, articles, youtube, instagram, facebook, tiktok, tiktokCreators, linkedin, threads, bluesky, videoMeta,
    parseXText, xValidationFailed: !parseXText && xValidationFailed,
  })
  const publishBlocked = readinessIssues.length > 0

  // Redirect if not logged in
  useEffect(() => {
    if (status === 'unauthenticated') router.push('/login')
  }, [status, router])

  // Load a draft (?draft=) or duplicate an existing post (?duplicate=)
  useEffect(() => {
    if (status !== 'authenticated') return
    const params = new URLSearchParams(window.location.search)
    const sourceId = params.get('draft') || params.get('duplicate')
    const isDuplicate = !params.get('draft') && !!params.get('duplicate')
    if (sourceId) {
      const scopeParam = selectedBrandKey && selectedBrandKey !== 'all' ? `?brand=${encodeURIComponent(selectedBrandKey)}` : ''
      fetch(`/api/posts/${sourceId}${scopeParam}`)
        .then(r => (r.ok ? r.json() : null))
        .then(data => {
          const post = data?.post
          if (!post) return
          setText(post.text || '')
          setMediaUrls(post.mediaUrls || [])
          setSelectedAccountIds(new Set(post.targets.map((t: any) => t.socialAccountId ?? t.socialAccount?.id)))
          const ov: Record<string, string> = {}
          const arts: Record<string, WordPressArticleState> = {}
          const vids: Record<string, YouTubeState> = {}
          const igs: Record<string, InstagramState> = {}
          const fbs: Record<string, FacebookState> = {}
          const tks: Record<string, TikTokState> = {}
          const lis: Record<string, LinkedInState> = {}
          const ths: Record<string, ThreadsState> = {}
          const bls: Record<string, BlueskyState> = {}
          for (const t of post.targets) {
            const id = t.socialAccountId ?? t.socialAccount?.id
            if (!id) continue
            if (t.socialAccount?.platform === 'WORDPRESS') {
              arts[id] = {
                title: t.articleTitle ?? '',
                content: t.content ?? '',
                excerpt: t.articleExcerpt ?? '',
                slug: t.articleSlug ?? '',
                categories: t.articleCategories ?? [],
                tags: t.articleTags ?? [],
                featuredImageUrl: t.featuredImageUrl ?? '',
                status: t.articleStatus === 'draft' ? 'draft' : 'publish',
              }
            } else if (t.socialAccount?.platform === 'YOUTUBE') {
              vids[id] = {
                title: t.youtubeTitle ?? '',
                description: t.youtubeDescription ?? '',
                tags: (t.youtubeTags ?? []).join(', '),
                categoryId: t.youtubeCategoryId ?? '',
                privacy: t.youtubePrivacy === 'public' || t.youtubePrivacy === 'unlisted' ? t.youtubePrivacy : 'private',
                madeForKids: Boolean(t.youtubeMadeForKids),
                syntheticMedia: Boolean(t.youtubeSynthetic),
                thumbnailUrl: t.youtubeThumbnailUrl ?? '',
                playlistId: t.youtubePlaylistId ?? '',
              }
            } else if (t.socialAccount?.platform === 'FACEBOOK') {
              fbs[id] = { format: t.facebookFormat === 'reel' ? 'reel' : 'video' }
              if (t.content) ov[id] = t.content
            } else if (t.socialAccount?.platform === 'LINKEDIN' && t.linkedinVideoTitle) {
              lis[id] = { videoTitle: t.linkedinVideoTitle }
              if (t.content) ov[id] = t.content
            } else if (t.socialAccount?.platform === 'THREADS') {
              ths[id] = {
                replyControl: t.threadsReplyControl || 'everyone',
                topicTag: t.threadsTopicTag ?? '',
              }
              if (t.content) ov[id] = t.content
            } else if (t.socialAccount?.platform === 'BLUESKY') {
              bls[id] = {
                videoAlt: t.blueskyVideoAlt ?? '',
                width: t.blueskyVideoWidth ?? undefined,
                height: t.blueskyVideoHeight ?? undefined,
              }
              if (t.content) ov[id] = t.content
            } else if (t.socialAccount?.platform === 'TIKTOK') {
              tks[id] = {
                delivery: t.tiktokDelivery === 'direct' ? 'direct' : 'inbox',
                privacy: t.tiktokPrivacy ?? '',
                disableComment: Boolean(t.tiktokCommentDisabled),
                disableDuet: Boolean(t.tiktokDuetDisabled),
                disableStitch: Boolean(t.tiktokStitchDisabled),
                coverSeconds: t.tiktokCoverTimestampMs ? String(t.tiktokCoverTimestampMs / 1000) : '',
                brandContent: Boolean(t.tiktokBrandContent),
                brandOrganic: Boolean(t.tiktokBrandOrganic),
                aigc: Boolean(t.tiktokAigc),
                consent: Boolean(t.tiktokConsent),
              }
              if (t.content) ov[id] = t.content
            } else if (t.socialAccount?.platform === 'INSTAGRAM') {
              igs[id] = {
                shareToFeed: t.instagramShareToFeed !== false,
                coverUrl: t.instagramCoverUrl ?? '',
              }
              if (t.content) ov[id] = t.content
            } else if (t.content) {
              ov[id] = t.content
            }
          }
          setOverrides(ov)
          setArticles(arts)
          setYouTube(vids)
          setInstagram(igs)
          setFacebook(fbs)
          setTikTok(tks)
          setLinkedIn(lis)
          setThreads(ths)
          setBluesky(bls)
          if (!isDuplicate) { setDraftId(post.id); setDraftUpdatedAt(post.updatedAt) }
          if (post.scheduledAt) {
            setScheduledAt(dayKeyInZone(post.scheduledAt))
            setScheduledTime(new Intl.DateTimeFormat('en-GB', { timeZone: APP_TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(post.scheduledAt)))
          }
        })
        .catch(() => {})
      return
    }
    // Autosave restore prompt (only when not editing a specific draft)
    try {
      const autosaveKey = `postify:composer-autosave:${session?.user?.id ?? 'anon'}:${selectedBrandKey}`
      const raw = localStorage.getItem(autosaveKey)
      if (raw) {
        const saved = JSON.parse(raw)
        if (saved?.text?.trim()) {
          setRestorable({
            text: saved.text,
            mediaUrls: saved.mediaUrls || [],
            overrides: saved.overrides || {},
            articles: saved.articles || {},
            youtube: saved.youtube || {},
            instagram: saved.instagram || {},
            facebook: saved.facebook || {},
            tiktok: saved.tiktok || {},
            linkedin: saved.linkedin || {},
            threads: saved.threads || {},
            bluesky: saved.bluesky || {},
            targetAccountIds: saved.targetAccountIds || [],
          })
        }
      }
    } catch { /* ignore corrupt autosave */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- load draft/autosave when identity or brand scope becomes known
  }, [status, selectedBrandKey, session?.user?.id])

  // Autosave to localStorage (debounced); survives refresh/crash.
  useEffect(() => {
    if (!text.trim() || isAllBrands) return
    const timer = setTimeout(() => {
      try {
        setAutosave('saving')
        localStorage.setItem(`postify:composer-autosave:${session?.user?.id ?? 'anon'}:${selectedBrandKey}`, JSON.stringify({ text, mediaUrls, overrides, articles, youtube, instagram, facebook, tiktok, linkedin, threads, bluesky, targetAccountIds: [...selectedAccountIds], at: Date.now() }))
        setAutosave('saved')
      } catch { /* storage full/blocked */ }
    }, 700)
    return () => clearTimeout(timer)
  }, [text, mediaUrls, overrides, articles, youtube, instagram, facebook, tiktok, linkedin, threads, bluesky, selectedAccountIds, session?.user?.id, selectedBrandKey, isAllBrands])

  // Load connected accounts for the selected brand workspace only. All Brands
  // is view-only for publishing and never loads composer destinations.
  useEffect(() => {
    if (status !== 'authenticated') return
    if (isAllBrands) {
      setAccounts({})
      setExpandedPlatforms(new Set())
      setAccountsBrandKey(null)
      return
    }
    let cancelled = false
    fetch(`/api/accounts?brand=${encodeURIComponent(selectedBrandKey)}`, { cache: 'no-store' })
      .then(r => r.json())
      .then(data => {
        if (cancelled) return
        // Only active destinations are selectable. Reconnect/expired accounts
        // remain visible in the Accounts module, never as composer targets.
        const grouped: GroupedAccounts = {}
        for (const [platform, list] of Object.entries(data.grouped || {})) {
          const active = (list as SocialAccount[]).filter(account => account.isActive !== false)
          if (active.length > 0) grouped[platform] = active
        }
        setAccounts(grouped)
        setAccountsBrandKey(selectedBrandKey)
        setMediaConfigured(typeof data.media?.cloudinaryConfigured === 'boolean' ? data.media.cloudinaryConfigured : null)
        // Every platform with a connected account starts expanded so all
        // destinations are immediately discoverable.
        setExpandedPlatforms(new Set(Object.keys(grouped).filter((k) => (grouped[k] || []).length > 0)))
      })
      .catch(console.error)
    return () => { cancelled = true }
  }, [status, isAllBrands, selectedBrandKey])

  // Drop any selected/restored/duplicated target that does not resolve to an
  // active destination of the currently loaded brand workspace.
  useEffect(() => {
    if (isAllBrands || accountsBrandKey !== selectedBrandKey) return
    const allowed = new Set(Object.values(accounts).flat().map(account => account.id))
    setSelectedAccountIds(prev => {
      const next = new Set([...prev].filter(id => allowed.has(id)))
      return next.size === prev.size ? prev : next
    })
  }, [accounts, accountsBrandKey, selectedBrandKey, isAllBrands])

  // Switching brand clears selected destinations so a draft can never carry
  // accounts from another brand silently.
  useEffect(() => {
    setSelectedAccountIds(new Set())
    setPreviewAccountId(null)
    setDraftId(null)
    setDraftUpdatedAt(null)
    // eslint-disable-next-line react-hooks/set-state-in-effect -- clear selection on brand context change
  }, [selectedBrandKey])

  // Default schedule: now + 1 hour in the workspace timezone (never UTC wall
  // time); a `?date=YYYY-MM-DD` from the calendar preselects that day.
  useEffect(() => {
    const requested = new URLSearchParams(window.location.search).get('date')
    const inOneHour = new Date(Date.now() + 3600000)
    const hhmm = new Intl.DateTimeFormat('en-GB', {
      timeZone: APP_TZ, hour: '2-digit', minute: '2-digit', hour12: false,
    }).format(inOneHour)
    setScheduledAt(requested && /^\d{4}-\d{2}-\d{2}$/.test(requested) ? requested : dayKeyInZone(inOneHour))
    setScheduledTime(hhmm)
  }, [])

  useEffect(() => {
    const wordpressSelected = Object.values(accounts).flat()
      .filter(account => selectedAccountIds.has(account.id) && account.platform === 'WORDPRESS')
    if (wordpressSelected.length) {
      setArticles(prev => {
        let changed = false
        const next = { ...prev }
        for (const account of wordpressSelected) {
          if (!next[account.id]) { next[account.id] = emptyArticle(); changed = true }
        }
        return changed ? next : prev
      })
    }
    const youtubeSelected = Object.values(accounts).flat()
      .filter(account => selectedAccountIds.has(account.id) && account.platform === 'YOUTUBE')
    if (youtubeSelected.length) {
      setYouTube(prev => {
        let changed = false
        const next = { ...prev }
        for (const account of youtubeSelected) {
          if (!next[account.id]) { next[account.id] = emptyYouTube(); changed = true }
        }
        return changed ? next : prev
      })
    }
    const instagramSelected = Object.values(accounts).flat()
      .filter(account => selectedAccountIds.has(account.id) && account.platform === 'INSTAGRAM')
    if (instagramSelected.length) {
      setInstagram(prev => {
        let changed = false
        const next = { ...prev }
        for (const account of instagramSelected) {
          if (!next[account.id]) { next[account.id] = emptyInstagram(); changed = true }
        }
        return changed ? next : prev
      })
    }
    const facebookSelected = Object.values(accounts).flat()
      .filter(account => selectedAccountIds.has(account.id) && account.platform === 'FACEBOOK')
    if (facebookSelected.length) {
      setFacebook(prev => {
        let changed = false
        const next = { ...prev }
        for (const account of facebookSelected) {
          if (!next[account.id]) { next[account.id] = emptyFacebook(); changed = true }
        }
        return changed ? next : prev
      })
    }
    const blueskySelected = Object.values(accounts).flat()
      .filter(account => selectedAccountIds.has(account.id) && account.platform === 'BLUESKY')
    if (blueskySelected.length) {
      setBluesky(prev => {
        let changed = false
        const next = { ...prev }
        for (const account of blueskySelected) {
          if (!next[account.id]) { next[account.id] = emptyBluesky(); changed = true }
        }
        return changed ? next : prev
      })
    }
    const threadsSelected = Object.values(accounts).flat()
      .filter(account => selectedAccountIds.has(account.id) && account.platform === 'THREADS')
    if (threadsSelected.length) {
      setThreads(prev => {
        let changed = false
        const next = { ...prev }
        for (const account of threadsSelected) {
          if (!next[account.id]) { next[account.id] = emptyThreads(); changed = true }
        }
        return changed ? next : prev
      })
    }
    const linkedinSelected = Object.values(accounts).flat()
      .filter(account => selectedAccountIds.has(account.id) && account.platform === 'LINKEDIN')
    if (linkedinSelected.length) {
      setLinkedIn(prev => {
        let changed = false
        const next = { ...prev }
        for (const account of linkedinSelected) {
          if (!next[account.id]) { next[account.id] = emptyLinkedIn(); changed = true }
        }
        return changed ? next : prev
      })
    }
    const tiktokSelected = Object.values(accounts).flat()
      .filter(account => selectedAccountIds.has(account.id) && account.platform === 'TIKTOK')
    if (tiktokSelected.length) {
      setTikTok(prev => {
        let changed = false
        const next = { ...prev }
        for (const account of tiktokSelected) {
          if (!next[account.id]) {
            const scopes = account.scopes ?? []
            const delivery = scopes.includes('video.publish') ? 'direct' : 'inbox'
            next[account.id] = emptyTikTok(delivery)
            changed = true
          }
        }
        return changed ? next : prev
      })
    }
  }, [selectedAccountIds, accounts])

  // Fetch TikTok creator info once per selected account (privacy options and
  // disabled interaction flags are creator-specific and must not be hardcoded).
  useEffect(() => {
    const selected = Object.values(accounts).flat()
      .filter(account => selectedAccountIds.has(account.id) && account.platform === 'TIKTOK')
    for (const account of selected) {
      if (tiktokRequested.current.has(account.id)) continue
      tiktokRequested.current.add(account.id)
      fetch(`/api/accounts/${account.id}/tiktok-creator`)
        .then(async response => {
          const data = await response.json().catch(() => ({}))
          if (!response.ok) throw new Error(data.error || 'Could not load TikTok creator information')
          const creator = data.creator as TikTokCreator
          setTikTokCreators(prev => ({ ...prev, [account.id]: creator }))
          setTikTokCreatorErrors(prev => ({ ...prev, [account.id]: '' }))
          setTikTok(prev => {
            const current = prev[account.id] ?? emptyTikTok()
            return {
              ...prev,
              [account.id]: {
                ...current,
                privacy: creator.privacyOptions.includes(current.privacy) ? current.privacy : creator.privacyOptions[0],
                disableComment: creator.commentDisabled ? true : current.disableComment,
                disableDuet: creator.duetDisabled ? true : current.disableDuet,
                disableStitch: creator.stitchDisabled ? true : current.disableStitch,
              },
            }
          })
        })
        .catch(error => {
          tiktokRequested.current.delete(account.id)
          setTikTokCreators(prev => ({ ...prev, [account.id]: null }))
          setTikTokCreatorErrors(prev => ({
            ...prev,
            [account.id]: error instanceof Error ? error.message : 'Could not load TikTok creator information',
          }))
        })
    }
  }, [selectedAccountIds, accounts])

  const toggleAccount = (id: string) => {
    setSelectedAccountIds(prev => {
      const next = new Set(prev)
      next.has(id) ? next.delete(id) : next.add(id)
      return next
    })
  }

  const togglePlatformAll = (platform: string) => {
    const platformAccounts = accounts[platform] || []
    const allSelected = platformAccounts.every(a => selectedAccountIds.has(a.id))
    setSelectedAccountIds(prev => {
      const next = new Set(prev)
      platformAccounts.forEach(a => allSelected ? next.delete(a.id) : next.add(a.id))
      return next
    })
  }

  const totalSelected = selectedAccountIds.size

  const handleSaveDraft = async () => {
    if (isAllBrands || !selectedBrand) { setResult({ type: 'error', msg: 'Select a brand workspace before saving a draft.' }); return }
    if (uploadPending.current || publishing || draftBusy) return
    const wordpressSelected = Object.values(accounts).flat()
      .filter(account => selectedAccountIds.has(account.id) && account.platform === 'WORDPRESS')
    const articlePayload: Record<string, WordPressArticleState> = {}
    for (const account of wordpressSelected) {
      const article = articles[account.id]
      if (article) articlePayload[account.id] = article
    }
    const youtubeSelected = Object.values(accounts).flat()
      .filter(account => selectedAccountIds.has(account.id) && account.platform === 'YOUTUBE')
    const youtubePayload: Record<string, YouTubeState> = {}
    for (const account of youtubeSelected) {
      const video = youtube[account.id]
      if (video) youtubePayload[account.id] = video
    }
    const instagramSelected = Object.values(accounts).flat()
      .filter(account => selectedAccountIds.has(account.id) && account.platform === 'INSTAGRAM')
    const instagramPayload: Record<string, InstagramState> = {}
    for (const account of instagramSelected) {
      const settings = instagram[account.id]
      if (settings) instagramPayload[account.id] = settings
    }
    const facebookSelected = Object.values(accounts).flat()
      .filter(account => selectedAccountIds.has(account.id) && account.platform === 'FACEBOOK')
    const facebookPayload: Record<string, FacebookState> = {}
    for (const account of facebookSelected) {
      const settings = facebook[account.id]
      if (settings) facebookPayload[account.id] = settings
    }
    const tiktokSelected = Object.values(accounts).flat()
      .filter(account => selectedAccountIds.has(account.id) && account.platform === 'TIKTOK')
    const tiktokPayload: Record<string, any> = {}
    for (const account of tiktokSelected) {
      const settings = tiktok[account.id]
      if (!settings) continue
      tiktokPayload[account.id] = {
        delivery: settings.delivery,
        ...(settings.delivery === 'direct' && {
          privacy: settings.privacy,
          disableComment: settings.disableComment,
          disableDuet: settings.disableDuet,
          disableStitch: settings.disableStitch,
          ...(settings.coverSeconds && { coverTimestampMs: Math.round(Number(settings.coverSeconds) * 1000) }),
        }),
        brandContent: settings.brandContent,
        brandOrganic: settings.brandOrganic,
        aigc: settings.aigc,
        consent: settings.consent,
        ...(tiktokCreators[account.id] && {
          creatorMaxDurationSeconds: tiktokCreators[account.id]?.maxVideoPostDurationSeconds,
        }),
      }
    }
    const blueskySelected = Object.values(accounts).flat()
      .filter(account => selectedAccountIds.has(account.id) && account.platform === 'BLUESKY')
    const blueskyPayload: Record<string, BlueskyState> = {}
    const firstVideoUrl = mediaUrls.find(url => detectMediaType(url) === 'video')
    const firstVideoMeta = firstVideoUrl ? videoMeta[firstVideoUrl] : undefined
    for (const account of blueskySelected) {
      const settings = bluesky[account.id] ?? emptyBluesky()
      blueskyPayload[account.id] = {
        videoAlt: settings.videoAlt,
        width: firstVideoMeta?.width ?? settings.width,
        height: firstVideoMeta?.height ?? settings.height,
      }
    }
    const linkedinSelected = Object.values(accounts).flat()
      .filter(account => selectedAccountIds.has(account.id) && account.platform === 'LINKEDIN')
    const linkedinPayload: Record<string, LinkedInState> = {}
    for (const account of linkedinSelected) {
      const settings = linkedin[account.id]
      if (settings) linkedinPayload[account.id] = settings
    }
    const threadsSelected = Object.values(accounts).flat()
      .filter(account => selectedAccountIds.has(account.id) && account.platform === 'THREADS')
    const threadsPayload: Record<string, ThreadsState> = {}
    for (const account of threadsSelected) {
      const settings = threads[account.id]
      if (settings) threadsPayload[account.id] = settings
    }
    if (!text.trim() && !mediaUrls.length && !Object.values(overrides).some(value => value.trim()) &&
        !Object.values(articlePayload).some(article => article.content.trim()) &&
        !Object.values(youtubePayload).some(video => video.title.trim())) {
      setResult({ type: 'error', msg: 'Add text, an image, a video or an article before saving a draft.' })
      return
    }
    setDraftBusy(true)
    try {
      const body = {
        text,
        mediaUrls,
        targetAccountIds: [...selectedAccountIds],
        overrides,
        ...(Object.keys(articlePayload).length > 0 && { articles: articlePayload }),
        ...(Object.keys(youtubePayload).length > 0 && { youtube: youtubePayload }),
        ...(Object.keys(instagramPayload).length > 0 && { instagram: instagramPayload }),
        ...(Object.keys(facebookPayload).length > 0 && { facebook: facebookPayload }),
        ...(Object.keys(tiktokPayload).length > 0 && { tiktok: tiktokPayload }),
        ...(Object.keys(linkedinPayload).length > 0 && { linkedin: linkedinPayload }),
        ...(Object.keys(threadsPayload).length > 0 && { threads: threadsPayload }),
        ...(Object.keys(blueskyPayload).length > 0 && { bluesky: blueskyPayload }),
        brand: selectedBrandKey,
        isDraft: true,
      }
      const res = draftId
        ? await fetch(`/api/posts/${draftId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, ...(draftUpdatedAt && { expectedUpdatedAt: draftUpdatedAt }) }) })
        : await fetch('/api/posts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        setResult({ type: 'error', msg: data.conflict ? 'This draft changed elsewhere — reload before saving.' : (data.error || 'Could not save the draft.') })
        return
      }
      if (data.post?.updatedAt || data.updatedAt) setDraftUpdatedAt(data.post?.updatedAt || data.updatedAt)
      if (!draftId && data.postId) setDraftId(data.postId)
      setResult({ type: 'success', msg: 'Draft saved. Find it in History → Drafts.' })
    } catch {
      setResult({ type: 'error', msg: 'Could not save the draft.' })
    } finally {
      setDraftBusy(false)
    }
  }

  const handlePublish = async (schedule = false) => {
    if (uploadPending.current || publishing || draftBusy) return
    if (isAllBrands || !selectedBrand) { setResult({ type: 'error', msg: 'Select a brand workspace before publishing.' }); return }
    const wordpressSelected = Object.values(accounts).flat()
      .filter(account => selectedAccountIds.has(account.id) && account.platform === 'WORDPRESS')
    const articlePayload: Record<string, WordPressArticleState> = {}
    for (const account of wordpressSelected) {
      const article = articles[account.id]
      if (article) articlePayload[account.id] = article
    }
    const youtubeSelected = Object.values(accounts).flat()
      .filter(account => selectedAccountIds.has(account.id) && account.platform === 'YOUTUBE')
    const youtubePayload: Record<string, YouTubeState> = {}
    for (const account of youtubeSelected) {
      const video = youtube[account.id]
      if (video) youtubePayload[account.id] = video
    }
    const instagramSelected = Object.values(accounts).flat()
      .filter(account => selectedAccountIds.has(account.id) && account.platform === 'INSTAGRAM')
    const instagramPayload: Record<string, InstagramState> = {}
    for (const account of instagramSelected) {
      const settings = instagram[account.id]
      if (settings) instagramPayload[account.id] = settings
    }
    const facebookSelected = Object.values(accounts).flat()
      .filter(account => selectedAccountIds.has(account.id) && account.platform === 'FACEBOOK')
    const facebookPayload: Record<string, FacebookState> = {}
    for (const account of facebookSelected) {
      const settings = facebook[account.id]
      if (settings) facebookPayload[account.id] = settings
    }
    const tiktokSelected = Object.values(accounts).flat()
      .filter(account => selectedAccountIds.has(account.id) && account.platform === 'TIKTOK')
    const tiktokPayload: Record<string, any> = {}
    for (const account of tiktokSelected) {
      const settings = tiktok[account.id]
      if (!settings) continue
      tiktokPayload[account.id] = {
        delivery: settings.delivery,
        ...(settings.delivery === 'direct' && {
          privacy: settings.privacy,
          disableComment: settings.disableComment,
          disableDuet: settings.disableDuet,
          disableStitch: settings.disableStitch,
          ...(settings.coverSeconds && { coverTimestampMs: Math.round(Number(settings.coverSeconds) * 1000) }),
        }),
        brandContent: settings.brandContent,
        brandOrganic: settings.brandOrganic,
        aigc: settings.aigc,
        consent: settings.consent,
        ...(tiktokCreators[account.id] && {
          creatorMaxDurationSeconds: tiktokCreators[account.id]?.maxVideoPostDurationSeconds,
        }),
      }
    }
    const blueskySelected = Object.values(accounts).flat()
      .filter(account => selectedAccountIds.has(account.id) && account.platform === 'BLUESKY')
    const blueskyPayload: Record<string, BlueskyState> = {}
    const firstVideoUrl = mediaUrls.find(url => detectMediaType(url) === 'video')
    const firstVideoMeta = firstVideoUrl ? videoMeta[firstVideoUrl] : undefined
    for (const account of blueskySelected) {
      const settings = bluesky[account.id] ?? emptyBluesky()
      blueskyPayload[account.id] = {
        videoAlt: settings.videoAlt,
        width: firstVideoMeta?.width ?? settings.width,
        height: firstVideoMeta?.height ?? settings.height,
      }
    }
    const linkedinSelected = Object.values(accounts).flat()
      .filter(account => selectedAccountIds.has(account.id) && account.platform === 'LINKEDIN')
    const linkedinPayload: Record<string, LinkedInState> = {}
    for (const account of linkedinSelected) {
      const settings = linkedin[account.id]
      if (settings) linkedinPayload[account.id] = settings
    }
    const threadsSelected = Object.values(accounts).flat()
      .filter(account => selectedAccountIds.has(account.id) && account.platform === 'THREADS')
    const threadsPayload: Record<string, ThreadsState> = {}
    for (const account of threadsSelected) {
      const settings = threads[account.id]
      if (settings) threadsPayload[account.id] = settings
    }
    if (!text.trim() && !Object.values(articlePayload).some(article => article.content.trim()) &&
        !Object.values(youtubePayload).some(video => video.title.trim())) {
      setResult({ type: 'error', msg: 'Write a caption or add article content first.' })
      return
    }
    if (totalSelected === 0) { setResult({ type: 'error', msg: 'Select at least one account.' }); return }

    if (publishBlocked) {
      setResult({ type: 'error', msg: readinessIssues[0] })
      return
    }

    setPublishing(true)
    setResult(null)

    const cleanedOverrides: Record<string, string> = {}
    for (const id of selectedAccountIds) {
      const value = overrides[id]
      if (value && value.trim()) cleanedOverrides[id] = value.trim()
    }
    const body: any = {
      text,
      mediaUrls,
      targetAccountIds: [...selectedAccountIds],
      submissionKey,
      brand: selectedBrandKey,
      ...(Object.keys(cleanedOverrides).length > 0 && { overrides: cleanedOverrides }),
      ...(Object.keys(articlePayload).length > 0 && { articles: articlePayload }),
      ...(Object.keys(youtubePayload).length > 0 && { youtube: youtubePayload }),
      ...(Object.keys(instagramPayload).length > 0 && { instagram: instagramPayload }),
      ...(Object.keys(facebookPayload).length > 0 && { facebook: facebookPayload }),
      ...(Object.keys(tiktokPayload).length > 0 && { tiktok: tiktokPayload }),
      ...(Object.keys(linkedinPayload).length > 0 && { linkedin: linkedinPayload }),
      ...(Object.keys(threadsPayload).length > 0 && { threads: threadsPayload }),
      ...(Object.keys(blueskyPayload).length > 0 && { bluesky: blueskyPayload }),
    }

    if (schedule) {
      const check = validateSchedule(scheduledAt, scheduledTime)
      if (!check.ok || !check.instant) {
        setResult({ type: 'error', msg: check.error || 'Invalid schedule date/time.' })
        setPublishing(false)
        return
      }
      body.scheduledAt = check.instant.toISOString()
    }

    try {
      const res = await fetch('/api/posts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await res.json()

      if (!res.ok) {
        setResult({ type: 'error', msg: data.error || 'Something went wrong.' })
      } else if (schedule) {
        setResult({ type: 'success', msg: `Scheduled for ${formatInZone(zonedTimeToUtc(scheduledAt, scheduledTime))} (${APP_TZ_LABEL})` })
        setText('')
        setSubmissionKey(globalThis.crypto?.randomUUID?.() ?? String(Date.now()))
      } else if (data.status === 'published') {
        setResult({ type: 'success', msg: `Published to all ${data.successCount} destination${data.successCount !== 1 ? 's' : ''} successfully.` })
        setText('')
        setMediaUrls([])
        setSubmissionKey(globalThis.crypto?.randomUUID?.() ?? String(Date.now()))
      } else if (data.status === 'partial') {
        setResult({ type: 'partial', msg: `Published to ${data.successCount} of ${data.totalTargets} destinations. ${data.failCount} failed.` })
      } else {
        setResult({ type: 'error', msg: `Failed to publish. Please check your connected accounts.` })
      }
    } catch (err) {
      setResult({ type: 'error', msg: 'Network error. Please try again.' })
    } finally {
      setPublishing(false)
    }
  }

  const handleMediaUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file || uploadPending.current || publishing || draftBusy) return
    e.target.value = ''

    const kind: MediaKind = file.type.startsWith('video/') ? 'video' : 'image'
    const hasVideo = mediaUrls.some(url => mediaKindOf(url) === 'video')
    if (kind === 'video') {
      if (hasVideo) { setResult({ type: 'error', msg: 'Remove the current video before adding another.' }); return }
      if (mediaUrls.length > 0) { setResult({ type: 'error', msg: 'A video is posted on its own. Remove the images first.' }); return }
      if (file.size > MAX_VIDEO_UPLOAD_BYTES) {
        setResult({ type: 'error', msg: `That video is ${formatMiB(file.size)}. Videos are limited to ${formatMiB(MAX_VIDEO_UPLOAD_BYTES)}.` })
        return
      }
    } else {
      if (hasVideo) { setResult({ type: 'error', msg: 'A video is posted on its own. Remove the video first.' }); return }
      if (mediaUrls.length >= MAX_MEDIA_ATTACHMENTS) return
      if (file.size > MAX_IMAGE_UPLOAD_BYTES) {
        setResult({ type: 'error', msg: `That image is ${formatMiB(file.size)}. Images are limited to ${formatMiB(MAX_IMAGE_UPLOAD_BYTES)}.` })
        return
      }
    }

    uploadPending.current = true
    setUploadProgress(0)
    setResult(null)
    const formData = new FormData()
    formData.append('file', file)
    try {
      const url = await new Promise<string>((resolve, reject) => {
        const request = new XMLHttpRequest()
        request.open('POST', '/api/upload')
        request.timeout = kind === 'video' ? 600_000 : 60_000
        request.responseType = 'json'
        request.upload.onprogress = event => {
          if (event.lengthComputable) setUploadProgress(Math.round(event.loaded / event.total * 100))
        }
        request.onload = () => {
          if (request.status >= 200 && request.status < 300 && typeof request.response?.url === 'string') {
            resolve(request.response.url)
          } else {
            reject(new Error(request.response?.error || 'Upload failed'))
          }
        }
        request.onerror = () => reject(new Error('Network error during upload'))
        request.ontimeout = () => reject(new Error('Upload timed out'))
        request.send(formData)
      })
      setMediaUrls(prev => [...prev, url])
    } catch (error) {
      setResult({ type: 'error', msg: error instanceof Error ? error.message : 'Upload failed' })
    } finally {
      uploadPending.current = false
      setUploadProgress(null)
    }
  }

  const recordVideoMeta = (url: string, element: HTMLVideoElement) => {
    if (!element.videoWidth || !element.videoHeight) return
    const next = { duration: element.duration, width: element.videoWidth, height: element.videoHeight }
    setVideoMeta(prev => {
      const current = prev[url]
      if (current && current.duration === next.duration && current.width === next.width && current.height === next.height) return prev
      return { ...prev, [url]: next }
    })
  }

  const uploadInstagramCover = (accountId: string, file: File) => {
    if (file.type !== 'image/jpeg') {
      setResult({ type: 'error', msg: 'Instagram Reels cover images must be JPEG.' })
      return
    }
    if (file.size > MAX_IMAGE_UPLOAD_BYTES) {
      setResult({ type: 'error', msg: `That cover image is ${formatMiB(file.size)}. Images are limited to ${formatMiB(MAX_IMAGE_UPLOAD_BYTES)}.` })
      return
    }
    if (instagramCovers[accountId] !== undefined && instagramCovers[accountId] !== null) return
    setInstagramCovers(prev => ({ ...prev, [accountId]: 0 }))
    const formData = new FormData()
    formData.append('file', file)
    const request = new XMLHttpRequest()
    request.open('POST', '/api/upload')
    request.timeout = 60_000
    request.responseType = 'json'
    request.upload.onprogress = event => {
      if (event.lengthComputable) setInstagramCovers(prev => ({ ...prev, [accountId]: Math.round(event.loaded / event.total * 100) }))
    }
    const finish = () => setInstagramCovers(prev => ({ ...prev, [accountId]: null }))
    request.onload = () => {
      if (request.status >= 200 && request.status < 300 && typeof request.response?.url === 'string') {
        const url = request.response.url as string
        setInstagram(prev => ({ ...prev, [accountId]: { ...(prev[accountId] ?? emptyInstagram()), coverUrl: url } }))
      } else {
        setResult({ type: 'error', msg: request.response?.error || 'Cover upload failed' })
      }
      finish()
    }
    request.onerror = () => { setResult({ type: 'error', msg: 'Network error while uploading the cover' }); finish() }
    request.ontimeout = () => { setResult({ type: 'error', msg: 'Cover upload timed out' }); finish() }
    request.send(formData)
  }

  const removeInstagramCover = (accountId: string) => {
    setInstagram(prev => ({ ...prev, [accountId]: { ...(prev[accountId] ?? emptyInstagram()), coverUrl: '' } }))
  }

  const uploadFeaturedImage = (accountId: string, file: File) => {
    if (!file.type.startsWith('image/')) {
      setResult({ type: 'error', msg: 'Choose a JPG, PNG, GIF or WebP image for the featured image.' })
      return
    }
    if (file.size > MAX_IMAGE_UPLOAD_BYTES) {
      setResult({ type: 'error', msg: `That featured image is ${formatMiB(file.size)}. Images are limited to ${formatMiB(MAX_IMAGE_UPLOAD_BYTES)}.` })
      return
    }
    if (featuredUploads[accountId] !== undefined && featuredUploads[accountId] !== null) return
    setFeaturedUploads(prev => ({ ...prev, [accountId]: 0 }))
    const formData = new FormData()
    formData.append('file', file)
    const request = new XMLHttpRequest()
    request.open('POST', '/api/upload')
    request.timeout = 60_000
    request.responseType = 'json'
    request.upload.onprogress = event => {
      if (event.lengthComputable) setFeaturedUploads(prev => ({ ...prev, [accountId]: Math.round(event.loaded / event.total * 100) }))
    }
    const finish = () => setFeaturedUploads(prev => ({ ...prev, [accountId]: null }))
    request.onload = () => {
      if (request.status >= 200 && request.status < 300 && typeof request.response?.url === 'string') {
        const url = request.response.url as string
        setArticles(prev => ({
          ...prev,
          [accountId]: { ...(prev[accountId] ?? emptyArticle()), featuredImageUrl: url },
        }))
      } else {
        setResult({ type: 'error', msg: request.response?.error || 'Featured image upload failed' })
      }
      finish()
    }
    request.onerror = () => { setResult({ type: 'error', msg: 'Network error while uploading the featured image' }); finish() }
    request.ontimeout = () => { setResult({ type: 'error', msg: 'Featured image upload timed out' }); finish() }
    request.send(formData)
  }

  const uploadYouTubeThumbnail = (accountId: string, file: File) => {
    if (!['image/jpeg', 'image/png'].includes(file.type)) {
      setResult({ type: 'error', msg: 'YouTube thumbnails must be JPEG or PNG.' })
      return
    }
    if (file.size > 2 * 1024 * 1024) {
      setResult({ type: 'error', msg: 'YouTube thumbnails are limited to 2 MiB.' })
      return
    }
    if (youtubeThumbUploads[accountId] !== undefined && youtubeThumbUploads[accountId] !== null) return
    setYoutubeThumbUploads(prev => ({ ...prev, [accountId]: 0 }))
    const formData = new FormData()
    formData.append('file', file)
    const request = new XMLHttpRequest()
    request.open('POST', '/api/upload')
    request.timeout = 60_000
    request.responseType = 'json'
    request.upload.onprogress = event => {
      if (event.lengthComputable) setYoutubeThumbUploads(prev => ({ ...prev, [accountId]: Math.round(event.loaded / event.total * 100) }))
    }
    const finish = () => setYoutubeThumbUploads(prev => ({ ...prev, [accountId]: null }))
    request.onload = () => {
      if (request.status >= 200 && request.status < 300 && typeof request.response?.url === 'string') {
        const url = request.response.url as string
        setYouTube(prev => ({ ...prev, [accountId]: { ...(prev[accountId] ?? emptyYouTube()), thumbnailUrl: url } }))
      } else {
        setResult({ type: 'error', msg: request.response?.error || 'Thumbnail upload failed' })
      }
      finish()
    }
    request.onerror = () => { setResult({ type: 'error', msg: 'Network error while uploading the thumbnail' }); finish() }
    request.ontimeout = () => { setResult({ type: 'error', msg: 'Thumbnail upload timed out' }); finish() }
    request.send(formData)
  }

  const removeYouTubeThumbnail = (accountId: string) => {
    setYouTube(prev => ({ ...prev, [accountId]: { ...(prev[accountId] ?? emptyYouTube()), thumbnailUrl: '' } }))
  }

  const removeFeaturedImage = (accountId: string) => {
    setArticles(prev => ({ ...prev, [accountId]: { ...(prev[accountId] ?? emptyArticle()), featuredImageUrl: '' } }))
  }

  const platformList = Object.keys(PLATFORMS)
  const selectedAccounts = Object.values(accounts).flat().filter(account => selectedAccountIds.has(account.id))
  const activePlatforms = new Set(selectedAccounts.map(account => account.platform))
  const previewAccount = selectedAccounts.find(account => account.id === previewAccountId) ?? selectedAccounts[0]
  const previewText = effectiveDestinationText(text, previewAccount && overrides[previewAccount.id])
  const previewArticle = previewAccount?.platform === 'WORDPRESS'
    ? (articles[previewAccount.id] ?? emptyArticle())
    : null
  const previewYouTube = previewAccount?.platform === 'YOUTUBE'
    ? (youtube[previewAccount.id] ?? emptyYouTube())
    : null

  if (status === 'loading') return <div style={s.loading}>Loading...</div>

  if (isAllBrands) {
    return (
      <div className={styles.columns}>
        <div className={styles.column}>
          <div style={s.card}>
            <div style={s.cardLabel}>Brand required</div>
            <p style={{ margin: '4px 0 12px', fontSize: 13, color: '#555570', lineHeight: 1.55 }}>
              {brandsLoaded ? 'Select a brand workspace from the brand switcher before composing. All Brands is for portfolio monitoring and administration only; publishing requires an explicitly selected brand.' : 'Loading brands…'}
            </p>
            <a href="/brands" style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 12px', borderRadius: 8, background: '#7c6eff', color: '#fff', fontSize: 12, fontWeight: 600, textDecoration: 'none' }}>Open Brands</a>
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className={styles.columns}>

      {/* Left: Composer */}
      <div className={styles.column}>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap', marginBottom: 12, padding: '9px 12px', background: '#fff', border: '1px solid rgba(20,20,40,0.09)', borderLeft: `3px solid ${selectedBrand?.primaryColor ?? '#7c6eff'}`, borderRadius: 10 }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ fontSize: 10, fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.06em', color: '#6f6f86' }}>Publishing as</div>
            <div style={{ fontSize: 13, fontWeight: 700, color: '#18182c' }}>{selectedBrand?.name ?? selectedBrandKey}</div>
          </div>
          <div style={{ textAlign: 'right', fontSize: 11, color: '#55556c', lineHeight: 1.45 }}>
            <strong style={{ color: '#18182c' }}>{totalSelected} of {Object.values(accounts).flat().length} destinations selected</strong>
            <div>Only verified {selectedBrand?.name} accounts are available · owner approval still required</div>
          </div>
        </div>

        {mediaConfigured === false && (
          <div style={{ marginBottom: 12, padding: '10px 14px', background: 'rgba(196,125,0,0.08)', border: '1px solid rgba(196,125,0,0.22)', borderRadius: 8, fontSize: 12, color: '#7a5200' }}>
            <strong>Media uploads are unavailable.</strong> Cloudinary is not configured on this server. Text-only publishing still works.
          </div>
        )}

        {/* Text area */}
        <div style={s.card}>
          <div style={s.cardLabel}>Post Content</div>
          <textarea
            style={s.textarea}
            placeholder="What do you want to share?"
            value={text}
            onChange={e => setText(e.target.value)}
          />
          <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 8 }}>
            <span style={{ fontSize: 11, color: '#777790' }}>
              {activePlatforms.size > 0
                ? `Posting to ${totalSelected} account${totalSelected !== 1 ? 's' : ''} across ${activePlatforms.size} platform${activePlatforms.size !== 1 ? 's' : ''}`
                : 'No platforms selected'}
            </span>
            <span style={{ fontSize: 11, fontFamily: 'monospace', color: text.length > 280 ? '#c47d00' : '#777790' }}>
              {text.length} chars
            </span>
          </div>
        </div>

        {/* Media */}
        <div style={s.card}>
          <div style={s.cardLabel}>Media</div>
          <label style={s.mediaZone}>
            <input
              type="file"
              accept="image/jpeg,image/png,image/gif,image/webp,video/mp4,video/quicktime"
              style={{ display: 'none' }}
              onChange={handleMediaUpload}
              disabled={mediaConfigured === false || uploading || publishing || draftBusy || mediaUrls.length >= MAX_MEDIA_ATTACHMENTS}
            />
            {uploading
              ? <span role="status" aria-live="polite" style={{ color: '#7c6eff', fontSize: 13, width: '100%' }}>
                  {uploadProgress === 100 ? 'Processing upload…' : `Uploading… ${uploadProgress}%`}
                  <span style={{ display: 'block', height: 4, marginTop: 8, borderRadius: 2, background: 'rgba(124,110,255,0.18)', overflow: 'hidden' }}>
                    <span style={{ display: 'block', height: '100%', width: `${uploadProgress}%`, background: '#7c6eff', transition: 'width 120ms linear' }} />
                  </span>
                </span>
              : <span style={{ fontSize: 13, color: '#777790' }}>
                  {mediaUrls.length >= MAX_MEDIA_ATTACHMENTS
                    ? `Max ${MAX_MEDIA_ATTACHMENTS} files reached`
                    : mediaUrls.length > 0
                      ? 'Add another or replace'
                      : 'Choose an image or video'}
                  <div style={{ fontSize: 11, color: '#aaaabc', marginTop: 4 }}>
                    JPEG, PNG, GIF, WebP · max {formatMiB(MAX_IMAGE_UPLOAD_BYTES)} — MP4, MOV · max {formatMiB(MAX_VIDEO_UPLOAD_BYTES)}
                  </div>
                  <div style={{ fontSize: 11, color: '#aaaabc', marginTop: 2 }}>
                    A video is published on its own; images can be combined.
                  </div>
                </span>
            }
          </label>
          {mediaUrls.length > 0 && (
            <div style={s.mediaGrid}>
              {mediaUrls.map((url, i) => (
                <div key={url} style={s.mediaThumb}>
                  {mediaKindOf(url) === 'video'
                    ? <video src={url} controls muted playsInline preload="metadata" onLoadedMetadata={e => recordVideoMeta(url, e.currentTarget)} style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                    : <img src={url} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />}
                  <button
                    type="button"
                    aria-label={mediaKindOf(url) === 'video' ? 'Remove video' : 'Remove image'}
                    style={s.mediaRemove}
                    onClick={() => setMediaUrls(prev => prev.filter((_, j) => j !== i))}
                  ><Icon name="close" size={14} /></button>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* WordPress article fields — only when a WordPress site is selected */}
        {selectedAccounts.some(account => account.platform === 'WORDPRESS') && (
          <div style={s.card}>
            <div style={s.cardLabel}>WordPress articles</div>
            <div style={{ fontSize: 11, color: '#8888a0', marginBottom: 10 }}>
              Each site publishes its own article. “Post Content” above stays the social caption and is never sent to WordPress.
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {selectedAccounts.filter(account => account.platform === 'WORDPRESS').map(account => (
                <ArticleEditor
                  key={account.id}
                  account={account}
                  value={articles[account.id] ?? emptyArticle()}
                  onChange={patch => setArticles(prev => ({
                    ...prev,
                    [account.id]: { ...(prev[account.id] ?? emptyArticle()), ...patch },
                  }))}
                  uploadProgress={featuredUploads[account.id] ?? null}
                  onUploadFeatured={file => uploadFeaturedImage(account.id, file)}
                  onRemoveFeatured={() => removeFeaturedImage(account.id)}
                />
              ))}
            </div>
          </div>
        )}

        {/* YouTube video metadata — only when a YouTube channel is selected */}
        {selectedAccounts.some(account => account.platform === 'YOUTUBE') && (
          <div style={s.card}>
            <div style={s.cardLabel}>YouTube videos</div>
            <div style={{ fontSize: 11, color: '#8888a0', marginBottom: 10 }}>
              Attach one MP4/MOV video above. Each channel gets its own title and metadata; YouTube decides Shorts classification.
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {selectedAccounts.filter(account => account.platform === 'YOUTUBE').map(account => (
                <YouTubeEditor
                  key={account.id}
                  account={account}
                  value={youtube[account.id] ?? emptyYouTube()}
                  onChange={patch => setYouTube(prev => ({
                    ...prev,
                    [account.id]: { ...(prev[account.id] ?? emptyYouTube()), ...patch },
                  }))}
                  uploadProgress={youtubeThumbUploads[account.id] ?? null}
                  onUploadThumbnail={file => uploadYouTubeThumbnail(account.id, file)}
                  onRemoveThumbnail={() => removeYouTubeThumbnail(account.id)}
                />
              ))}
            </div>
          </div>
        )}

        {/* Facebook publication format — only for an attached video */}
        {selectedAccounts.some(account => account.platform === 'FACEBOOK') &&
         mediaUrls.some(url => mediaKindOf(url) === 'video') && (
          <div style={s.card}>
            <div style={s.cardLabel}>Facebook video format</div>
            <div style={{ fontSize: 11, color: '#8888a0', marginBottom: 10 }}>
              <strong>Facebook Video</strong> posts to the Page video feed. <strong>Facebook Reel</strong> uses the dedicated Reels API
              (9:16 MP4, 3–90 seconds, at least 540×960). Each Page can choose separately.
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {selectedAccounts.filter(account => account.platform === 'FACEBOOK').map(account => (
                <FacebookFormatPicker
                  key={account.id}
                  account={account}
                  value={facebook[account.id] ?? emptyFacebook()}
                  metadata={mediaUrls[0] ? videoMeta[mediaUrls[0]] : undefined}
                  onChange={format => setFacebook(prev => ({
                    ...prev,
                    [account.id]: { format },
                  }))}
                />
              ))}
            </div>
          </div>
        )}

        {/* Bluesky native video settings */}
        {mediaUrls.some(url => detectMediaType(url) === 'video') && selectedAccounts.some(account => account.platform === 'BLUESKY') && (
          <div style={s.card}>
            <div style={s.cardLabel}>Bluesky video</div>
            <div style={{ fontSize: 11, color: '#8888a0', marginBottom: 10 }}>
              Bluesky accepts one MP4 video (up to 10 minutes; Postify caps uploads at 90 MiB) and no images in the same post. The video is
              processed by Bluesky before publishing. Bluesky-hosted accounts need a verified email, and each account has daily upload limits.
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {selectedAccounts.filter(account => account.platform === 'BLUESKY').map(account => {
                const settings = bluesky[account.id] ?? emptyBluesky()
                return (
                  <div key={account.id} style={{ border: '1px solid rgba(0,0,0,0.09)', borderRadius: 10, padding: 12, background: '#fbfbfd' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                      <span style={{ width: 22, height: 22, borderRadius: 5, background: '#0085ff12', color: '#0085ff', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><PlatformIcon platform="THREADS" size={14} /></span>
                      <div style={{ fontSize: 13, fontWeight: 600, color: '#1a1a2e', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{account.name}</div>
                    </div>
                    <div style={s.inputLabel}>Video alt text (optional, up to 2,000 characters)</div>
                    <input
                      style={s.input}
                      type="text"
                      aria-label="Bluesky video alt text"
                      maxLength={2000}
                      value={settings.videoAlt}
                      onChange={e => setBluesky(prev => ({ ...prev, [account.id]: { ...(prev[account.id] ?? emptyBluesky()), videoAlt: e.target.value } }))}
                    />
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {/* Threads-specific settings */}
        {selectedAccounts.some(account => account.platform === 'THREADS') && (
          <div style={s.card}>
            <div style={s.cardLabel}>Threads</div>
            <div style={{ fontSize: 11, color: '#8888a0', marginBottom: 10 }}>
              Text (500 characters), links, 1–4 images, one video, or an image/video carousel. Threads fetches the media from the uploaded
              Cloudinary URL. Carousels support 2–20 items; this composer allows up to 4 attachments.
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {selectedAccounts.filter(account => account.platform === 'THREADS').map(account => {
                const settings = threads[account.id] ?? emptyThreads()
                return (
                  <div key={account.id} style={{ border: '1px solid rgba(0,0,0,0.09)', borderRadius: 10, padding: 12, background: '#fbfbfd' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                      <span style={{ width: 22, height: 22, borderRadius: 5, background: '#10101012', color: '#101010', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 12, fontWeight: 700 }}>@</span>
                      <div style={{ fontSize: 13, fontWeight: 600, color: '#1a1a2e', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{account.name}</div>
                    </div>
                    <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 8 }}>
                      <div>
                        <div style={s.inputLabel}>Who can reply</div>
                        <select
                          style={s.input}
                          aria-label="Threads reply control"
                          value={settings.replyControl}
                          onChange={e => setThreads(prev => ({ ...prev, [account.id]: { ...(prev[account.id] ?? emptyThreads()), replyControl: e.target.value } }))}
                        >
                          <option value="everyone">Everyone</option>
                          <option value="accounts_you_follow">Accounts you follow</option>
                          <option value="mentioned_only">Mentioned only</option>
                        </select>
                      </div>
                      <div>
                        <div style={s.inputLabel}>Topic tag (optional, 1–50)</div>
                        <input
                          style={s.input}
                          type="text"
                          aria-label="Threads topic tag"
                          maxLength={50}
                          value={settings.topicTag}
                          onChange={e => setThreads(prev => ({ ...prev, [account.id]: { ...(prev[account.id] ?? emptyThreads()), topicTag: e.target.value } }))}
                        />
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {/* LinkedIn native video settings — only for an attached video */}
        {selectedAccounts.some(account => account.platform === 'LINKEDIN') &&
         mediaUrls.some(url => mediaKindOf(url) === 'video') && (
          <div style={s.card}>
            <div style={s.cardLabel}>LinkedIn video</div>
            <div style={{ fontSize: 11, color: '#8888a0', marginBottom: 10 }}>
              Native LinkedIn video (MP4, 3 seconds–30 minutes) for personal profiles and Company Pages. The post commentary comes from “Post Content” or this destination’s override.
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
              {selectedAccounts.filter(account => account.platform === 'LINKEDIN').map(account => {
                const settings = linkedin[account.id] ?? emptyLinkedIn()
                const metadata = mediaUrls[0] ? videoMeta[mediaUrls[0]] : undefined
                const durationOk = !metadata || (metadata.duration >= 3 && metadata.duration <= 1800)
                return (
                  <div key={account.id} style={{ border: '1px solid rgba(0,0,0,0.09)', borderRadius: 10, padding: 12, background: '#fbfbfd' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
                      <span style={{ width: 22, height: 22, borderRadius: 5, background: '#0077b522', color: '#0077b5', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, fontWeight: 700 }}>in</span>
                      <div style={{ fontSize: 13, fontWeight: 600, color: '#1a1a2e', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{account.name}</div>
                    </div>
                    <div style={s.inputLabel}>Video title (optional, max 200)</div>
                    <input
                      style={s.input}
                      type="text"
                      aria-label="LinkedIn video title"
                      maxLength={200}
                      value={settings.videoTitle}
                      onChange={e => setLinkedIn(prev => ({ ...prev, [account.id]: { videoTitle: e.target.value } }))}
                    />
                    <div style={{ marginTop: 6, fontSize: 11, color: durationOk ? '#777790' : '#d94040' }}>
                      {metadata
                        ? `Detected ${metadata.width}×${metadata.height} · ${metadata.duration.toFixed(1)}s${!durationOk ? ' — LinkedIn allows 3s–30min' : ''}`
                        : 'Waiting for the video metadata…'}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {/* TikTok Content Posting settings — only for an attached video */}
        {selectedAccounts.some(account => account.platform === 'TIKTOK') &&
         mediaUrls.some(url => mediaKindOf(url) === 'video') && (
          <div style={s.card}>
            <div style={s.cardLabel}>TikTok</div>
            <div style={{ fontSize: 11, color: '#8888a0', marginBottom: 10 }}>
              TikTok has no native scheduled post: Postify publishes (or delivers to the inbox) at the scheduled time.
              Unaudited TikTok apps are restricted to private viewing; Direct Post requires TikTok approval for <code>video.publish</code>.
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {selectedAccounts.filter(account => account.platform === 'TIKTOK').map(account => (
                <TikTokEditor
                  key={account.id}
                  account={account}
                  value={tiktok[account.id] ?? emptyTikTok((account.scopes ?? []).includes('video.publish') ? 'direct' : 'inbox')}
                  creator={tiktokCreators[account.id] ?? null}
                  creatorError={tiktokCreatorErrors[account.id] ?? ''}
                  metadata={mediaUrls[0] ? videoMeta[mediaUrls[0]] : undefined}
                  onChange={patch => setTikTok(prev => ({
                    ...prev,
                    [account.id]: { ...(prev[account.id] ?? emptyTikTok()), ...patch },
                  }))}
                />
              ))}
            </div>
          </div>
        )}

        {/* Instagram Reels settings — only for a single attached video */}
        {selectedAccounts.some(account => account.platform === 'INSTAGRAM') &&
         mediaUrls.some(url => mediaKindOf(url) === 'video') && (
          <div style={s.card}>
            <div style={s.cardLabel}>Instagram Reels</div>
            <div style={{ fontSize: 11, color: '#8888a0', marginBottom: 10 }}>
              One vertical video (MP4/MOV, 3 seconds–15 minutes). The caption uses “Post Content” or this destination’s override.
              Instagram processes the video before publishing; containers are reused on retry.
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              {selectedAccounts.filter(account => account.platform === 'INSTAGRAM').map(account => (
                <InstagramEditor
                  key={account.id}
                  account={account}
                  value={instagram[account.id] ?? emptyInstagram()}
                  metadata={mediaUrls[0] ? videoMeta[mediaUrls[0]] : undefined}
                  uploadProgress={instagramCovers[account.id] ?? null}
                  onChange={patch => setInstagram(prev => ({
                    ...prev,
                    [account.id]: { ...(prev[account.id] ?? emptyInstagram()), ...patch },
                  }))}
                  onUploadCover={file => uploadInstagramCover(account.id, file)}
                  onRemoveCover={() => removeInstagramCover(account.id)}
                />
              ))}
            </div>
          </div>
        )}

        {/* Per-destination overrides */}
        {selectedAccounts.some(account => account.platform !== 'WORDPRESS' && account.platform !== 'YOUTUBE') && (
          <div style={s.card}>
            <div style={s.cardLabel}>Per-destination customization (optional)</div>
            <div style={{ fontSize: 11, color: '#8888a0', marginBottom: 8 }}>
              Shared text is used unless you write something here for a specific account.
            </div>
            {[...selectedAccountIds].filter(accountId => {
              const account = Object.values(accounts).flat().find(candidate => candidate.id === accountId)
              return account?.platform !== 'WORDPRESS' && account?.platform !== 'YOUTUBE'
            }).map(accountId => {
              const platform = Object.keys(accounts).find(p => (accounts[p] || []).some((a: any) => a.id === accountId))
              const account = platform ? (accounts[platform] || []).find((a: any) => a.id === accountId) : null
              const limit = platform ? destinationLimit(platform, mediaUrls.length > 0) : undefined
              const value = overrides[accountId] || ''
              const length = countDestinationCharacters(platform ?? '', value, parseXText)
              const over = limit ? length > limit : false
              return (
                <details key={accountId} style={{ marginBottom: 6 }} open={Boolean(value)}>
                  <summary style={{ cursor: 'pointer', fontSize: 12, color: '#33334d', padding: '4px 0' }}>
                    <PlatformIcon platform={platform ?? ''} size={12} /> {account?.name || accountId}
                    {value ? ' · custom' : ''}
                  </summary>
                  <textarea
                    style={{ ...s.input, minHeight: 64, marginTop: 6, borderColor: over ? '#d94040' : undefined }}
                    placeholder="Leave empty to use the shared text"
                    value={value}
                    onChange={e => setOverrides(prev => ({ ...prev, [accountId]: e.target.value }))}
                    maxLength={platform === 'TWITTER' ? 63206 : limit ? limit + 500 : undefined}
                  />
                  {limit && (
                    <div style={{ fontSize: 11, color: over ? '#d94040' : '#8888a0' }}>
                      {platform === 'TWITTER' && !parseXText ? '…' : length}/{limit}
                    </div>
                  )}
                </details>
              )
            })}
          </div>
        )}

        {/* Schedule */}
        <div style={s.card}>
          <div style={s.cardLabel}>Schedule (optional)</div>
          <div className={styles.scheduleFields}>
            <div>
              <div style={s.inputLabel}>Date</div>
              <input type="date" style={s.input} value={scheduledAt} onChange={e => setScheduledAt(e.target.value)} />
            </div>
            <div>
              <div style={s.inputLabel}>Time ({APP_TZ_LABEL})</div>
              <input type="time" style={s.input} value={scheduledTime} onChange={e => setScheduledTime(e.target.value)} />
            </div>
          </div>
        </div>

        {/* Readiness warnings */}
        {publishBlocked && result?.type !== 'success' && (
          <div style={{
            padding: '10px 14px', borderRadius: 10, fontSize: 12,
            background: 'rgba(217,64,64,0.06)',
            border: '1px solid rgba(217,64,64,0.2)',
            color: '#c0392b',
          }}>
            <div style={{ fontWeight: 600, marginBottom: 4 }}>⚠ Fix before publishing</div>
            {readinessIssues.map((issue, i) => (
              <div key={i} style={{ paddingLeft: 8, marginTop: i === 0 ? 0 : 2 }}>• {issue}</div>
            ))}
          </div>
        )}

        {/* Autosave recovery */}
        {restorable && (
          <div style={{ padding: '10px 14px', borderRadius: 10, background: 'rgba(124,110,255,0.08)', border: '1px solid rgba(124,110,255,0.25)', fontSize: 12, color: '#4a3fbf', display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <span>Recovered an autosaved draft from your last session.</span>
            <button style={{ ...s.btn, padding: '4px 10px', fontSize: 12 }} onClick={() => {
              setText(restorable.text)
              setMediaUrls(restorable.mediaUrls)
              setSelectedAccountIds(new Set(restorable.targetAccountIds)) // pruned to this brand's active destinations by the scope effect
              setOverrides(restorable.overrides)
              setArticles(restorable.articles || {})
              setYouTube(restorable.youtube || {})
              setInstagram(restorable.instagram || {})
              setFacebook(restorable.facebook || {})
              setTikTok(restorable.tiktok || {})
              setLinkedIn(restorable.linkedin || {})
              setThreads(restorable.threads || {})
              setBluesky(restorable.bluesky || {})
              setRestorable(null)
            }}>Restore</button>
            <button style={{ ...s.btn, padding: '4px 10px', fontSize: 12 }} onClick={() => {
              localStorage.removeItem(`postify:composer-autosave:${session?.user?.id ?? 'anon'}:${selectedBrandKey}`)
              setRestorable(null)
            }}>Discard</button>
          </div>
        )}
        {autosave !== 'idle' && (
          <div style={{ fontSize: 11, color: '#8888a0' }}>
            {autosave === 'saving' ? 'Autosaving…' : 'Autosaved locally'}
          </div>
        )}

        {/* Result banner */}
        {result && (
          <div style={{
            padding: '12px 16px', borderRadius: 10, fontSize: 13,
            background: result.type === 'success' ? 'rgba(26,158,101,0.08)' : result.type === 'partial' ? 'rgba(196,125,0,0.08)' : 'rgba(217,64,64,0.08)',
            border: `1px solid ${result.type === 'success' ? 'rgba(26,158,101,0.25)' : result.type === 'partial' ? 'rgba(196,125,0,0.25)' : 'rgba(217,64,64,0.25)'}`,
            color: result.type === 'success' ? '#1a9e65' : result.type === 'partial' ? '#c47d00' : '#d94040',
          }}>
            {result.msg}
          </div>
        )}

        {/* Action buttons */}
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
          <button
            style={{ ...s.btn, flex: '0 0 130px', justifyContent: 'center' }}
            onClick={handleSaveDraft}
            disabled={draftBusy || publishing || uploading}
          >
            {draftBusy ? 'Saving…' : <><Icon name="save" size={14} /> Save draft</>}
          </button>
          <button
            style={{ ...s.btn, flex: 1, justifyContent: 'center', opacity: publishing || publishBlocked ? 0.5 : 1, cursor: publishBlocked ? 'not-allowed' : 'pointer' }}
            onClick={() => handlePublish(true)}
            disabled={publishing || publishBlocked || draftBusy || uploading}
          >
            {uploading ? 'Uploading media…' : publishing ? 'Scheduling…' : <><Icon name="calendar" size={14} /> Schedule</>}
          </button>
          <button
            style={{ ...s.btnPrimary, flex: 2, justifyContent: 'center', opacity: publishing || publishBlocked ? 0.5 : 1, cursor: publishBlocked ? 'not-allowed' : 'pointer' }}
            onClick={() => handlePublish(false)}
            disabled={publishing || publishBlocked || draftBusy || uploading}
          >
            {uploading
              ? 'Uploading media…'
              : publishing
                ? 'Publishing...'
                : publishBlocked
                  ? 'Fix issues above first'
                  : `Publish Now → ${totalSelected} account${totalSelected !== 1 ? 's' : ''}`}
          </button>
        </div>

      </div>

      {/* Right: Platform selector + preview */}
      <div className={styles.column}>

        {/* Platform + account selector */}
        <div style={s.card}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
            <div style={s.cardLabel}>Platforms</div>
            {Object.keys(accounts).length === 0 && (
              <button style={s.btnLink} onClick={() => router.push('/accounts')}>
                Connect accounts →
              </button>
            )}
          </div>

          {Object.keys(accounts).length === 0 ? (
            <div style={s.emptyAccounts}>
              <p style={{ color: '#555566', fontSize: 13, textAlign: 'center', margin: 0 }}>
                No accounts connected yet.<br />
                <button style={{ ...s.btnLink, marginTop: 8, display: 'inline-block' }} onClick={() => router.push('/accounts')}>
                  Connect your first account →
                </button>
              </p>
            </div>
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {platformList.filter(p => accounts[p]?.length > 0).map(platformId => {
                const p = PLATFORMS[platformId as keyof typeof PLATFORMS]
                const platformAccounts = accounts[platformId] || []
                const allSelected = platformAccounts.every(a => selectedAccountIds.has(a.id))
                const someSelected = platformAccounts.some(a => selectedAccountIds.has(a.id))
                const isExpanded = expandedPlatforms.has(platformId)
                const hasVideo = mediaUrls.some(url => mediaKindOf(url) === 'video')
                const mediaHint = mediaUrls.length === 0
                  ? null
                  : hasVideo
                    ? (p.mediaSupport.video ? 'video ✓' : 'no video')
                    : (p.mediaSupport.image ? 'image ✓' : 'no image')

                return (
                  <div key={platformId}>
                    {/* Platform row */}
                    <div
                      style={{
                        display: 'flex', alignItems: 'center', gap: 10,
                        padding: '8px 10px', borderRadius: 8, cursor: 'pointer',
                        background: someSelected ? 'rgba(124,110,255,0.07)' : '#f0f0f5',
                        border: `1px solid ${someSelected ? 'rgba(124,110,255,0.25)' : 'rgba(0,0,0,0.07)'}`,
                      }}
                      onClick={() => togglePlatformAll(platformId)}
                    >
                      <div style={{ width: 26, height: 26, borderRadius: 6, background: p.color + '22', color: p.color, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                        <PlatformIcon platform={platformId} size={15} />
                      </div>
                      <div style={{ flex: 1 }}>
                        <div style={{ fontSize: 13, fontWeight: 500, color: '#1a1a2e' }}>{p.name}</div>
                        <div style={{ fontSize: 11, color: mediaHint && !mediaHint.endsWith('✓') ? '#c0392b' : '#777790' }}>
                          {platformAccounts.filter(a => selectedAccountIds.has(a.id)).length}/{platformAccounts.length} selected
                          {mediaHint ? ` · ${mediaHint}` : ''}
                        </div>
                      </div>
                      {/* Expand toggle for multi-account platforms */}
                      <button
                        style={s.expandBtn}
                        onClick={e => { e.stopPropagation(); setExpandedPlatforms(prev => { const n = new Set(prev); n.has(platformId) ? n.delete(platformId) : n.add(platformId); return n }) }}
                      >
                        {isExpanded ? '▲' : '▼'}
                      </button>
                      {/* Check state */}
                      <div style={{ width: 18, height: 18, borderRadius: '50%', border: `1.5px solid ${allSelected ? '#7c6eff' : someSelected ? '#7c6eff' : 'rgba(0,0,0,0.18)'}`, background: allSelected ? '#7c6eff' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                        {allSelected && <span style={{ color: 'white', fontSize: 10, fontWeight: 700 }}>✓</span>}
                        {someSelected && !allSelected && <span style={{ color: '#7c6eff', fontSize: 14, lineHeight: 1 }}>–</span>}
                      </div>
                    </div>

                    {/* Individual account rows */}
                    {isExpanded && (
                      <div style={{ marginLeft: 36, marginTop: 4, display: 'flex', flexDirection: 'column', gap: 3 }}>
                        {platformAccounts.map(acc => {
                          const isSel = selectedAccountIds.has(acc.id)
                          return (
                            <div
                              key={acc.id}
                              onClick={() => toggleAccount(acc.id)}
                              style={{
                                display: 'flex', alignItems: 'center', gap: 8,
                                padding: '6px 8px', borderRadius: 7, cursor: 'pointer',
                                background: isSel ? 'rgba(124,110,255,0.05)' : 'transparent',
                                border: `1px solid ${isSel ? 'rgba(124,110,255,0.2)' : 'transparent'}`,
                              }}
                            >
                              <div style={{ width: 22, height: 22, borderRadius: '50%', background: p.color + '33', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 9, fontWeight: 700, color: p.color, flexShrink: 0, overflow: 'hidden' }}>
                                {acc.avatarUrl
                                  ? <img src={acc.avatarUrl} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                                  : acc.name.charAt(0)
                                }
                              </div>
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ fontSize: 12, color: '#2a2a3e', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{acc.name}</div>
                                {acc.isExpired && <div style={{ fontSize: 10, color: '#d94040' }}>Token expired — reconnect</div>}
                              </div>
                              <div style={{ width: 14, height: 14, borderRadius: '50%', border: `1.5px solid ${isSel ? '#7c6eff' : 'rgba(0,0,0,0.18)'}`, background: isSel ? '#7c6eff' : 'transparent', display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                                {isSel && <span style={{ color: 'white', fontSize: 9, fontWeight: 700 }}>✓</span>}
                              </div>
                            </div>
                          )
                        })}
                        <button
                          style={s.addMoreBtn}
                          onClick={() => router.push(`/api/oauth/${platformId.toLowerCase()}/start`)}
                        >
                          + Add another {PLATFORMS[platformId as keyof typeof PLATFORMS]?.name} account
                        </button>
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {selectedAccounts.some(account => account.platform !== 'WORDPRESS' && account.platform !== 'YOUTUBE') && (
          <div style={s.card}>
            <div style={s.cardLabel}>Destination character limits</div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
              {selectedAccounts.filter(account => account.platform !== 'WORDPRESS' && account.platform !== 'YOUTUBE').map(account => {
                const platform = PLATFORMS[account.platform as keyof typeof PLATFORMS]
                const limit = destinationLimit(account.platform, mediaUrls.length > 0)
                const count = countDestinationCharacters(account.platform, effectiveDestinationText(text, overrides[account.id]), parseXText)
                const over = count > limit
                const warn = count > limit * 0.85
                const selected = previewAccount?.id === account.id
                return (
                  <button
                    key={account.id}
                    type="button"
                    aria-pressed={selected}
                    onClick={() => setPreviewAccountId(account.id)}
                    style={{ display: 'flex', alignItems: 'center', textAlign: 'left', gap: 8, padding: '6px 10px', borderRadius: 7, background: '#f0f0f5', cursor: 'pointer', border: `1px solid ${selected ? 'rgba(124,110,255,0.3)' : 'transparent'}` }}
                  >
                    <span aria-hidden="true" style={{ width: 20, height: 20, flexShrink: 0, borderRadius: 5, background: platform.color + '22', color: platform.color, display: 'flex', alignItems: 'center', justifyContent: 'center' }}><PlatformIcon platform={account.platform} size={12} /></span>
                    <span style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere', fontSize: 12, color: '#555570' }}>{account.name}</span>
                    <span style={{ fontSize: 11, fontFamily: 'monospace', color: over ? '#d94040' : warn ? '#c47d00' : '#1a9e65', background: over ? 'rgba(217,64,64,0.08)' : warn ? 'rgba(196,125,0,0.08)' : 'rgba(26,158,101,0.08)', padding: '2px 6px', borderRadius: 4 }}>
                      {account.platform === 'TWITTER' && !parseXText ? '…' : count}/{limit}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>
        )}

        <div style={s.card}>
          <div style={s.cardLabel}>
            {previewAccount ? `Preview · ${previewAccount.name}` : 'Preview'}
          </div>
          <div style={s.preview}>
            {previewYouTube
              ? <>
                  <div style={{ fontWeight: 600, fontSize: 15, color: '#1a1a2e' }}>{previewYouTube.title || 'Untitled video'}</div>
                  <div style={{ marginTop: 6, color: '#555570', maxHeight: 220, overflow: 'auto', whiteSpace: 'pre-wrap' }}>
                    {previewYouTube.description || text || 'No description'}
                  </div>
                  <div style={{ marginTop: 8, fontSize: 11, color: '#8888a0' }}>
                    {previewYouTube.privacy === 'public' ? 'Public' : previewYouTube.privacy === 'unlisted' ? 'Unlisted' : 'Private'} · YouTube video
                  </div>
                </>
              : previewArticle
              ? <>
                  <div style={{ fontWeight: 600, fontSize: 15, color: '#1a1a2e' }}>{previewArticle.title || 'Untitled article'}</div>
                  <div style={{ marginTop: 6, color: '#555570', maxHeight: 220, overflow: 'auto', whiteSpace: 'pre-wrap' }}>
                    {previewArticle.excerpt || previewArticle.content || 'Add the article content for this site.'}
                  </div>
                  <div style={{ marginTop: 8, fontSize: 11, color: '#8888a0' }}>
                    {previewArticle.status === 'draft' ? 'Saved as a WordPress draft (not public)' : 'Published on the WordPress site'}
                  </div>
                </>
              : previewText || <span style={{ color: '#aaaabc', fontStyle: 'italic' }}>Start typing to preview...</span>}
          </div>
          {mediaUrls.length > 0 && (
            <div style={{ marginTop: 10, display: 'grid', gridTemplateColumns: mediaUrls.length === 1 ? '1fr' : 'repeat(2, minmax(0, 1fr))', gap: 6 }}>
              {mediaUrls.map((url, i) => (
                mediaKindOf(url) === 'video'
                  ? <video key={url} src={url} controls muted playsInline preload="metadata" onLoadedMetadata={e => recordVideoMeta(url, e.currentTarget)} style={{ width: '100%', aspectRatio: '16/9', objectFit: 'cover', borderRadius: 6, background: '#000' }} />
                  : <img key={url} src={url} alt="" style={{ width: '100%', aspectRatio: '16/9', objectFit: 'cover', borderRadius: 6 }} />
              ))}
            </div>
          )}
        </div>

      </div>
    </div>
  )
}


function ArticleEditor({ account, value, onChange, uploadProgress, onUploadFeatured, onRemoveFeatured }: {
  account: SocialAccount
  value: WordPressArticleState
  onChange: (patch: Partial<WordPressArticleState>) => void
  uploadProgress: number | null
  onUploadFeatured: (file: File) => void
  onRemoveFeatured: () => void
}) {
  const [categories, setCategories] = useState<WordPressTerm[] | null>(null)
  const [tags, setTags] = useState<WordPressTerm[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [showTerms, setShowTerms] = useState(false)

  const loadTerms = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const read = async (kind: 'categories' | 'tags') => {
        const res = await fetch(`/api/accounts/${account.id}/wordpress-terms?type=${kind}`)
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'Could not load categories and tags')
        return (data.terms || []) as WordPressTerm[]
      }
      const [nextCategories, nextTags] = await Promise.all([read('categories'), read('tags')])
      setCategories(nextCategories)
      setTags(nextTags)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load categories and tags')
      setCategories([])
      setTags([])
    } finally {
      setLoading(false)
    }
  }, [account.id])

  useEffect(() => { void loadTerms() }, [loadTerms])

  const toggleTerm = (kind: 'categories' | 'tags', id: number) => {
    const list = value[kind]
    const next = list.includes(id) ? list.filter(item => item !== id) : [...list, id]
    if (next.length > 20) return
    onChange({ [kind]: next } as Partial<WordPressArticleState>)
  }

  return (
    <div style={{ border: '1px solid rgba(0,0,0,0.09)', borderRadius: 10, padding: 12, background: '#fbfbfd' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
        <span style={{ width: 22, height: 22, borderRadius: 5, background: '#21759b22', color: '#21759b', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, fontWeight: 700 }}>W</span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: '#1a1a2e', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{account.name}</div>
          {account.handle && <div style={{ fontSize: 11, color: '#888899' }}>@{account.handle}</div>}
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: '#555570', cursor: 'pointer' }}>
          <input
            type="checkbox"
            aria-label="Save as draft"
            checked={value.status === 'draft'}
            onChange={e => onChange({ status: e.target.checked ? 'draft' : 'publish' })}
          />
          Save as draft
        </label>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 2fr) minmax(0, 1fr)', gap: 8 }}>
        <div>
          <div style={s.inputLabel}>Article title *</div>
          <input
            style={s.input}
            type="text"
            aria-label="Article title"
            placeholder="How to …"
            maxLength={200}
            value={value.title}
            onChange={e => onChange({ title: e.target.value })}
          />
          <div style={{ fontSize: 10, color: value.title.length > 200 ? '#d94040' : '#aaaabc', textAlign: 'right' }}>{value.title.length}/200</div>
        </div>
        <div>
          <div style={s.inputLabel}>Slug (optional)</div>
          <input
            style={s.input}
            type="text"
            aria-label="Article slug"
            placeholder="my-article-title"
            maxLength={96}
            value={value.slug}
            onChange={e => onChange({ slug: e.target.value })}
          />
        </div>
      </div>

      <div style={{ marginTop: 8 }}>
        <div style={s.inputLabel}>Article content * <span style={{ color: '#aaaabc' }}>— Markdown-lite or pasted HTML; headings, lists, links, tables and images are preserved</span></div>
        <textarea
          aria-label="Article content"
          style={{ ...s.input, minHeight: 160, lineHeight: 1.6, resize: 'vertical' }}
          placeholder={'Long-form article…\n\n## Heading\n\nA paragraph with **bold**, *italic* and a [link](https://example.com).\n\n- list item\n- another item'}
          maxLength={63206}
          value={value.content}
          onChange={e => onChange({ content: e.target.value })}
        />
      </div>

      <div style={{ marginTop: 8 }}>
        <div style={s.inputLabel}>Excerpt (optional)</div>
        <textarea
          aria-label="Article excerpt"
          style={{ ...s.input, minHeight: 54, resize: 'vertical' }}
          maxLength={2000}
          value={value.excerpt}
          onChange={e => onChange({ excerpt: e.target.value })}
        />
      </div>

      <div style={{ marginTop: 10 }}>
        <div style={s.inputLabel}>Featured image (optional)</div>
        {value.featuredImageUrl ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            <img src={value.featuredImageUrl} alt="" style={{ width: 96, height: 72, objectFit: 'cover', borderRadius: 6, border: '1px solid rgba(0,0,0,0.08)' }} />
            <button type="button" style={s.btnLink} onClick={onRemoveFeatured}>Remove image</button>
          </div>
        ) : (
          <label style={{ display: 'inline-block', padding: '7px 10px', border: '1px dashed rgba(0,0,0,0.15)', borderRadius: 7, fontSize: 12, color: '#777790', cursor: 'pointer' }}>
            <input
              type="file"
              accept="image/jpeg,image/png,image/gif,image/webp"
              style={{ display: 'none' }}
              onChange={e => {
                const file = e.target.files?.[0]
                if (file) onUploadFeatured(file)
                e.target.value = ''
              }}
            />
            {uploadProgress !== null ? `Uploading… ${uploadProgress}%` : 'Upload featured image · max 8 MiB'}
          </label>
        )}
        <div style={{ fontSize: 10, color: '#aaaabc', marginTop: 4 }}>Uploaded into the site media library when the article is published.</div>
      </div>

      <div style={{ marginTop: 10 }}>
        <button type="button" style={s.btnLink} onClick={() => setShowTerms(v => !v)} aria-expanded={showTerms}>
          {showTerms ? 'Hide' : 'Choose'} categories &amp; tags
          {value.categories.length + value.tags.length > 0 ? ` (${value.categories.length + value.tags.length} selected)` : ''}
        </button>
        {showTerms && (
          <div style={{ marginTop: 8, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 8 }}>
            <div style={{ border: '1px solid rgba(0,0,0,0.08)', borderRadius: 8, padding: 8, background: '#fff' }}>
              <div style={{ fontSize: 11, fontWeight: 600, color: '#555570', marginBottom: 6 }}>Categories</div>
              {loading && <div style={{ fontSize: 11, color: '#8888a0' }}>Loading…</div>}
              {error && (
                <div style={{ fontSize: 11, color: '#d94040' }}>
                  {error} <button type="button" style={s.btnLink} onClick={() => void loadTerms()}>Retry</button>
                </div>
              )}
              <div style={{ maxHeight: 150, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 3 }}>
                {(categories ?? []).map(term => (
                  <label key={term.id} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, color: '#33334d' }}>
                    <input type="checkbox" checked={value.categories.includes(term.id)} onChange={() => toggleTerm('categories', term.id)} />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{term.name}</span>
                    <span style={{ fontSize: 10, color: '#aaaabc' }}>{term.count}</span>
                  </label>
                ))}
                {categories?.length === 0 && !loading && !error && <div style={{ fontSize: 11, color: '#aaaabc' }}>No categories on this site</div>}
              </div>
            </div>
            <div style={{ border: '1px solid rgba(0,0,0,0.08)', borderRadius: 8, padding: 8, background: '#fff' }}>
              <div style={{ fontSize: 11, fontWeight: 600, color: '#555570', marginBottom: 6 }}>Tags</div>
              {loading && <div style={{ fontSize: 11, color: '#8888a0' }}>Loading…</div>}
              <div style={{ maxHeight: 150, overflow: 'auto', display: 'flex', flexDirection: 'column', gap: 3 }}>
                {(tags ?? []).map(term => (
                  <label key={term.id} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12, color: '#33334d' }}>
                    <input type="checkbox" checked={value.tags.includes(term.id)} onChange={() => toggleTerm('tags', term.id)} />
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{term.name}</span>
                    <span style={{ fontSize: 10, color: '#aaaabc' }}>{term.count}</span>
                  </label>
                ))}
                {tags?.length === 0 && !loading && !error && <div style={{ fontSize: 11, color: '#aaaabc' }}>No tags on this site</div>}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}


function YouTubeEditor({ account, value, onChange, uploadProgress, onUploadThumbnail, onRemoveThumbnail }: {
  account: SocialAccount
  value: YouTubeState
  onChange: (patch: Partial<YouTubeState>) => void
  uploadProgress: number | null
  onUploadThumbnail: (file: File) => void
  onRemoveThumbnail: () => void
}) {
  const [categories, setCategories] = useState<Array<{ id: string; title: string }> | null>(null)
  const [playlists, setPlaylists] = useState<Array<{ id: string; title: string; itemCount: number }> | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const loadMetadata = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const res = await fetch(`/api/accounts/${account.id}/youtube-metadata`)
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Could not load YouTube categories and playlists')
      setCategories(data.categories || [])
      setPlaylists(data.playlists || [])
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load YouTube metadata')
      setCategories([])
      setPlaylists([])
    } finally {
      setLoading(false)
    }
  }, [account.id])

  useEffect(() => { void loadMetadata() }, [loadMetadata])

  const tagCharacters = value.tags.length

  return (
    <div style={{ border: '1px solid rgba(0,0,0,0.09)', borderRadius: 10, padding: 12, background: '#fbfbfd' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10 }}>
        <span style={{ width: 22, height: 22, borderRadius: 5, background: '#ff000022', color: '#cc0000', display: 'flex', alignItems: 'center', justifyContent: 'center' }}><PlatformIcon platform="YOUTUBE" size={14} /></span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: '#1a1a2e', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{account.name}</div>
          {account.handle && <div style={{ fontSize: 11, color: '#888899' }}>@{account.handle}</div>}
        </div>
        <span style={{ fontSize: 10, color: '#8888a0' }}>YouTube decides Shorts</span>
      </div>

      <div>
        <div style={s.inputLabel}>Video title *</div>
        <input
          style={s.input}
          type="text"
          aria-label="YouTube title"
          placeholder="Video title (up to 100 characters)"
          maxLength={100}
          value={value.title}
          onChange={e => onChange({ title: e.target.value })}
        />
        <div style={{ fontSize: 10, color: value.title.length > 100 ? '#d94040' : '#aaaabc', textAlign: 'right' }}>{value.title.length}/100</div>
      </div>

      <div style={{ marginTop: 8 }}>
        <div style={s.inputLabel}>
          Description <span style={{ color: '#aaaabc' }}>— defaults to the post caption when left empty</span>
        </div>
        <textarea
          style={{ ...s.input, minHeight: 90, resize: 'vertical' }}
          aria-label="YouTube description"
          maxLength={5000}
          value={value.description}
          onChange={e => onChange({ description: e.target.value })}
        />
      </div>

      <div style={{ marginTop: 8 }}>
        <div style={s.inputLabel}>Tags <span style={{ color: tagCharacters > 500 ? '#d94040' : '#aaaabc' }}>({tagCharacters}/500 characters, comma separated)</span></div>
        <input
          style={s.input}
          type="text"
          aria-label="YouTube tags"
          placeholder="tutorial, postify, howto"
          value={value.tags}
          onChange={e => onChange({ tags: e.target.value })}
        />
      </div>

      <div style={{ marginTop: 8, display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8 }}>
        <div>
          <div style={s.inputLabel}>Category *</div>
          <select
            style={s.input}
            aria-label="YouTube category"
            value={value.categoryId}
            onChange={e => onChange({ categoryId: e.target.value })}
          >
            <option value="">{loading ? 'Loading…' : 'Choose category'}</option>
            {(categories ?? []).map(category => (
              <option key={category.id} value={category.id}>{category.title}</option>
            ))}
          </select>
        </div>
        <div>
          <div style={s.inputLabel}>Visibility</div>
          <select
            style={s.input}
            aria-label="YouTube visibility"
            value={value.privacy}
            onChange={e => onChange({ privacy: e.target.value as YouTubeState['privacy'] })}
          >
            <option value="private">Private</option>
            <option value="unlisted">Unlisted</option>
            <option value="public">Public</option>
          </select>
        </div>
      </div>

      {error && (
        <div style={{ marginTop: 6, fontSize: 11, color: '#d94040' }}>
          {error} <button type="button" style={s.btnLink} onClick={() => void loadMetadata()}>Retry</button>
        </div>
      )}

      <div style={{ marginTop: 10, display: 'flex', flexWrap: 'wrap', gap: 14, fontSize: 12, color: '#555570' }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <input
            type="checkbox"
            aria-label="Made for kids"
            checked={value.madeForKids}
            onChange={e => onChange({ madeForKids: e.target.checked })}
          />
          Made for kids (required)
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <input
            type="checkbox"
            aria-label="Synthetic media"
            checked={value.syntheticMedia}
            onChange={e => onChange({ syntheticMedia: e.target.checked })}
          />
          Altered or synthetic content
        </label>
      </div>

      {(playlists?.length ?? 0) > 0 && (
        <div style={{ marginTop: 8 }}>
          <div style={s.inputLabel}>Playlist (optional)</div>
          <select
            style={s.input}
            aria-label="YouTube playlist"
            value={value.playlistId}
            onChange={e => onChange({ playlistId: e.target.value })}
          >
            <option value="">No playlist</option>
            {(playlists ?? []).map(playlist => (
              <option key={playlist.id} value={playlist.id}>{playlist.title} ({playlist.itemCount})</option>
            ))}
          </select>
        </div>
      )}

      <div style={{ marginTop: 10 }}>
        <div style={s.inputLabel}>Custom thumbnail (optional, JPEG/PNG · max 2 MiB)</div>
        {value.thumbnailUrl ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={value.thumbnailUrl} alt="" style={{ width: 96, height: 54, objectFit: 'cover', borderRadius: 6, border: '1px solid rgba(0,0,0,0.08)' }} />
            <button type="button" style={s.btnLink} onClick={onRemoveThumbnail}>Remove thumbnail</button>
          </div>
        ) : (
          <label style={{ display: 'inline-block', padding: '7px 10px', border: '1px dashed rgba(0,0,0,0.15)', borderRadius: 7, fontSize: 12, color: '#777790', cursor: 'pointer' }}>
            <input
              type="file"
              accept="image/jpeg,image/png"
              aria-label="Upload thumbnail"
              style={{ display: 'none' }}
              onChange={e => {
                const file = e.target.files?.[0]
                if (file) onUploadThumbnail(file)
                e.target.value = ''
              }}
            />
            {uploadProgress !== null ? `Uploading… ${uploadProgress}%` : 'Upload thumbnail'}
          </label>
        )}
        <div style={{ fontSize: 10, color: '#aaaabc', marginTop: 4 }}>
          Thumbnails require a verified channel. If YouTube refuses it, the video still publishes.
        </div>
      </div>

      <div style={{ marginTop: 10, padding: '8px 10px', border: '1px solid rgba(255,0,0,0.12)', borderRadius: 8, background: 'rgba(255,0,0,0.03)', fontSize: 11, color: '#886666' }}>
        <div>{YOUTUBE_SHORTS_GUIDANCE}</div>
        <button
          type="button"
          style={{ ...s.btnLink, marginTop: 4 }}
          onClick={() => {
            const title = value.title.includes('#Shorts') ? value.title : `${value.title}${value.title.trim() ? ' ' : ''}#Shorts`.slice(0, 100)
            onChange({ title })
          }}
        >
          Add #Shorts to the title
        </button>
      </div>
    </div>
  )
}


function InstagramEditor({ account, value, metadata, uploadProgress, onChange, onUploadCover, onRemoveCover }: {
  account: SocialAccount
  value: InstagramState
  metadata?: VideoMetadata
  uploadProgress: number | null
  onChange: (patch: Partial<InstagramState>) => void
  onUploadCover: (file: File) => void
  onRemoveCover: () => void
}) {
  const duration = metadata ? Math.round(metadata.duration * 10) / 10 : null
  const ratio = metadata && metadata.height > 0 ? metadata.width / metadata.height : null
  const durationOk = duration === null || (duration >= 3 && duration <= 900)
  const ratioOk = ratio === null || (ratio >= 0.01 && ratio <= 10)
  return (
    <div style={{ border: '1px solid rgba(0,0,0,0.09)', borderRadius: 10, padding: 12, background: '#fbfbfd' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
        <span style={{ width: 22, height: 22, borderRadius: 5, background: '#e1306c22', color: '#e1306c', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, fontWeight: 700 }}>◈</span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: '#1a1a2e', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{account.name}</div>
          <div style={{ fontSize: 11, color: '#888899' }}>Reels · 9:16 recommended</div>
        </div>
        <label style={{ display: 'flex', alignItems: 'center', gap: 5, fontSize: 11, color: '#555570', cursor: 'pointer' }}>
          <input
            type="checkbox"
            aria-label="Share Reel to feed"
            checked={value.shareToFeed}
            onChange={e => onChange({ shareToFeed: e.target.checked })}
          />
          Share to feed
        </label>
      </div>

      <div style={{ fontSize: 11, color: !durationOk || !ratioOk ? '#d94040' : '#777790', marginBottom: 8 }}>
        {metadata
          ? `Detected ${metadata.width}×${metadata.height} · ${duration?.toFixed(1)}s${!durationOk ? ' — outside 3s–15min' : ''}${!ratioOk ? ' — aspect outside 0.01:1–10:1' : ''}`
          : 'Waiting for the video metadata…'}
      </div>

      <div>
        <div style={s.inputLabel}>Cover image (optional, JPEG/PNG · max 8 MiB)</div>
        {value.coverUrl ? (
          <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={value.coverUrl} alt="" style={{ width: 54, height: 96, objectFit: 'cover', borderRadius: 6, border: '1px solid rgba(0,0,0,0.08)' }} />
            <button type="button" style={s.btnLink} onClick={onRemoveCover}>Remove Reel cover</button>
          </div>
        ) : (
          <label style={{ display: 'inline-block', padding: '7px 10px', border: '1px dashed rgba(0,0,0,0.15)', borderRadius: 7, fontSize: 12, color: '#777790', cursor: 'pointer' }}>
            <input
              type="file"
              accept="image/jpeg"
              aria-label="Upload Reel cover"
              style={{ display: 'none' }}
              onChange={e => {
                const file = e.target.files?.[0]
                if (file) onUploadCover(file)
                e.target.value = ''
              }}
            />
            {uploadProgress !== null ? `Uploading… ${uploadProgress}%` : 'Upload cover image'}
          </label>
        )}
      </div>
    </div>
  )
}


function FacebookFormatPicker({ account, value, metadata, onChange }: {
  account: SocialAccount
  value: FacebookState
  metadata?: VideoMetadata
  onChange: (format: 'video' | 'reel') => void
}) {
  const duration = metadata ? Math.round(metadata.duration * 10) / 10 : null
  const ratio = metadata && metadata.height > 0 ? metadata.width / metadata.height : null
  const reelDurationOk = duration === null || (duration >= 3 && duration <= 90)
  const reelRatioOk = ratio === null || (ratio >= 0.55 && ratio <= 0.58)
  const reelResolutionOk = !metadata || (metadata.width >= 540 && metadata.height >= 960)
  return (
    <div style={{ border: '1px solid rgba(0,0,0,0.09)', borderRadius: 10, padding: 12, background: '#fbfbfd' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
        <span style={{ width: 22, height: 22, borderRadius: 5, background: '#1877f222', color: '#1877f2', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, fontWeight: 700 }}>f</span>
        <div style={{ fontSize: 13, fontWeight: 600, color: '#1a1a2e', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{account.name}</div>
      </div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 14, fontSize: 12, color: '#33334d' }}>
        <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          <input
            type="radio"
            name={`facebook-format-${account.id}`}
            aria-label="Facebook Video format"
            checked={value.format === 'video'}
            onChange={() => onChange('video')}
          />
          Facebook Video
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          <input
            type="radio"
            name={`facebook-format-${account.id}`}
            aria-label="Facebook Reel format"
            checked={value.format === 'reel'}
            onChange={() => onChange('reel')}
          />
          Facebook Reel
        </label>
      </div>
      <div style={{ marginTop: 8, fontSize: 11, color: value.format === 'reel' && (!reelDurationOk || !reelRatioOk || !reelResolutionOk) ? '#d94040' : '#777790' }}>
        {metadata
          ? `Detected ${metadata.width}×${metadata.height} · ${duration?.toFixed(1)}s${value.format === 'reel' && !reelDurationOk ? ' — Reels need 3–90s' : ''}${value.format === 'reel' && !reelRatioOk ? ' — Reels need 9:16' : ''}${value.format === 'reel' && !reelResolutionOk ? ' — at least 540×960' : ''}`
          : 'Waiting for the video metadata…'}
        {value.format === 'reel' && (
          <div style={{ marginTop: 3 }}>The Reel caption uses “Post Content” or this Page’s destination override. YouTube/Instagram/Telegram keep their own requirements.</div>
        )}
      </div>
    </div>
  )
}


function TikTokEditor({ account, value, creator, creatorError, metadata, onChange }: {
  account: SocialAccount
  value: TikTokState
  creator: TikTokCreator | null
  creatorError: string
  metadata?: VideoMetadata
  onChange: (patch: Partial<TikTokState>) => void
}) {
  const scopes = account.scopes ?? []
  const directAllowed = scopes.length === 0 || scopes.includes('video.publish')
  const inboxAllowed = scopes.length === 0 || scopes.includes('video.upload')
  const duration = metadata ? Math.round(metadata.duration * 10) / 10 : null
  const maxDuration = creator ? creator.maxVideoPostDurationSeconds : 600
  const durationOk = duration === null || duration <= Math.min(maxDuration, 600)
  const dimensionsOk = !metadata || (
    metadata.width >= 360 && metadata.height >= 360 && metadata.width <= 4096 && metadata.height <= 4096
  )
  return (
    <div style={{ border: '1px solid rgba(0,0,0,0.09)', borderRadius: 10, padding: 12, background: '#fbfbfd' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
        <span style={{ width: 22, height: 22, borderRadius: 5, background: '#01010112', color: '#010101', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, fontWeight: 700 }}>♪</span>
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: '#1a1a2e', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{account.name}</div>
          {creator && <div style={{ fontSize: 11, color: '#888899' }}>@{creator.username || account.handle}</div>}
        </div>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 8 }}>
        <div>
          <div style={s.inputLabel}>Delivery</div>
          <select
            style={s.input}
            aria-label="TikTok delivery"
            value={value.delivery}
            onChange={e => onChange({ delivery: e.target.value as TikTokState['delivery'] })}
          >
            <option value="inbox" disabled={!inboxAllowed}>Upload to TikTok inbox (creator finishes)</option>
            <option value="direct" disabled={!directAllowed}>Direct Post (requires TikTok approval)</option>
          </select>
        </div>
        {value.delivery === 'direct' && (
          <div>
            <div style={s.inputLabel}>Privacy</div>
            <select
              style={s.input}
              aria-label="TikTok privacy"
              value={value.privacy}
              onChange={e => onChange({ privacy: e.target.value })}
            >
              <option value="">{creator ? 'Choose privacy' : 'Loading creator options…'}</option>
              {(creator?.privacyOptions ?? []).map(option => (
                <option key={option} value={option}>{option.replaceAll('_', ' ').toLowerCase()}</option>
              ))}
            </select>
          </div>
        )}
      </div>

      {creatorError && value.delivery === 'direct' && (
        <div style={{ marginTop: 6, fontSize: 11, color: '#d94040' }}>{creatorError}</div>
      )}

      {value.delivery === 'inbox' ? (
        <div style={{ marginTop: 8, fontSize: 11, color: '#777790' }}>
          The video is delivered as a draft to this creator's TikTok inbox. They choose the caption, privacy and publish it inside TikTok.
          History will show “Awaiting creator action”; no public link exists until they finish.
        </div>
      ) : (
        <div style={{ marginTop: 8 }}>
          <div style={{ fontSize: 11, color: '#777790', marginBottom: 6 }}>
            Caption uses “Post Content” or this destination override. Interaction settings are limited by what the creator allows.
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, fontSize: 12, color: '#33334d' }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <input
                type="checkbox"
                aria-label="TikTok allow comments"
                checked={!value.disableComment}
                disabled={creator?.commentDisabled === true}
                onChange={e => onChange({ disableComment: !e.target.checked })}
              />
              Allow comments
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <input
                type="checkbox"
                aria-label="TikTok allow duets"
                checked={!value.disableDuet}
                disabled={creator?.duetDisabled === true}
                onChange={e => onChange({ disableDuet: !e.target.checked })}
              />
              Allow duets
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <input
                type="checkbox"
                aria-label="TikTok allow stitches"
                checked={!value.disableStitch}
                disabled={creator?.stitchDisabled === true}
                onChange={e => onChange({ disableStitch: !e.target.checked })}
              />
              Allow stitches
            </label>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 8, marginTop: 8 }}>
            <div>
              <div style={s.inputLabel}>Cover timestamp (seconds, optional)</div>
              <input
                style={s.input}
                type="number"
                min={0}
                aria-label="TikTok cover timestamp"
                value={value.coverSeconds}
                onChange={e => onChange({ coverSeconds: e.target.value })}
              />
            </div>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12, fontSize: 12, color: '#33334d', marginTop: 8 }}>
            <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <input
                type="checkbox"
                aria-label="TikTok brand content"
                checked={value.brandContent}
                onChange={e => onChange({ brandContent: e.target.checked })}
              />
              Paid partnership
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <input
                type="checkbox"
                aria-label="TikTok brand organic"
                checked={value.brandOrganic}
                onChange={e => onChange({ brandOrganic: e.target.checked })}
              />
              Promotes my business
            </label>
            <label style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
              <input
                type="checkbox"
                aria-label="TikTok AI-generated"
                checked={value.aigc}
                onChange={e => onChange({ aigc: e.target.checked })}
              />
              AI-generated content
            </label>
          </div>
        </div>
      )}

      <div style={{ marginTop: 8, fontSize: 11, color: !durationOk || !dimensionsOk ? '#d94040' : '#777790' }}>
        {metadata
          ? `Detected ${metadata.width}×${metadata.height} · ${duration?.toFixed(1)}s${!durationOk ? ` — TikTok allows up to ${Math.min(maxDuration, 600)}s for this creator` : ''}${!dimensionsOk ? ' — sides must be 360–4096 px' : ''}`
          : 'Waiting for the video metadata…'}
      </div>

      <label style={{ display: 'flex', alignItems: 'flex-start', gap: 6, marginTop: 8, fontSize: 12, color: '#33334d' }}>
        <input
          type="checkbox"
          aria-label="TikTok consent"
          checked={value.consent}
          onChange={e => onChange({ consent: e.target.checked })}
        />
        <span>
          I confirm I have permission to send this video to TikTok and that it follows TikTok's content rules.
          {value.delivery === 'direct' ? ' Direct Post publishes immediately when TikTok accepts it.' : ''}
        </span>
      </label>
    </div>
  )
}

const s: Record<string, React.CSSProperties> = {
  card: { background: '#ffffff', border: '1px solid rgba(0,0,0,0.08)', borderRadius: 12, padding: 18 },
  cardLabel: { fontSize: 11, fontWeight: 600, letterSpacing: '0.07em', color: '#888899', textTransform: 'uppercase', marginBottom: 12 },
  textarea: { width: '100%', background: '#f0f0f5', border: '1px solid rgba(0,0,0,0.09)', borderRadius: 8, color: '#1a1a2e', fontFamily: 'inherit', fontSize: 14, padding: '12px 14px', resize: 'none', outline: 'none', minHeight: 140, lineHeight: 1.6, boxSizing: 'border-box' },
  mediaZone: { display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: 20, border: '1px dashed rgba(0,0,0,0.13)', borderRadius: 8, cursor: 'pointer', textAlign: 'center' },
  mediaGrid: { display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 8, marginTop: 10 },
  mediaThumb: { aspectRatio: '1', borderRadius: 6, overflow: 'hidden', position: 'relative', background: '#ededf2' },
  mediaRemove: { position: 'absolute', top: 4, right: 4, width: 18, height: 18, borderRadius: '50%', background: 'rgba(0,0,0,0.5)', border: 'none', color: 'white', cursor: 'pointer', fontSize: 9, display: 'flex', alignItems: 'center', justifyContent: 'center' },
  inputLabel: { fontSize: 11, color: '#777790', marginBottom: 5 },
  input: { width: '100%', background: '#f0f0f5', border: '1px solid rgba(0,0,0,0.09)', borderRadius: 7, color: '#1a1a2e', fontFamily: 'inherit', fontSize: 13, padding: '8px 10px', outline: 'none', boxSizing: 'border-box' },
  btn: { display: 'flex', alignItems: 'center', gap: 6, padding: '10px 16px', background: '#f0f0f5', border: '1px solid rgba(0,0,0,0.10)', borderRadius: 8, color: '#1a1a2e', fontSize: 14, fontWeight: 500, cursor: 'pointer', fontFamily: 'inherit' },
  btnPrimary: { display: 'flex', alignItems: 'center', gap: 6, padding: '10px 16px', background: '#7c6eff', border: 'none', borderRadius: 8, color: 'white', fontSize: 14, fontWeight: 500, cursor: 'pointer', fontFamily: 'inherit' },
  btnLink: { background: 'none', border: 'none', color: '#7c6eff', fontSize: 12, cursor: 'pointer', padding: 0, fontFamily: 'inherit' },
  expandBtn: { width: 18, height: 18, background: '#ededf2', border: 'none', borderRadius: 4, color: '#777790', cursor: 'pointer', fontSize: 9, display: 'flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 },
  addMoreBtn: { padding: '5px 8px', background: 'none', border: '1px dashed rgba(0,0,0,0.10)', borderRadius: 6, color: '#888899', fontSize: 11, cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left' },
  emptyAccounts: { padding: 20, background: '#f0f0f5', borderRadius: 8, border: '1px dashed rgba(0,0,0,0.09)' },
  preview: { fontSize: 13, color: '#3a3a50', lineHeight: 1.7, minHeight: 70, whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' },
  loading: { display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh', color: '#777790', fontSize: 14, background: '#f5f5f8' },
}
