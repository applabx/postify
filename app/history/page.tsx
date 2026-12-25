'use client'

import { useState, useEffect, useCallback, useRef } from 'react'
import { PLATFORMS } from '@/lib/platforms'
import { Icon } from '../icons'
import { isInstagramMediaId, publicationLink } from '@/lib/publication-link'
import { classifyRetryable, isTargetUncertain, uncertainDisplayMessage } from '@/lib/publishing-outcome'
import { externalPostUrl } from '@/lib/external-link'
import { useBrand } from '../brand-ui/brand-context'

interface PostTarget {
  id: string
  status: 'SUCCESS' | 'FAILED' | 'PENDING' | 'PUBLISHING' | 'SKIPPED'
  dispatchAttemptId?: string
  attemptStartedAt?: string
  externalPostId?: string
  errorMessage?: string
  publishedAt?: string
  externalUrl?: string | null
  externalStatus?: string | null
  articleStatus?: string | null
  articleTitle?: string | null
  youtubeTitle?: string | null
  socialAccount: {
    id: string
    platform: string
    name: string
    isActive?: boolean
    updatedAt?: string
    handle?: string
    avatarUrl?: string
  }
}

interface Post {
  id: string
  text: string
  articleTitle?: string | null
  mediaUrls: string[]
  status: string
  publishedAt?: string
  scheduledAt?: string
  createdAt: string
  updatedAt: string
  targets: PostTarget[]
}

const STATUS_COLORS: Record<string, string> = {
  PUBLISHED: '#3ecf8e',
  PARTIAL: '#f5a623',
  FAILED: '#ff5f5f',
  SCHEDULED: '#7c6eff',
  CANCELLED: '#777790',
}

