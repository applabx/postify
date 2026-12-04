import type { NextAuthOptions, Session, User } from 'next-auth'
import type { JWT } from 'next-auth/jwt'
import CredentialsProvider from 'next-auth/providers/credentials'
import { PrismaAdapter } from '@next-auth/prisma-adapter'
import { prisma } from './prisma'
import bcrypt from 'bcryptjs'
import Redis from 'ioredis'
import { getClientIp } from './client-ip'
import { isLocked, nextLockoutState, shouldResetAttempts } from './login-lockout'

// ─── Redis client (lazy singleton — shared across all workers) ────────────────

let _redis: Redis | null = null

function getRedis(): Redis | null {
  if (_redis) return _redis
  try {
    _redis = new Redis(process.env.REDIS_URL || 'redis://localhost:6379', {
      lazyConnect: true,
      maxRetriesPerRequest: 1,
      enableOfflineQueue: false,
    })
    _redis.on('error', () => {
      // Silently swallow — fallback to in-memory will protect the request
    })
  } catch {
    return null
  }
  return _redis
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Check if running locally (dev server or local docker) */
function isLocalRuntime(): boolean {
  const url = process.env.NEXTAUTH_URL || process.env.NEXT_PUBLIC_APP_URL || ''
  try {
    const host = new URL(url).hostname
    return host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0'
  } catch {
    return false
  }
}

/**
 * devAuthEnabled — evaluated at call time (not module-load time).
 * Dev auth accepts password "dev" for ANY email, so it must never be
 * reachable on a public deployment. In production builds it is allowed only
 * when explicitly enabled AND the app URL is a loopback host (local docker).
 * A stray ENABLE_DEV_AUTH=true on a public host is ignored.
 */
export function getDevAuthEnabled(): boolean {
  // Never on a public host, whatever NODE_ENV says (unset NODE_ENV included).
  if (!isLocalRuntime()) return false
  if (process.env.NODE_ENV === 'production') return process.env.ENABLE_DEV_AUTH === 'true'
  return true
}

/**
 * usePrismaAdapter — evaluated at call time.
 * Only use the DB adapter when NOT local and explicitly opted in.
 */
function getUsePrismaAdapter(): boolean {
  return (
    !isLocalRuntime() &&
    (process.env.NODE_ENV === 'production' ||
      process.env.AUTH_USE_PRISMA_ADAPTER === 'true')
  )
}

// ─── Redis-backed rate limiter (with in-memory fallback) ──────────────────────

interface RateLimitEntry {
  count: number
  resetAt: number
}

const rateLimitMap = new Map<string, RateLimitEntry>()

const RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000 // 15 minutes
const MAX_ATTEMPTS_PER_WINDOW = 20

// Synchronous in-memory check (fallback only — not shared across workers)
export function checkRateLimit(
  key: string,
  max: number = MAX_ATTEMPTS_PER_WINDOW
): { allowed: boolean } {
  const now = Date.now()
  const entry = rateLimitMap.get(key)

  if (!entry || now > entry.resetAt) {
    rateLimitMap.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS })
    return { allowed: true }
  }

  if (entry.count >= max) {
    return { allowed: false }
  }

  entry.count++
  return { allowed: true }
}

// Async — uses Redis when available (global across all workers), falls back to in-memory
export async function checkRateLimitAsync(
  key: string,
  max: number = MAX_ATTEMPTS_PER_WINDOW
): Promise<{ allowed: boolean }> {
  const redis = getRedis()

  if (redis) {
    try {
      const rlKey = `ratelimit:${key}`
      const pipeline = redis.pipeline()
      pipeline.incr(rlKey)
      pipeline.pttl(rlKey)
      const results = await pipeline.exec()

      if (results && results.length >= 2) {
        const count = results[0][1]
        const ttl = results[1][1]

        // On cold start the Redis connection may not be established yet
        // (lazyConnect + enableOfflineQueue:false causes pipeline commands
        // to be rejected with undefined results). A non-numeric result
        // means the counter was not incremented, NOT that the user hit the
        // limit — fall through to the in-memory limiter instead of
        // evaluating `undefined <= MAX_ATTEMPTS` (which is always false).
        if (typeof count !== 'number' || typeof ttl !== 'number') {
          return checkRateLimit(key, max)
        }

        // Set expiry on first request in this window
        if (ttl === -1) {
          await redis.pexpire(rlKey, RATE_LIMIT_WINDOW_MS)
        }

        return { allowed: count <= max }
      }
    } catch {
      // Redis unavailable — fall through to in-memory
    }
  }

  // In-memory fallback
  return checkRateLimit(key, max)
}

