'use client'

import { usePathname } from 'next/navigation'
import SidebarNav from './sidebar-nav'

const AUTH_PATHS = ['/login', '/register', '/forgot-password', '/reset-password']

export default function AppFrame({ children }: { children: React.ReactNode }) {
  const pathname = usePathname()
  if (pathname.startsWith('/preview/')) return <>{children}</>
  const auth = AUTH_PATHS.some(path => pathname === path || pathname.startsWith(`${path}/`))
  return (
    <div className="app-shell">
      <SidebarNav />
      <main className={auth ? 'auth-main' : 'app-main'}>{children}</main>
    </div>
  )
}
