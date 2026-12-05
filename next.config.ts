import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  output: 'standalone',
  env: {
    // Baked at build time. Coolify source builds set SOURCE_COMMIT in the build
    // environment, so the running bundle can be cross-checked against the
    // runtime SOURCE_COMMIT (a deploy event alone can point at newer code than
    // the clone that was actually built). Not a secret — /api/health is public.
    NEXT_PUBLIC_BUILD_SHA: process.env.SOURCE_COMMIT ?? '',
  },
  serverExternalPackages: ['bull'],
  images: {
    // The app never uses next/image; disabling the optimizer removes the public
    // /_next/image endpoint (unauthenticated RCE/SSRF advisories in Next <16.4.5).
    unoptimized: true,
    remotePatterns: [
      { protocol: 'https', hostname: 'res.cloudinary.com' },
      { protocol: 'https', hostname: 'media.licdn.com' },
      { protocol: 'https', hostname: '*.fbcdn.net' },
      { protocol: 'https', hostname: 'pbs.twimg.com' },
      { protocol: 'https', hostname: 'cdn.bsky.app' },
      { protocol: 'https', hostname: 'i.pinimg.com' },
      { protocol: 'https', hostname: '64.media.tumblr.com' },
    ],
  },
  async headers() {
    return [{
      source: '/(.*)',
      headers: [
        { key: 'X-Frame-Options', value: 'DENY' },
        { key: 'X-Content-Type-Options', value: 'nosniff' },
        { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
        {
          key: 'Content-Security-Policy',
          value: [
            "default-src 'self'",
            "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
            "style-src 'self' 'unsafe-inline'",
            "img-src 'self' data: blob: https:",
            "media-src 'self' blob: https:",
            "font-src 'self' data:",
            "connect-src 'self' https:",
            "frame-src 'none'",
            "object-src 'none'",
            "base-uri 'self'",
          ].join('; '),
        },
      ],
    }]
  },
  async redirects() {
    return [{ source: '/', destination: '/compose', permanent: false }]
  },
}

export default nextConfig