/** Canonical form of a login email: trimmed and lowercased. */
export function normalizeLoginEmail(value: string): string {
  return value.trim().toLowerCase()
}

export async function clearRateLimit(key: string): Promise<void> {
  const redis = getRedis()
  if (redis) {
    try {
      await redis.del(`ratelimit:${key}`)
      return
    } catch {
      // Redis unavailable — fall through
    }
  }
  rateLimitMap.delete(key)
}

// ─── Auth options ─────────────────────────────────────────────────────────────

export const authOptions: NextAuthOptions = {
  secret: process.env.NEXTAUTH_SECRET,
  session: { strategy: 'jwt' },
  pages: {
    signIn: '/login',
    error: '/login',
    verifyRequest: '/login',
  },
  providers: [
    CredentialsProvider({
      name: 'credentials',
      credentials: {
        email: { label: 'Email', type: 'email' },
        password: { label: 'Password', type: 'password' },
      },
      async authorize(credentials, req) {
        if (!credentials?.email || !credentials?.password) return null

        // ── Rate limit: per IP, per account, per IP+account ──────────────────
        // The client IP is resolved through the trusted-proxy policy
        // (lib/client-ip.ts) instead of blindly trusting X-Forwarded-For, so
        // an attacker cannot rotate spoofed headers to dodge the limiter.
        const creds = credentials as { email: string; password: string }
        // NextAuth v4 hands the request headers to authorize() as the second
        // argument. Reading them from `credentials` (as the previous version
        // did) always yielded an empty object, so every production login was
        // bucketed under "unknown". Accept both shapes for safety.
        const rawHeaders = ((req?.headers ??
          (credentials as unknown as { request?: { headers?: Record<string, string | string[]> } })
            .request?.headers ??
          {}) as Record<string, string | string[] | undefined>)
        const ip = getClientIp({
          get: (name) => {
            const value = rawHeaders[name] ?? rawHeaders[name.toLowerCase()]
            if (Array.isArray(value)) return value.join(', ')
            return value ?? null
          },
        })
        const emailKey = normalizeLoginEmail(String(creds.email))
        const rlKeys = [
          { key: `login-pair:${ip}:${emailKey}`, max: 20, bucket: 'pair' },
          { key: `login-ip:${ip}`, max: 60, bucket: 'ip' },
          { key: `login-email:${emailKey}`, max: 30, bucket: 'email' },
        ]
        for (const limiter of rlKeys) {
          const { allowed } = await checkRateLimitAsync(limiter.key, limiter.max)
          if (!allowed) {
            console.warn(`[Auth] Rate limit exceeded (bucket=${limiter.bucket})`)
            throw new Error('Too many login attempts. Please try again in 15 minutes.')
          }
        }
        const clearLoginLimits = async () => {
          for (const limiter of rlKeys) await clearRateLimit(limiter.key)
        }

        // ── Dev-mode bypass ──────────────────────────────────────────────────
        const devAuthEnabled = getDevAuthEnabled()
        const usePrismaAdapter = getUsePrismaAdapter()

        if (devAuthEnabled && creds.password === 'dev') {
          await clearLoginLimits()
          // Dev mode: create/return user via DB (fast path for development)
          if (!usePrismaAdapter) {
            return {
              id: `dev_${Buffer.from(creds.email).toString('base64url').slice(0, 24)}`,
              email: creds.email,
              name: creds.email.split('@')[0],
            }
          }
          // usePrismaAdapter path — upsert user
          try {
            const user = await prisma.user.upsert({
              where: { email: creds.email },
              update: {},
              create: { email: creds.email, name: creds.email.split('@')[0] },
            })
            return { id: user.id, email: user.email, name: user.name }
          } catch (err: unknown) {
            console.warn(
              '[Auth] Dev upsert failed, using fallback:',
              (err as { message?: string })?.message
            )
            return {
              id: `dev_${Buffer.from(creds.email).toString('base64url').slice(0, 24)}`,
              email: creds.email,
              name: creds.email.split('@')[0],
            }
          }
        }

        // ── Real credentials auth (production) ────────────────────────────────
        try {
          // Normalise: the stored address is lowercase, so a differently-cased
          // or padded input must still resolve (otherwise the lookup misses and
          // the failure counter never moves — observed in production).
          const user = await prisma.user.findUnique({
            where: { email: emailKey },
          })

          if (!user || !user.passwordHash) {
            // No reset: clearing here would let an attacker probe unlimited
            // unknown addresses from one IP.
            return null
          }

          // Block login while account is locked
          if (isLocked(user.lockedUntil)) {
            const remaining = Math.ceil((user.lockedUntil!.getTime() - Date.now()) / 60000)
            console.warn(`[Auth] Login blocked — account locked (user ${user.id}), ${remaining}min remaining`)
            throw new Error('CredentialsSignin')
          }

          // Expired locks reset the counter: a lock can never be extended into
          // a permanent denial of service by further failed attempts.
          const previousAttempts = shouldResetAttempts(user.lockedUntil)
            ? 0
            : user.failedLoginAttempts

          const passwordMatch = await bcrypt.compare(creds.password, user.passwordHash)
          if (!passwordMatch) {
            const next = nextLockoutState(previousAttempts)
            await prisma.user.update({
              where: { id: user.id },
              data: {
                failedLoginAttempts: next.failedLoginAttempts,
                lockedUntil: next.lockedUntil,
              },
            })
            console.warn(
              `[Auth] Failed login for user ${user.id} (attempt ${next.failedLoginAttempts})`
            )
            return null
          }

          // Block unverified users — they must click the email link first
          if (!user.emailVerified) {
            await clearLoginLimits()
            console.warn(`[Auth] Login blocked — email not verified: ${creds.email}`)
            // Use CredentialsSignin so NextAuth preserves the error redirect
            // (NextAuth only passes through CredentialsSignin; all other thrown
            // errors get swallowed into a generic error=credentials redirect)
            throw new Error('CredentialsSignin')
          }

          // Success — reset failed attempts, clear rate limit
          await clearLoginLimits()
          if (previousAttempts > 0 || user.lockedUntil) {
            await prisma.user.update({
              where: { id: user.id },
              data: { failedLoginAttempts: 0, lockedUntil: null },
            })
          }

          return {
            id: user.id,
            email: user.email,
            name: user.name,
            role: user.role,
          }
        } catch (err: unknown) {
          console.error(
            '[Auth] Database error during authorize:',
            (err as { message?: string })?.message
          )
          return null
        }
      },
    }),
  ],
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  adapter: getUsePrismaAdapter() ? (PrismaAdapter(prisma) as any) : undefined,
  callbacks: {
    async jwt({ token, user }: { token: JWT; user?: User }) {
      if (user) {
        token.id = user.id
        // role travels in the JWT; read from the authorize payload
        // (NextAuth v4 User type is augmented to carry role)
        token.role = (user as { role?: string }).role ?? 'USER'
      }
      return token
    },
    async session({ session, token }: { session: Session; token: JWT }) {
      if (token && session.user) {
        session.user.id = token.id as string
        session.user.role = (token.role as string) ?? 'USER'
      }
      return session
    },
  },
}
