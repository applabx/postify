/**
 * Publishing outcomes that are not safely retryable.
 *
 * Some failures are ambiguous: the provider may have accepted the post even
 * though we never received the identifier (timeout, 5xx, worker crash, DB
 * write failure after the API call). Retrying those can double-publish, so the
 * target is stored with an explicit machine-readable marker instead of a plain
 * error. The UI shows "needs verification" and automation never re-queues it.
 */

export const UNCERTAIN_PREFIX = '[UNCERTAIN]'
export const REAUTH_PREFIX = '[REAUTH_REQUIRED]'

/** Human-readable reason stored on the target, prefixed with the marker. */
export function markUncertain(reason: string): string {
  const trimmed = reason.trim() || 'provider outcome unknown'
  return `${UNCERTAIN_PREFIX} ${trimmed}`.slice(0, 900)
}

export function isUncertain(message: string | null | undefined): boolean {
  return typeof message === 'string' && message.startsWith(UNCERTAIN_PREFIX)
}

/** Strip the marker for display. */
export function uncertainDisplayMessage(message: string): string {
  return isUncertain(message) ? message.slice(UNCERTAIN_PREFIX.length).trim() : message
}

/**
 * A target in this state must not be retried automatically: the provider may
 * already have the post. Reconciliation/manual tools must verify first.
 */
export function isRetrySafe(target: { status: string; errorMessage?: string | null }): boolean {
  if (target.status === 'SUCCESS') return false
  return !isUncertain(target.errorMessage)
}

export interface RetryCandidate {
  id: string
  status: string
  errorMessage?: string | null
  socialAccount?: { isActive?: boolean } | null
}

export interface RetryClassification {
  retryable: string[]
  uncertain: string[]
  inactive: string[]
}

/**
 * Decide which failed targets may be retried. Uncertain outcomes are excluded
 * (the provider may already have the post) and so are accounts that need to be
 * reconnected. This is the single gate used by every retry path.
 */
export function classifyRetryable(targets: RetryCandidate[]): RetryClassification {
  const out: RetryClassification = { retryable: [], uncertain: [], inactive: [] }
  for (const t of targets) {
    if (t.status !== 'FAILED') continue
    if (isUncertain(t.errorMessage)) {
      out.uncertain.push(t.id)
      continue
    }
    if (t.socialAccount && t.socialAccount.isActive === false) {
      out.inactive.push(t.id)
      continue
    }
    out.retryable.push(t.id)
  }
  return out
}
