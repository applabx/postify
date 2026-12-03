import { Prisma } from '@prisma/client'
import { prisma } from './prisma'

/**
 * Durable, owner-scoped submission idempotency.
 *
 * The client sends a stable key with each submit action. Two concurrent requests
 * with the same key create exactly one Post: the unique (userId, submissionKey)
 * index makes the second insert fail, and we return the existing row instead.
 */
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

  if (key) {
    const existing = await prisma.post.findFirst({
      where: { userId: input.userId, submissionKey: key },
      select: { id: true },
    })
    if (existing) return { post: existing, created: false }
  }

  try {
    const post = await prisma.post.create({
      data: {
        userId: input.userId,
        submissionKey: key,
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
        select: { id: true },
      })
      if (existing) return { post: existing, created: false }
    }
    throw err
  }
}
