'use client'

import { PlatformIcon } from '../icons'
import styles from './brand-ui.module.css'
import type { BrandInventoryCandidate, BrandPortfolioBrand } from './types'

export const PLATFORM_ORDER = [
  'LINKEDIN', 'FACEBOOK', 'INSTAGRAM', 'THREADS', 'BLUESKY', 'TELEGRAM',
  'YOUTUBE', 'TIKTOK', 'PINTEREST', 'TUMBLR', 'TWITTER', 'WORDPRESS',
] as const

export const PLATFORM_META: Record<string, { name: string; color: string; tint: string }> = {
  LINKEDIN: { name: 'LinkedIn', color: '#0a66c2', tint: 'rgba(10,102,194,0.09)' },
  FACEBOOK: { name: 'Facebook', color: '#1877f2', tint: 'rgba(24,119,242,0.09)' },
  INSTAGRAM: { name: 'Instagram', color: '#d62976', tint: 'rgba(214,41,118,0.09)' },
  THREADS: { name: 'Threads', color: '#161616', tint: 'rgba(22,22,22,0.08)' },
  TWITTER: { name: 'X (Twitter)', color: '#111111', tint: 'rgba(17,17,17,0.08)' },
  BLUESKY: { name: 'Bluesky', color: '#1185fe', tint: 'rgba(17,133,254,0.09)' },
  TELEGRAM: { name: 'Telegram', color: '#229ed9', tint: 'rgba(34,158,217,0.09)' },
  YOUTUBE: { name: 'YouTube', color: '#e53935', tint: 'rgba(229,57,53,0.09)' },
  TIKTOK: { name: 'TikTok', color: '#111111', tint: 'rgba(17,17,17,0.08)' },
  PINTEREST: { name: 'Pinterest', color: '#e60023', tint: 'rgba(230,0,35,0.08)' },
  TUMBLR: { name: 'Tumblr', color: '#36465d', tint: 'rgba(54,70,93,0.09)' },
  WORDPRESS: { name: 'WordPress', color: '#21759b', tint: 'rgba(33,117,155,0.09)' },
}

export function platformMeta(platform: string) {
  return PLATFORM_META[platform] ?? { name: platform.charAt(0) + platform.slice(1).toLowerCase(), color: '#55556c', tint: 'rgba(85,85,108,0.08)' }
}

export type BadgeTone = 'good' | 'accent' | 'warn' | 'bad' | 'muted' | 'neutral'

export const STATUS_META: Record<string, { label: string; tone: BadgeTone }> = {
  operational: { label: 'Operational', tone: 'good' },
  awaiting_live: { label: 'Awaiting live acceptance', tone: 'accent' },
  connected: { label: 'Connected', tone: 'neutral' },
  expired: { label: 'Expired · Reconnect', tone: 'warn' },
  externally_blocked: { label: 'Externally blocked', tone: 'bad' },
  setup_required: { label: 'Setup required', tone: 'muted' },
  owner_action: { label: 'Owner action', tone: 'warn' },
  connect_available: { label: 'Ready to connect', tone: 'accent' },
  deferred: { label: 'Deferred · FREE_ONLY', tone: 'muted' },
  inactive: { label: 'Inactive', tone: 'muted' },
}

export function initials(name: string): string {
  const parts = name.replace(/[^A-Za-z0-9 ]/g, ' ').trim().split(/\s+/).filter(Boolean)
  if (!parts.length) return '?'
  return (parts[0][0] + (parts[1]?.[0] ?? '')).toUpperCase()
}

export function cleanWebsite(url: string | null | undefined): string {
  if (!url) return ''
  return url.replace(/^https?:\/\//, '').replace(/\/$/, '')
}

export function formatAccountHandle(platform: string, handle: string | null | undefined): string | null {
  if (!handle) return null
  if (handle.startsWith('@')) return handle
  if (platform === 'LINKEDIN') return `linkedin.com/company/${handle}`
  if (platform === 'BLUESKY') return handle
  if (platform === 'TUMBLR') return handle
  return handle
}

export function BrandLogo({ brand, size = 32 }: { brand: Pick<BrandPortfolioBrand, 'name' | 'logoUrl' | 'primaryColor'>; size?: number }) {
  const style = { width: size, height: size, borderRadius: Math.round(size * 0.27) }
  if (brand.logoUrl) {
    return (
      <span className={styles.brandLogo} style={style}>
        {/* eslint-disable-next-line @next/next/no-img-element -- original brand logo asset (local or secure remote URL) */}
        <img src={brand.logoUrl} alt="" />
      </span>
    )
  }
  return (
    <span
      className={styles.brandLogo}
      style={{ ...style, background: `${brand.primaryColor}16`, color: brand.primaryColor, fontSize: Math.round(size * 0.38) }}
      aria-hidden="true"
    >
      {initials(brand.name)}
    </span>
  )
}

export function StatusBadge({ status, label, count, small = false }: { status: string; label?: string; count?: number; small?: boolean }) {
  const meta = STATUS_META[status] ?? { label: status, tone: 'muted' as BadgeTone }
  return (
    <span className={`${styles.statusBadge} ${styles[`tone_${meta.tone}`]} ${small ? styles.statusBadgeSmall : ''}`}>
      <span className={styles.statusDot} />
      {label ?? meta.label}{typeof count === 'number' && count > 1 ? ` · ${count}` : ''}
    </span>
  )
}

export function PlatformBadge({ platform, size = 32 }: { platform: string; size?: number }) {
  const meta = platformMeta(platform)
  return (
    <span className={styles.platformBadge} style={{ background: meta.tint, color: meta.color, width: size, height: size }}>
      <PlatformIcon platform={platform} size={Math.round(size * 0.54)} />
    </span>
  )
}

export function candidateStatus(candidate: BrandInventoryCandidate): string {
  return candidate.connectionStatus || 'connect_available'
}

export function statusIconName(status: string): 'check' | 'alert' | 'lock' | 'refresh' | 'sparkles' {
  if (status === 'operational') return 'check'
  if (status === 'exited' || status === 'expired') return 'refresh'
  if (status === 'externally_blocked') return 'lock'
  if (status === 'awaiting_live') return 'sparkles'
  return 'alert'
}
