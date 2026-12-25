import type { CSSProperties, ReactNode } from 'react'

export type NavIconName =
  | 'compose' | 'calendar' | 'queue' | 'history' | 'analytics' | 'accounts'
  | 'brands' | 'privacy' | 'signout' | 'menu' | 'close' | 'plus' | 'check' | 'alert'
  | 'chevron' | 'chevronRight' | 'link' | 'save' | 'search' | 'settings' | 'more'
  | 'grid' | 'list' | 'refresh' | 'external' | 'archive' | 'lock' | 'shield'
  | 'upload' | 'info' | 'building' | 'sparkles' | 'star' | 'grip' | 'arrowUp' | 'arrowDown'

const paths: Record<string, ReactNode> = {
  compose: <><path d="M4 20h4l10.5-10.5a2.1 2.1 0 0 0-3-3L5 17v3Z" /><path d="m13.5 6.5 3 3" /></>,
  calendar: <><rect x="3.5" y="5" width="17" height="16" rx="2.5" /><path d="M7.5 3.5v3M16.5 3.5v3M3.5 10h17" /><path d="M8 14h.01M12 14h.01M16 14h.01M8 17.5h.01M12 17.5h.01" /></>,
  queue: <><circle cx="12" cy="12" r="8.5" /><path d="M12 7.5V12l3 2" /></>,
  history: <><path d="M4 5.5v4h4" /><path d="M4.5 9.5A8.5 8.5 0 1 1 6 18" /><path d="M12 7.5V12l3 2" /></>,
  analytics: <><path d="M4 20V4" /><path d="M4 20h16" /><path d="M8 16v-4M12 16V8M16 16v-6" /></>,
  accounts: <><circle cx="9" cy="8" r="3" /><path d="M3.5 20c.5-3.4 2.6-5.5 5.5-5.5s5 2.1 5.5 5.5" /><path d="M16 5.5a3 3 0 0 1 0 5.8M17 14.7c2.1.6 3.4 2.4 3.8 5.3" /></>,
  privacy: <><rect x="5" y="10" width="14" height="10" rx="2" /><path d="M8.5 10V7.5a3.5 3.5 0 0 1 7 0V10" /></>,
  signout: <><path d="M14 5H6.5A1.5 1.5 0 0 0 5 6.5v11A1.5 1.5 0 0 0 6.5 19H14" /><path d="M10 12h10" /><path d="m17 8.5 3.5 3.5-3.5 3.5" /></>,
  menu: <><path d="M4 7h16M4 12h16M4 17h16" /></>,
  close: <><path d="m6 6 12 12M18 6 6 18" /></>,
  plus: <><path d="M12 5v14M5 12h14" /></>,
  check: <><path d="m5 12.5 4 4L19 7" /></>,
  alert: <><path d="M12 4 21 20H3L12 4Z" /><path d="M12 9v5M12 17h.01" /></>,
  chevron: <><path d="m8 10 4 4 4-4" /></>,
  link: <><path d="M10 14a4 4 0 0 0 5.7 0l2.8-2.8a4 4 0 0 0-5.7-5.7L11.5 6.8" /><path d="M14 10a4 4 0 0 0-5.7 0l-2.8 2.8a4 4 0 0 0 5.7 5.7l1.3-1.3" /></>,
  save: <><path d="M5 4h11l3 3v13H5V4Z" /><path d="M8 4v5h7V4M8 20v-6h8v6" /></>,
  brands: <><path d="M4 7.5 12 4l8 3.5-8 3.5-8-3.5Z" /><path d="m4 12 8 3.5 8-3.5" /><path d="m4 16.5 8 3.5 8-3.5" /></>,
  chevronRight: <><path d="m9.5 6.5 5.5 5.5-5.5 5.5" /></>,
  search: <><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" /></>,
  settings: <><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 .6 1.7 1.7 0 0 0-.4 1.1V21a2 2 0 1 1-4 0v-.09A1.7 1.7 0 0 0 8.6 19.4a1.7 1.7 0 0 0-1.87.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-.6-1 1.7 1.7 0 0 0-1.1-.4H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.6 8.6a1.7 1.7 0 0 0-.34-1.87l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-.6 1.7 1.7 0 0 0 .4-1.1V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 .6 1.51 1.7 1.7 0 0 0 1.87-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9c.14.36.36.7.6 1 .3.26.69.4 1.1.4H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51.6Z" /></>,
  more: <><circle cx="5" cy="12" r="1" fill="currentColor" stroke="none" /><circle cx="12" cy="12" r="1" fill="currentColor" stroke="none" /><circle cx="19" cy="12" r="1" fill="currentColor" stroke="none" /></>,
  grid: <><rect x="4" y="4" width="6.5" height="6.5" rx="1.5" /><rect x="13.5" y="4" width="6.5" height="6.5" rx="1.5" /><rect x="4" y="13.5" width="6.5" height="6.5" rx="1.5" /><rect x="13.5" y="13.5" width="6.5" height="6.5" rx="1.5" /></>,
  list: <><path d="M8 6h12M8 12h12M8 18h12" /><path d="M4 6h.01M4 12h.01M4 18h.01" /></>,
  refresh: <><path d="M20 11a8 8 0 0 0-14.9-3.5L4 9" /><path d="M4 5v4h4" /><path d="M4 13a8 8 0 0 0 14.9 3.5L20 15" /><path d="M20 19v-4h-4" /></>,
  external: <><path d="M14 5h5v5" /><path d="M19 5 10 14" /><path d="M9 7H6.5A1.5 1.5 0 0 0 5 8.5v9A1.5 1.5 0 0 0 6.5 19h9a1.5 1.5 0 0 0 1.5-1.5V15" /></>,
  archive: <><rect x="3.5" y="4.5" width="17" height="4" rx="1.2" /><path d="M5 8.5h14v10a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 18.5v-10Z" /><path d="M9.5 12.5h5" /></>,
  lock: <><rect x="5" y="10.5" width="14" height="9.5" rx="2" /><path d="M8.5 10.5V7.5a3.5 3.5 0 0 1 7 0v3" /></>,
  shield: <><path d="M12 3.5 19 6v5.2c0 4.4-2.9 7.6-7 9.3-4.1-1.7-7-4.9-7-9.3V6l7-2.5Z" /><path d="m9 12 2.1 2.1L15.2 10" /></>,
  upload: <><path d="M12 16V5" /><path d="m7.5 9.5 4.5-4.5 4.5 4.5" /><path d="M5 19h14" /></>,
  info: <><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5M12 7.8h.01" /></>,
  building: <><path d="M5 20V5.5A1.5 1.5 0 0 1 6.5 4h7A1.5 1.5 0 0 1 15 5.5V20" /><path d="M15 9h3.5A1.5 1.5 0 0 1 20 10.5V20" /><path d="M3.5 20h17M8.5 8h3M8.5 11.5h3M8.5 15h3" /></>,
  sparkles: <><path d="m12 4 1.4 3.6L17 9l-3.6 1.4L12 14l-1.4-3.6L7 9l3.6-1.4L12 4Z" /><path d="m18 14 .7 1.8 1.8.7-1.8.7L18 19l-.7-1.8-1.8-.7 1.8-.7L18 14Z" /><path d="m5 14 .6 1.5 1.5.6-1.5.6L5 18.2l-.6-1.5-1.5-.6 1.5-.6L5 14Z" /></>,
  star: <><path d="m12 3.8 2.5 5 5.5.8-4 3.9.9 5.5-4.9-2.6-4.9 2.6.9-5.5-4-3.9 5.5-.8L12 3.8Z" /></>,
  grip: <><circle cx="9" cy="6" r="1" fill="currentColor" stroke="none" /><circle cx="15" cy="6" r="1" fill="currentColor" stroke="none" /><circle cx="9" cy="12" r="1" fill="currentColor" stroke="none" /><circle cx="15" cy="12" r="1" fill="currentColor" stroke="none" /><circle cx="9" cy="18" r="1" fill="currentColor" stroke="none" /><circle cx="15" cy="18" r="1" fill="currentColor" stroke="none" /></>,
  arrowUp: <><path d="M12 19V5" /><path d="m6.5 10.5 5.5-5.5 5.5 5.5" /></>,
  arrowDown: <><path d="M12 5v14" /><path d="m6.5 13.5 5.5 5.5 5.5-5.5" /></>,
}

