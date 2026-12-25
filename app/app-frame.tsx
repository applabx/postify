'use client'

import { usePathname } from 'next/navigation'
import SidebarNav from './sidebar-nav'
import { BrandProvider } from './brand-ui/brand-context'

const AUTH_PATHS = ['/login', '/register', '/forgot-password', '/reset-password']

export default function AppFrame({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  const auth = AUTH_PATHS.some(path => pathname === path || pathname.startsWith(`${path}/`))
  if (auth) {
    return (
      <div className="app-shell">
        <SidebarNav />
        <main className="auth-main">{children}</main>
      </div>
    )
  }
  return (
    <BrandProvider>
      <div className="app-shell">
        <SidebarNav />
        <main className="app-main">{children}</main>
      </div>
    </BrandProvider>
  )
}
