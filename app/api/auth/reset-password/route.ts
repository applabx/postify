import { NextRequest, NextResponse } from 'next/server'
import bcrypt from 'bcryptjs'
import { prisma } from '@/lib/prisma'
import { reviewerResetBlocked } from '@/lib/authz'
import { rateLimitAsync } from '@/lib/rate-limit'
import { getClientIp } from '@/lib/client-ip'

const MIN_PASSWORD_LENGTH = 8

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const { token, password } = body

    if (!token) {
      return NextResponse.json({ error: 'Missing reset token' }, { status: 400 })
    }
    if (!password || password.length < MIN_PASSWORD_LENGTH) {
      return NextResponse.json(
        { error: `Password must be at least ${MIN_PASSWORD_LENGTH} characters` },
        { status: 400 }
      )
    }

    // Reset tokens are 256-bit, but cap attempts anyway so a stolen list of
    // hashes cannot be sprayed against this endpoint.
    const ip = getClientIp(req.headers)
    const limit = await rateLimitAsync(`reset-ip:${ip}`, { windowMs: 60 * 60_000, max: 10 })
    if (!limit.allowed) {
      return NextResponse.json(
        { error: 'Too many reset attempts. Please try again later.' },
        { status: 429 }
      )
    }

    // Find user by reset token
    const user = await prisma.user.findFirst({
      where: {
        resetToken: token,
        resetTokenExpiry: { gt: new Date() },
      },
    })

    if (!user) {
      return NextResponse.json(
        { error: 'Reset token is invalid or has expired. Please request a new one.' },
        { status: 400 }
      )
    }

    // Defense in depth: reviewer accounts can never reset via token.
    if (reviewerResetBlocked(user)) {
      console.warn(`[ResetPassword] Reset blocked for reviewer account: ${user.email}`)
      return NextResponse.json(
        { error: 'Reset token is invalid or has expired. Please request a new one.' },
        { status: 400 }
      )
    }

    // Hash new password
    const passwordHash = await bcrypt.hash(password, 12)

    await prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash,
        resetToken: null,
        resetTokenExpiry: null,
      },
    })

    return NextResponse.json({
      success: true,
      message: 'Password reset successful. You can now sign in.',
    })
  } catch (err: unknown) {
    console.error('[ResetPassword] Error:', (err as { message?: string })?.message)
    return NextResponse.json(
      { error: 'Something went wrong. Please try again.' },
      { status: 500 }
    )
  }
}