export function Icon({ name, size = 18, style }: { name: NavIconName; size?: number; style?: CSSProperties }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ display: 'block', flexShrink: 0, ...style }}
    >
      {paths[name]}
    </svg>
  )
}

type PlatformGlyph = 'in' | 'f' | 'ig' | 'threads' | 'x' | 'bluesky' | 'pinterest' | 'tumblr' | 'telegram' | 'youtube' | 'tiktok' | 'wordpress'

const platformGlyphs: Record<string, PlatformGlyph> = {
  LINKEDIN: 'in', FACEBOOK: 'f', INSTAGRAM: 'ig', THREADS: 'threads', TWITTER: 'x',
  BLUESKY: 'bluesky', PINTEREST: 'pinterest', TUMBLR: 'tumblr', TELEGRAM: 'telegram',
  YOUTUBE: 'youtube', TIKTOK: 'tiktok', WORDPRESS: 'wordpress',
}

function LetterGlyph({ text, size }: { text: string; size: number }) {
  return (
    <span
      aria-hidden="true"
      style={{
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        width: size, height: size, fontSize: Math.round(size * 0.56), fontWeight: 700,
        lineHeight: 1, letterSpacing: '-0.04em',
      }}
    >
      {text}
    </span>
  )
}

export function PlatformIcon({ platform, size = 18 }: { platform: string; size?: number }) {
  const glyph = platformGlyphs[platform] ?? 'link'
  if (['in', 'f', 'threads', 'pinterest', 'tumblr', 'wordpress'].includes(glyph)) {
    const text = glyph === 'in' ? 'in' : glyph === 'f' ? 'f' : glyph === 'threads' ? '@' : glyph === 'pinterest' ? 'P' : glyph === 'tumblr' ? 't' : 'W'
    return <LetterGlyph text={text} size={size} />
  }
  if (glyph === 'x') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style={{ display: 'block' }}>
        <path d="M17.7 3h3.1l-6.8 7.8L22 21h-6.2l-4.9-6.4L5.3 21H2.2l7.3-8.3L2 3h6.4l4.4 5.8L17.7 3Zm-1.1 16.2h1.7L7.5 4.7H5.7l10.9 14.5Z" />
      </svg>
    )
  }
  if (glyph === 'ig') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" aria-hidden="true" style={{ display: 'block' }}>
        <rect x="3.5" y="3.5" width="17" height="17" rx="4.5" />
        <circle cx="12" cy="12" r="4" />
        <circle cx="17.2" cy="6.8" r="1" fill="currentColor" stroke="none" />
      </svg>
    )
  }
  if (glyph === 'telegram') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style={{ display: 'block' }}>
        <path d="M21.3 4.6 2.9 11.7c-1 .4-1 1.6.1 1.9l4.5 1.3 1.7 5.2c.3.9 1.4 1.1 2 .4l2.4-2.4 4.6 3.4c.8.6 1.9.2 2.1-.8l3-14.5c.2-1-.8-1.8-1.7-1.4l-.3.1ZM8.3 14.1l8.9-5.7-7.2 6.8-.4 3.2-1.3-4.3Z" />
      </svg>
    )
  }
  if (glyph === 'youtube') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style={{ display: 'block' }}>
        <rect x="2.5" y="5.5" width="19" height="13" rx="3.5" />
        <path d="m10 9.2 5.2 2.8L10 14.8V9.2Z" fill="#fff" />
      </svg>
    )
  }
  if (glyph === 'tiktok') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style={{ display: 'block' }}>
        <path d="M14.2 3c.4 2.4 1.8 4 4.3 4.4v3.1c-1.7 0-3.2-.5-4.3-1.4v5.7a5.3 5.3 0 1 1-5.3-5.3c.3 0 .6 0 .9.1v3.2a2.2 2.2 0 1 0 1.5 2.1V3h2.9Z" />
      </svg>
    )
  }
  if (glyph === 'bluesky') {
    return (
      <svg width={size} height={size} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true" style={{ display: 'block' }}>
        <path d="M12 10.8C10.9 8.6 8.2 4.7 6 4.2 3.8 3.7 3.2 5 3.2 6.2c0 2.2 3.9 5.3 6.2 5.8-2.4.1-5.9.8-4.9 3.4.7 2.1 3.4 1.4 4.8.2.7-.6 1.2-1.4 1.5-2 .2-.5.4-.8.7-.8s.5.3.7.8c.3.6.8 1.4 1.5 2 1.4 1.2 4.1 1.9 4.8-.2 1-2.6-2.5-3.3-4.9-3.4 2.3-.5 6.2-3.6 6.2-5.8 0-1.2-.6-2.5-2.8-2-2.2.5-4.9 4.4-6 6.6Z" />
      </svg>
    )
  }
  return <Icon name="link" size={size} />
}
