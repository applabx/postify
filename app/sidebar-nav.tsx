'use client'

import { useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { signOut, useSession } from 'next-auth/react'
import { Icon, type NavIconName } from './icons'

const navItems: Array<{ href: string; label: string; icon: NavIconName }> = [
  { href: '/compose', label: 'Compose', icon: 'compose' },
  { href: '/calendar', label: 'Calendar', icon: 'calendar' },
  { href: '/queue', label: 'Queue', icon: 'queue' },
  { href: '/history', label: 'History', icon: 'history' },
  { href: '/analytics', label: 'Analytics', icon: 'analytics' },
  { href: '/accounts', label: 'Accounts', icon: 'accounts' },
]

function isActive(pathname: string, href: string) {
  return pathname === href || pathname.startsWith(`${href}/`)
}

export default function SidebarNav() {
  const pathname = usePathname()
  const { data: session } = useSession()
  const [drawerOpen, setDrawerOpen] = useState(false)

  if (pathname === '/login' || pathname.startsWith('/api/auth') || pathname === '/register' || pathname === '/forgot-password' || pathname === '/reset-password') {
    return null
  }

  const isReviewer = session?.user?.role === 'REVIEWER'
  const userName = session?.user?.name || 'Account'
  const userEmail = session?.user?.email || ''
  const initials = (userName || userEmail || 'U').trim().charAt(0).toUpperCase()

  const nav = (mobile = false) => (
    <>
      {navItems.map(item => {
        const active = isActive(pathname, item.href)
        return (
          <Link
            key={item.href}
            href={item.href}
            title={item.label}
            aria-current={active ? 'page' : undefined}
            onClick={() => mobile && setDrawerOpen(false)}
            className={`sidebar-link${active ? ' active' : ''}`}
          >
            <span className="sidebar-icon"><Icon name={item.icon} size={19} /></span>
            <span className="nav-label">{item.label}</span>
          </Link>
        )
      })}
    </>
  )

  return (
    <>
      <div className="mobile-topbar">
        <button aria-label="Open navigation" onClick={() => setDrawerOpen(true)} className="icon-button">
          <Icon name="menu" size={21} />
        </button>
        <Link href="/compose" className="mobile-brand">
          <span className="brand-mark">P</span>
          <span>Postify</span>
        </Link>
      </div>

      {drawerOpen && (
        <>
          <div className="mobile-drawer-backdrop" onClick={() => setDrawerOpen(false)} />
          <nav className="mobile-drawer" aria-label="Mobile navigation">
            <div className="drawer-header">
              <Link href="/compose" className="mobile-brand" onClick={() => setDrawerOpen(false)}>
                <span className="brand-mark">P</span><span>Postify</span>
              </Link>
              <button aria-label="Close navigation" onClick={() => setDrawerOpen(false)} className="icon-button">
                <Icon name="close" size={20} />
              </button>
            </div>
            {isReviewer && (
              <div className="sidebar-reviewer">
                <strong>LinkedIn API Review</strong>
                <span>Demonstration workspace</span>
              </div>
            )}
            <div className="sidebar-nav">{nav(true)}</div>
            <div className="sidebar-footer">
              <Link href="/privacy" className="sidebar-link" onClick={() => setDrawerOpen(false)}>
                <span className="sidebar-icon"><Icon name="privacy" size={18} /></span>
                <span className="nav-label">Privacy Policy</span>
              </Link>
              <div className="sidebar-user">
                <span className="sidebar-avatar">{initials}</span>
                <span className="sidebar-user-text">
                  <strong title={userName}>{userName}</strong>
                  <span title={userEmail}>{userEmail}</span>
                </span>
              </div>
              <button onClick={() => signOut({ callbackUrl: '/login' })} className="sidebar-link sidebar-signout">
                <span className="sidebar-icon"><Icon name="signout" size={18} /></span>
                <span className="nav-label">Sign out</span>
              </button>
            </div>
          </nav>
        </>
      )}

      <aside className="app-sidebar">
        <Link href="/compose" className="sidebar-brand" title="Postify">
          <span className="brand-mark">P</span>
          <span className="sidebar-brand-text">Postify</span>
        </Link>

        {isReviewer && (
          <div className="sidebar-reviewer">
            <strong>LinkedIn API Review</strong>
            <span>Demonstration workspace</span>
          </div>
        )}

        <nav className="sidebar-nav" aria-label="Primary navigation">
          {nav()}
        </nav>

        <div className="sidebar-footer">
          <Link href="/privacy" className="sidebar-link" title="Privacy Policy">
            <span className="sidebar-icon"><Icon name="privacy" size={18} /></span>
            <span className="nav-label">Privacy Policy</span>
          </Link>
          {session?.user && (
            <div className="sidebar-user">
              <span className="sidebar-avatar">{initials}</span>
              <span className="sidebar-user-text">
                <strong title={userName}>{userName}</strong>
                <span title={userEmail}>{userEmail}</span>
              </span>
            </div>
          )}
          <button onClick={() => signOut({ callbackUrl: '/login' })} className="sidebar-link sidebar-signout" title="Sign out">
            <span className="sidebar-icon"><Icon name="signout" size={18} /></span>
            <span className="nav-label">Sign out</span>
          </button>
        </div>
      </aside>
    </>
  )
}
