import type { Metadata } from 'next'
import './globals.css'
import AppProviders from './app-providers'
import AppFrame from './app-frame'

export const metadata: Metadata = {
  title: 'Postify',
  description: 'Cross-post to all your social media platforms at once',
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body style={{ margin: 0, background: '#f5f5f8' }}>
        <AppProviders>
          <AppFrame>{children}</AppFrame>
        </AppProviders>
      </body>
    </html>
  )
}
