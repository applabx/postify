import { NextResponse } from 'next/server'
import { prisma } from '@/lib/prisma'
import { authorizeCron } from '@/lib/cron-auth'

/**
 * Read-only account inspection for operations (no hashes, no tokens).
 * Guarded by CRON_SECRET (Bearer, constant time). It never mutates data.
 */
export async function GET(req: Request) {
  const auth = authorizeCron({
    authorization: new Headers(req.headers).get('authorization'),
    expectedSecret: process.env.CRON_SECRET,
  })
  if (!auth.ok) return NextResponse.json({ error: 'Unauthorized' }, { status: auth.status ?? 401 })

  const email = new URL(req.url).searchParams.get('email')?.toLowerCase().trim()
  if (!email) return NextResponse.json({ error: 'email required' }, { status: 400 })

  const user = await prisma.user.findUnique({
    where: { email },
    select: {
      id: true, email: true, role: true, emailVerified: true, createdAt: true, updatedAt: true,
      failedLoginAttempts: true, lockedUntil: true, passwordHash: true,
      resetToken: true, resetTokenExpiry: true,
    },
  })
  if (!user) return NextResponse.json({ exists: false })

  const hash = user.passwordHash ?? ''
  return NextResponse.json({
    exists: true,
    id: user.id,
    role: user.role,
    emailVerified: !!user.emailVerified,
    emailVerifiedAt: user.emailVerified,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
    failedLoginAttempts: user.failedLoginAttempts,
    lockedUntil: user.lockedUntil,
    lockedNow: !!user.lockedUntil && user.lockedUntil.getTime() > Date.now(),
    passwordHashPresent: hash.length > 0,
    passwordHashFormat: hash.startsWith('$2') ? `bcrypt(${hash.slice(4, 6)})` : hash ? 'unknown' : 'none',
    resetTokenPresent: !!user.resetToken,
    resetTokenExpiry: user.resetTokenExpiry,
    socialAccounts: await prisma.socialAccount.count({ where: { userId: user.id } }),
    posts: await prisma.post.count({ where: { userId: user.id } }),
  })
}