export default function HistoryPage() {
  const { selectedBrandKey, selectedBrand, isAllBrands } = useBrand()
  const brandQuery = !isAllBrands && selectedBrandKey !== 'all' ? selectedBrandKey : null
  const [posts, setPosts] = useState<Post[]>([])
  const [loading, setLoading] = useState(true)
  const [page, setPage] = useState(1)
  const [hasMore, setHasMore] = useState(true)
  const [expandedId, setExpandedId] = useState<string | null>(null)
  const [filter, setFilter] = useState<string>('ALL')

  const loadSeq = useRef(0)
  const load = useCallback(async (pageNum: number, reset = false) => {
    const seq = ++loadSeq.current
    setLoading(true)
    try {
      const statusParam = filter !== 'ALL' ? `&status=${filter}` : ''
      const brandParam = brandQuery ? `&brand=${encodeURIComponent(brandQuery)}` : ''
      const res = await fetch(`/api/posts?limit=20&page=${pageNum}${statusParam}${brandParam}`)
      const data = await res.json()
      if (seq !== loadSeq.current) return
      const newPosts = data.posts || []
      setPosts(prev => reset ? newPosts : [...prev, ...newPosts])
      setHasMore(newPosts.length === 20)
    } finally {
      if (seq === loadSeq.current) setLoading(false)
    }
  }, [filter, brandQuery])

  /* eslint-disable react-hooks/set-state-in-effect -- reload first page when filter or brand scope changes */
  useEffect(() => {
    setPage(1)
    void load(1, true)
  }, [load])
  /* eslint-enable react-hooks/set-state-in-effect */

  const [retrying, setRetrying] = useState<string | null>(null)
  const [retryMsg, setRetryMsg] = useState<string | null>(null)

  const retryPost = async (post: Post) => {
    setRetrying(post.id)
    setRetryMsg(null)
    try {
      const res = await fetch(`/api/posts/${post.id}/retry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ expectedUpdatedAt: post.updatedAt, ...(brandQuery && { brand: brandQuery }) }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) setRetryMsg(data.error || 'Retry failed')
      else {
        const skipped = (data.skippedInactive ?? 0) + (data.skippedUncertain ?? 0)
        setRetryMsg(`Retried ${data.retried} destination${data.retried === 1 ? '' : 's'}${skipped ? ` · ${skipped} blocked` : ''}`)
      }
      load(1, true)
    } catch {
      setRetryMsg('Retry failed')
    } finally {
      setRetrying(null)
    }
  }

  const deleteDraft = async (postId: string) => {
    setRetrying(postId)
    setRetryMsg(null)
    try {
      const res = await fetch(`/api/posts/${postId}${brandQuery ? `?brand=${encodeURIComponent(brandQuery)}` : ''}`, { method: 'DELETE' })
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || 'Delete failed')
      setRetryMsg('Draft deleted')
      load(1, true)
    } catch (e) {
      setRetryMsg(e instanceof Error ? e.message : 'Delete failed')
    } finally {
      setRetrying(null)
    }
  }

  const loadMore = () => {
    const next = page + 1
    setPage(next)
    load(next)
  }

  const formatDate = (iso: string) =>
    new Date(iso).toLocaleString('en-GB', {
      day: 'numeric', month: 'short', year: 'numeric',
      hour: '2-digit', minute: '2-digit',
      timeZone: 'Asia/Ho_Chi_Minh',
    })

  const filters = ['ALL', 'DRAFT', 'SCHEDULED', 'PUBLISHED', 'PARTIAL', 'FAILED', 'CANCELLED']

  return (
    <div style={s.page}>
      <div style={s.header}>
        <div>
          <h1 style={s.h1}>Post History</h1>
          <p style={s.sub}>{selectedBrand ? `${selectedBrand.name} workspace · brand-scoped post history` : 'All Brands portfolio · posts across all brands'}</p>
        </div>
        <a href={`/compose${brandQuery ? `?brand=${encodeURIComponent(brandQuery)}` : ''}`} style={s.btnPrimary}>+ New Post</a>
      </div>

      {/* Filter tabs */}
      <div style={s.filterRow}>
        {filters.map(f => (
          <button
            key={f}
            style={{ ...s.filterBtn, ...(filter === f ? s.filterBtnActive : {}) }}
            onClick={() => setFilter(f)}
          >
            {f.charAt(0) + f.slice(1).toLowerCase()}
          </button>
        ))}
      </div>

      {/* Post list */}
      {loading && posts.length === 0 ? (
        <div style={s.emptyMsg}>Loading posts...</div>
      ) : posts.length === 0 ? (
        <div style={s.emptyCard}>
          <div style={s.emptyIcon}><Icon name="history" size={30} /></div>
          <p style={s.emptyTitle}>No posts yet</p>
          <p style={s.emptySub}>Posts you publish will appear here</p>
        </div>
      ) : (
        <>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {posts.map(post => {
              const isExpanded = expandedId === post.id
              const successCount = post.targets.filter(t => t.status === 'SUCCESS').length
              const failCount = post.targets.filter(t => t.status === 'FAILED').length
              const totalCount = post.targets.length
              // A WordPress-only post has no social caption; show its article title.
              const displayText = post.text?.trim()
                || post.targets.find(t => t.articleTitle)?.articleTitle
                || post.targets.find(t => t.youtubeTitle)?.youtubeTitle
                || '(no caption)'
              const draftCount = post.targets.filter(t =>
                t.status === 'SUCCESS' && t.socialAccount.platform === 'WORDPRESS' && t.articleStatus === 'draft').length
              const draftsOnly = totalCount > 0 && successCount === draftCount
              const successes = post.targets.filter(t => t.status === 'SUCCESS')
              const youtubeOnly = successes.length > 0 && successes.every(t => t.socialAccount.platform === 'YOUTUBE')
              const youtubeStatuses = successes.filter(t => t.socialAccount.platform === 'YOUTUBE').map(t => t.externalStatus || 'processing')
              const youtubeAllProcessing = youtubeOnly && youtubeStatuses.every(status => status === 'processing')
              const youtubeAllPublic = youtubeOnly && youtubeStatuses.every(status => status === 'public')
              const youtubeFailed = youtubeOnly && youtubeStatuses.includes('failed')
              const facebookSuccesses = successes.filter(t => t.socialAccount.platform === 'FACEBOOK')
              const facebookOnly = successes.length > 0 && successes.every(t => t.socialAccount.platform === 'FACEBOOK')
              const facebookStatuses = facebookSuccesses.map(t => t.externalStatus || 'published')
              const facebookAllProcessing = facebookOnly && facebookStatuses.every(status => status === 'processing')
              const facebookAnyFailed = facebookOnly && facebookStatuses.includes('failed')
              const tiktokSuccesses = successes.filter(t => t.socialAccount.platform === 'TIKTOK')
              const tiktokOnly = successes.length > 0 && successes.every(t => t.socialAccount.platform === 'TIKTOK')
              const tiktokStatuses = tiktokSuccesses.map(t => t.externalStatus || 'published')
              const tiktokAllInbox = tiktokOnly && tiktokStatuses.every(status => status === 'inbox')
              const tiktokAllProcessing = tiktokOnly && tiktokStatuses.every(status => status === 'processing')
              const tiktokAnyFailed = tiktokOnly && tiktokStatuses.includes('failed')
              const statusColor = STATUS_COLORS[post.status] || '#9999aa'

              return (
                <div key={post.id} style={s.card}>
                  {/* Top row */}
                  <div style={s.cardTop} onClick={() => setExpandedId(isExpanded ? null : post.id)}>
                    {/* Status dot + date */}
                    <div style={{ flexShrink: 0, textAlign: 'center', width: 56 }}>
                      <div style={{ width: 8, height: 8, borderRadius: '50%', background: statusColor, margin: '0 auto 4px' }} />
                      <div style={{ fontSize: 10, color: '#888899' }}>
                        {post.publishedAt ? formatDate(post.publishedAt).split(',')[0] : '—'}
                      </div>
                    </div>

                    {/* Text preview */}
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div style={s.postText}>
                        {displayText.substring(0, 120)}{displayText.length > 120 ? '…' : ''}
                      </div>
                      <div style={s.postMeta}>
                        {post.publishedAt ? formatDate(post.publishedAt) : post.scheduledAt ? `Scheduled ${formatDate(post.scheduledAt)}` : formatDate(post.createdAt)}
                        {' · '}
                        <span style={{ color: statusColor }}>
                          {post.status === 'PUBLISHED'
                            ? (draftsOnly
                              ? 'Draft saved to WordPress'
                              : youtubeFailed
                                ? 'YouTube upload failed'
                                : facebookAnyFailed
                                  ? 'Facebook Reel processing failed'
                                  : facebookAllProcessing
                                    ? 'Uploaded to Facebook (processing)'
                                    : tiktokAnyFailed
                                      ? 'TikTok post failed'
                                      : tiktokAllInbox
                                        ? 'Uploaded to TikTok — awaiting creator action'
                                        : tiktokAllProcessing
                                          ? 'Uploaded to TikTok (processing)'
                                    : youtubeOnly && !youtubeAllPublic
                                  ? `Uploaded to YouTube${youtubeAllProcessing ? ' (processing)' : ''}`
                                  : `Published to ${successCount}`)
                            : post.status === 'PARTIAL' ? `${successCount}/${totalCount} succeeded` : post.status === 'FAILED' ? 'Failed' : post.status.toLowerCase()}
                        </span>
                        {post.mediaUrls.length > 0 && ` · ${post.mediaUrls.length} media`}
                      </div>
                      {(post.status === 'FAILED' || post.status === 'PARTIAL') && classifyRetryable(post.targets, post.updatedAt).retryable.length > 0 && (
                        <button
                          onClick={(e) => { e.stopPropagation(); retryPost(post) }}
                          disabled={retrying === post.id}
                          style={{ marginTop: 6, fontSize: 11, padding: '4px 10px', borderRadius: 6, border: '1px solid #dcdce6', background: '#fff', color: '#33334d', cursor: 'pointer' }}
                        >
                          {retrying === post.id ? 'Retrying…' : 'Retry failed destinations'}
                        </button>
                      )}
                      <a
                        href={`/compose?${post.status === 'DRAFT' ? 'draft' : 'duplicate'}=${post.id}${brandQuery ? `&brand=${encodeURIComponent(brandQuery)}` : ''}`}
                        onClick={(e) => e.stopPropagation()}
                        style={{ display: 'inline-block', marginTop: 6, marginLeft: 6, fontSize: 11, padding: '4px 10px', borderRadius: 6, border: '1px solid #dcdce6', background: '#fff', color: '#33334d', textDecoration: 'none' }}
                      >
                        {post.status === 'DRAFT' ? 'Edit draft' : 'Duplicate'}
                      </a>
                      {post.status === 'DRAFT' && (
                        <button
                          onClick={(e) => { e.stopPropagation(); deleteDraft(post.id) }}
                          disabled={retrying === post.id}
                          style={{ marginTop: 6, marginLeft: 6, fontSize: 11, padding: '4px 10px', borderRadius: 6, border: '1px solid #f0c9c9', background: '#fff', color: '#c33', cursor: 'pointer' }}
                        >
                          {retrying === post.id ? 'Deleting…' : 'Delete draft'}
                        </button>
                      )}
                      {retryMsg && <div style={{ fontSize: 11, color: '#666680', marginTop: 4 }}>{retryMsg}</div>}
                    </div>

                    {/* Platform icons summary */}
                    <div style={{ display: 'flex', gap: 3, flexShrink: 0, alignItems: 'center' }}>
                      {[...new Set(post.targets.map(t => t.socialAccount.platform))].slice(0, 6).map(pid => {
                        const p = PLATFORMS[pid as keyof typeof PLATFORMS]
                        if (!p) return null
                        return (
                          <div key={pid} style={{ width: 22, height: 22, borderRadius: 5, background: p.color + '22', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 9, fontWeight: 700, color: p.color }}>
                            {p.icon}
                          </div>
                        )
                      })}
                      <span style={{ fontSize: 10, color: '#888899', marginLeft: 4 }}>{isExpanded ? '▲' : '▼'}</span>
                    </div>
                  </div>

                  {/* Expanded detail */}
                  {isExpanded && (
                    <div style={s.expanded}>
                      {/* Full text */}
                      <div style={s.fullText}>{displayText}</div>

                      {/* Media */}
                      {post.mediaUrls.length > 0 && (
                        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 14 }}>
                          {post.mediaUrls.map((url, i) => (
                            <img key={i} src={url} alt="" style={{ height: 80, width: 80, objectFit: 'cover', borderRadius: 6 }} />
                          ))}
                        </div>
                      )}

                      {/* Per-target breakdown */}
                      <div style={s.targetGrid}>
                        {post.targets.map(target => {
                          const p = PLATFORMS[target.socialAccount.platform as keyof typeof PLATFORMS]
                          const isSuccess = target.status === 'SUCCESS'
                          const providerLink = target.externalUrl || publicationLink(target.socialAccount.platform, target.externalPostId, target.socialAccount.handle)
                          const instagramLink = target.socialAccount.platform === 'INSTAGRAM' && isInstagramMediaId(target.externalPostId)
                            ? `/api/posts/${encodeURIComponent(post.id)}/publication?target=${encodeURIComponent(target.id)}`
                            : null
                          const externalUrl = isSuccess ? providerLink ?? instagramLink : null
                          const isFailed = target.status === 'FAILED'
                          const uncertain = isTargetUncertain(target)
                          return (
                            <div key={target.id} style={{ ...s.targetRow, borderColor: isFailed ? 'rgba(217,64,64,0.18)' : isSuccess ? 'rgba(26,158,101,0.14)' : 'rgba(0,0,0,0.07)' }}>
                              <div style={{ width: 24, height: 24, borderRadius: 6, background: p ? p.color + '22' : '#ededf2', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 10, fontWeight: 700, color: p?.color || '#888', flexShrink: 0 }}>
                                {p?.icon || '?'}
                              </div>
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ fontSize: 12, color: '#2a2a3e', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                  {target.socialAccount.name}
                                </div>
                                {isFailed && (uncertain || target.errorMessage) && (
                                  uncertain ? (
                                    <div style={{ fontSize: 11, color: '#b26a00', marginTop: 2 }}>
                                      Needs verification{target.errorMessage && ` · ${uncertainDisplayMessage(target.errorMessage)}`}
                                    </div>
                                  ) : (
                                    <div style={{ fontSize: 11, color: '#d94040', marginTop: 2 }}>{target.errorMessage}</div>
                                  )
                                )}
                                {externalUrl ? (
                                  <a href={externalUrl} target="_blank" rel="noopener noreferrer" style={{ fontSize: 11 }}>
                                    {target.socialAccount.platform === 'WORDPRESS' ? 'View article'
                                      : target.socialAccount.platform === 'YOUTUBE' ? 'View video'
                                        : target.socialAccount.platform === 'FACEBOOK' && String(externalUrl).includes('/reel/') ? 'View Reel'
                                          : target.socialAccount.platform === 'TIKTOK' ? 'View TikTok'
                                            : target.socialAccount.platform === 'THREADS' ? 'View Threads Post'
                                              : target.socialAccount.platform === 'BLUESKY' ? 'View Bluesky Post'
                                                : 'View publication'}
                                  </a>
                                ) : isSuccess && target.externalPostId && (
                                  <div style={{ fontSize: 11, color: '#888899', marginTop: 2 }}>Publication ID {target.externalPostId}</div>
                                )}
                              </div>
                              <div style={{ flexShrink: 0 }}>
                                {isSuccess && target.socialAccount.platform === 'WORDPRESS' && target.articleStatus === 'draft' && (
                                  <span style={{ fontSize: 11, color: '#b26a00', background: 'rgba(196,125,0,0.10)', padding: '2px 7px', borderRadius: 4 }}>Draft</span>
                                )}
                                {isSuccess && target.socialAccount.platform === 'YOUTUBE' && (
                                  <span style={{
                                    fontSize: 11,
                                    padding: '2px 7px',
                                    borderRadius: 4,
                                    color: target.externalStatus === 'public' ? '#1a9e65'
                                      : target.externalStatus === 'failed' ? '#d94040'
                                        : target.externalStatus === 'processing' ? '#b26a00' : '#555570',
                                    background: target.externalStatus === 'public' ? 'rgba(26,158,101,0.08)'
                                      : target.externalStatus === 'failed' ? 'rgba(217,64,64,0.08)'
                                        : target.externalStatus === 'processing' ? 'rgba(196,125,0,0.10)' : 'rgba(0,0,0,0.05)',
                                  }}>
                                    {target.externalStatus === 'public' ? '✓ Public'
                                      : target.externalStatus === 'unlisted' ? 'Unlisted'
                                        : target.externalStatus === 'private' ? 'Private'
                                          : target.externalStatus === 'failed' ? 'Failed'
                                            : 'Processing'}
                                  </span>
                                )}
                                {isSuccess && target.socialAccount.platform === 'FACEBOOK' && target.externalStatus && (
                                  <span style={{
                                    fontSize: 11,
                                    padding: '2px 7px',
                                    borderRadius: 4,
                                    color: target.externalStatus === 'processing' ? '#b26a00' : target.externalStatus === 'failed' ? '#d94040' : '#1a9e65',
                                    background: target.externalStatus === 'processing' ? 'rgba(196,125,0,0.10)' : target.externalStatus === 'failed' ? 'rgba(217,64,64,0.08)' : 'rgba(26,158,101,0.08)',
                                  }}>
                                    {target.externalStatus === 'processing' ? 'Processing' : target.externalStatus === 'failed' ? 'Failed' : '✓ Published'}
                                  </span>
                                )}
                                {isSuccess && target.socialAccount.platform === 'TIKTOK' && (
                                  <span style={{
                                    fontSize: 11,
                                    padding: '2px 7px',
                                    borderRadius: 4,
                                    color: target.externalStatus === 'inbox' ? '#b26a00' : target.externalStatus === 'processing' ? '#b26a00' : target.externalStatus === 'failed' ? '#d94040' : '#1a9e65',
                                    background: target.externalStatus === 'inbox' ? 'rgba(196,125,0,0.10)' : target.externalStatus === 'processing' ? 'rgba(196,125,0,0.10)' : target.externalStatus === 'failed' ? 'rgba(217,64,64,0.08)' : 'rgba(26,158,101,0.08)',
                                  }}>
                                    {target.externalStatus === 'inbox' ? 'Awaiting creator action' : target.externalStatus === 'processing' ? 'Processing' : target.externalStatus === 'failed' ? 'Failed' : '✓ Published'}
                                  </span>
                                )}
                                {isSuccess && target.socialAccount.platform === 'TIKTOK' && target.externalStatus === 'inbox' && (
                                  <div style={{ fontSize: 11, color: '#b26a00', marginTop: 2 }}>Open TikTok → Inbox to finish this post.</div>
                                )}
                                {isSuccess && target.socialAccount.platform === 'TIKTOK' && target.externalStatus === 'published' && (
                                  <div style={{ fontSize: 10, color: '#888899', marginTop: 2 }}>
                                    TikTok visibility is chosen at publish; unaudited apps are limited to private viewing.
                                  </div>
                                )}
                                {isSuccess && target.socialAccount.platform !== 'WORDPRESS' && target.socialAccount.platform !== 'YOUTUBE' && target.socialAccount.platform !== 'TIKTOK' &&
                                  !(target.socialAccount.platform === 'FACEBOOK' && target.externalStatus) && (
                                  <span style={{ fontSize: 11, color: '#1a9e65', background: 'rgba(26,158,101,0.08)', padding: '2px 7px', borderRadius: 4 }}>✓ Published</span>
                                )}
                                {isFailed && target.socialAccount.platform === 'INSTAGRAM' && target.externalStatus === 'ready' && (
                                  <span style={{ fontSize: 11, color: '#1a9e65', background: 'rgba(26,158,101,0.08)', padding: '2px 7px', borderRadius: 4 }}>Ready — retry</span>
                                )}
                                {isFailed && target.externalStatus === 'processing' &&
                                  ['LINKEDIN', 'THREADS', 'BLUESKY', 'INSTAGRAM'].includes(target.socialAccount.platform) && (
                                  <span style={{ fontSize: 11, color: '#b26a00', background: 'rgba(196,125,0,0.10)', padding: '2px 7px', borderRadius: 4 }}>Processing — auto-retry</span>
                                )}
                                {isFailed && !(target.socialAccount.platform === 'INSTAGRAM' && target.externalStatus === 'ready') &&
                                  !(target.externalStatus === 'processing' && ['LINKEDIN', 'THREADS', 'BLUESKY', 'INSTAGRAM'].includes(target.socialAccount.platform)) && (
                                  <span style={{ fontSize: 11, color: '#d94040', background: 'rgba(217,64,64,0.08)', padding: '2px 7px', borderRadius: 4 }}>✕ Failed</span>
                                )}
                                {target.status === 'PENDING' && <span style={{ fontSize: 11, color: '#777790', background: 'rgba(0,0,0,0.05)', padding: '2px 7px', borderRadius: 4 }}>Pending</span>}
                              </div>
                            </div>
                          )
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )
            })}
          </div>

          {hasMore && (
            <button style={s.loadMore} onClick={loadMore} disabled={loading}>
              {loading ? 'Loading...' : 'Load more posts'}
            </button>
          )}
        </>
      )}
    </div>
  )
}

const s: Record<string, React.CSSProperties> = {
  page: { minHeight: '100vh', background: '#f5f5f8', maxWidth: 1100, margin: 0 },
  header: { display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap', marginBottom: 20 },
  h1: { fontSize: 22, fontWeight: 600, color: '#1a1a2e', margin: '0 0 4px' },
  sub: { fontSize: 13, color: '#777790', margin: 0 },
  btnPrimary: { padding: '8px 16px', background: '#7c6eff', border: 'none', borderRadius: 8, color: 'white', fontSize: 13, fontWeight: 500, cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap', flexShrink: 0, textDecoration: 'none' },
  filterRow: { display: 'flex', gap: 6, marginBottom: 20, flexWrap: 'wrap' },
  filterBtn: { padding: '6px 14px', background: '#f0f0f5', border: '1px solid rgba(0,0,0,0.09)', borderRadius: 20, color: '#777790', fontSize: 12, cursor: 'pointer', fontFamily: 'inherit' },
  filterBtnActive: { background: 'rgba(124,110,255,0.10)', border: '1px solid rgba(124,110,255,0.35)', color: '#7c6eff' },
  card: { background: '#ffffff', border: '1px solid rgba(0,0,0,0.08)', borderRadius: 12, overflow: 'hidden' },
  cardTop: { display: 'flex', alignItems: 'center', gap: 14, padding: '14px 16px', cursor: 'pointer' },
  postText: { fontSize: 13, color: '#2a2a3e', lineHeight: 1.5, marginBottom: 4, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  postMeta: { fontSize: 11, color: '#888899' },
  expanded: { padding: '0 16px 16px', borderTop: '1px solid rgba(0,0,0,0.06)' },
  fullText: { fontSize: 13, color: '#555570', lineHeight: 1.7, whiteSpace: 'pre-wrap', wordBreak: 'break-word', padding: '14px 0', marginBottom: 10 },
  targetGrid: { display: 'flex', flexDirection: 'column', gap: 6 },
  targetRow: { display: 'flex', alignItems: 'center', gap: 10, padding: '8px 12px', borderRadius: 8, background: '#f5f5f8', border: '1px solid' },
  loadMore: { width: '100%', marginTop: 16, padding: '12px', background: '#ffffff', border: '1px solid rgba(0,0,0,0.09)', borderRadius: 10, color: '#555570', fontSize: 13, cursor: 'pointer', fontFamily: 'inherit' },
  emptyMsg: { color: '#777790', fontSize: 14, padding: 40, textAlign: 'center' },
  emptyCard: { textAlign: 'center', padding: '60px 24px', background: '#ffffff', border: '1px solid rgba(0,0,0,0.07)', borderRadius: 16, marginTop: 20 },
  emptyIcon: { fontSize: 32, marginBottom: 12 },
  emptyTitle: { fontSize: 16, fontWeight: 500, color: '#1a1a2e', margin: '0 0 6px' },
  emptySub: { fontSize: 13, color: '#777790', margin: 0 },
}
