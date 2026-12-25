'use client'

import { useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { signOut, useSession } from 'next-auth/react'
import { Icon, type NavIconName } from './icons'
import BrandSwitcher from './brand-ui/brand-switcher'
import { useBrand } from './brand-ui/brand-context'

const navItems: Array<{ href: string; label: string; icon: NavIconName; portfolio?: boolean }> = [
  { href: '/compose', label: 'Compose', icon: 'compose' },
  { href: '/calendar', label: 'Calendar', icon: 'calendar' },
  { href: '/queue', label: 'Queue', icon: 'queue' },
  { href: '/history', label: 'History', icon: 'history' },
  { href: '/analytics', label: 'Analytics', icon: 'analytics' },
  { href: '/accounts', label: 'Accounts', icon: 'accounts' },
  { href: '/brands', label: 'Brands', icon: 'brands', portfolio: true },
]

function isActive(pathname: string, href: string) {
  if (href === '/accounts') return pathname === '/accounts' || (pathname.startsWith('/accounts/') && !pathname.startsWith('/accounts/connect'))
  return pathname === href || pathname.startsWith(`${href}/`)
}

function useScopedHref() {
  const { selectedBrandKey, isAllBrands } = useBrand()
  return (href: string) => {
    if (isAllBrands || !selectedBrandKey || selectedBrandKey === 'all') return href
    if (href === '/brands') return href
    return `${href}?brand=${encodeURIComponent(selectedBrandKey)}`
  }
}

function NavLinks({ mobile, onNavigate }: { mobile?: boolean; onNavigate?: () => void }) {
  const pathname = usePathname()
  const scopedHref = useScopedHref()
  const workspace = navItems.filter(item => !item.portfolio)
  const portfolio = navItems.filter(item => item.portfolio)
  const renderItem = (item: typeof navItems[number]) => {
    const active = isActive(pathname, item.href)
    return (
      <Link
        key={item.href}
        href={scopedHref(item.href)}
        title={item.label}
        aria-current={active ? 'page' : undefined}
        onClick={() => mobile && onNavigate?.()}
        className={`sidebar-link${active ? ' active' : ''}`}
      >
        <span className="sidebar-icon"><Icon name={item.icon} size={19} /></span>
        <span className="nav-label">{item.label}</span>
      </Link>
    )
  }
  return (
    <>
      <div className="sidebar-section-label">Workspace</div>
      {workspace.map(renderItem)}
      <div className="sidebar-section-label">Portfolio</div>
      {portfolio.map(renderItem)}
    </>
  )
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
        <BrandSwitcher compact />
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
            <BrandSwitcher />
            {isReviewer && (
              <div className="sidebar-reviewer">
                <strong>LinkedIn API Review</strong>
                <span>Demonstration workspace</span>
              </div>
            )}
            <div className="sidebar-nav"><NavLinks mobile onNavigate={() => setDrawerOpen(false)} /></div>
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

        <BrandSwitcher />

        {isReviewer && (
          <div className="sidebar-reviewer">
            <strong>LinkedIn API Review</strong>
            <span>Demonstration workspace</span>
          </div>
        )}

        <nav className="sidebar-nav" aria-label="Primary navigation">
          <NavLinks />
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
