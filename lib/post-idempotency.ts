import { createHash } from 'crypto'
import { Prisma } from '@prisma/client'
import { prisma } from './prisma'

/**
 * Durable, owner-scoped submission idempotency.
 *
 * The client sends a stable key with each submit action. Two concurrent requests
 * with the same key create exactly one Post: the unique (userId, submissionKey)
 * index makes the second insert fail, and we return the existing row instead.
 */
export class SubmissionConflictError extends Error {
  constructor() {
    super('This submission key was already used with different content')
    this.name = 'SubmissionConflictError'
  }
}

function payloadHash(input: {
  text: string
  mediaUrls: string[]
  status: string
  scheduledAt: Date | null
  targets: Array<{ socialAccountId: string; content?: string | null }>
}): string {
  const canonical = JSON.stringify({
    text: input.text,
    media: input.mediaUrls,
    status: input.status,
    scheduledAt: input.scheduledAt ? input.scheduledAt.toISOString() : null,
    targets: [...input.targets]
      .map((t) => `${t.socialAccountId}:${(t.content ?? '').trim()}`)
      .sort(),
  })
  return createHash('sha256').update(canonical).digest('hex')
}

export async function createPostIdempotent(
  input: {
    userId: string
    submissionKey?: string | null
    text: string
    mediaUrls: string[]
    mediaTypes: string[]
    status: 'DRAFT' | 'SCHEDULED' | 'PUBLISHING'
    scheduledAt: Date | null
    targets: Array<{ socialAccountId: string; content?: string | null }>
  }
): Promise<{ post: { id: string }; created: boolean }> {
  const key = input.submissionKey?.trim() || null

  const hash = key ? payloadHash(input) : null

  if (key) {
    const existing = await prisma.post.findFirst({
      where: { userId: input.userId, submissionKey: key },
      select: { id: true, submissionHash: true },
    })
    if (existing) {
      if (existing.submissionHash && hash && existing.submissionHash !== hash) {
        throw new SubmissionConflictError()
      }
      return { post: { id: existing.id }, created: false }
    }
  }

  try {
    const post = await prisma.post.create({
      data: {
        userId: input.userId,
        submissionKey: key,
        submissionHash: hash,
        text: input.text,
        mediaUrls: input.mediaUrls,
        mediaTypes: input.mediaTypes,
        status: input.status,
        scheduledAt: input.scheduledAt,
        targets: {
          create: input.targets.map((t) => ({
            socialAccountId: t.socialAccountId,
            status: 'PENDING',
            content: t.content?.trim() ? t.content : null,
          })),
        },
      },
      select: { id: true },
    })
    return { post, created: true }
  } catch (err) {
    // Lost the race against a concurrent identical submission.
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002' && key) {
      const existing = await prisma.post.findFirst({
        where: { userId: input.userId, submissionKey: key },
        select: { id: true, submissionHash: true },
      })
      if (existing) {
        if (existing.submissionHash && hash && existing.submissionHash !== hash) {
          throw new SubmissionConflictError()
        }
        return { post: { id: existing.id }, created: false }
      }
    }
    throw err
  }
}
