/**
 * A failed attempt with a recorded dispatch timestamp may already exist on
 * the platform. A fenced failure with no timestamp is a confirmed rejection
 * or a preflight failure. Legacy failures without a fence need verification.
 */
export const UNCERTAIN_PREFIX = '[UNCERTAIN]'
export const REAUTH_PREFIX = '[REAUTH_REQUIRED]'

export function markUncertain(reason: string): string {
  return `${UNCERTAIN_PREFIX} ${reason.trim() || 'provider outcome unknown'}`.slice(0, 900)
}

export function isUncertain(message: string | null | undefined): boolean {
  return typeof message === 'string' && message.startsWith(UNCERTAIN_PREFIX)
}

export function uncertainDisplayMessage(message: string): string {
  return isUncertain(message) ? message.slice(UNCERTAIN_PREFIX.length).trim() : message
}

interface RetryState {
  status: string
  errorMessage?: string | null
  dispatchAttemptId?: string | null
  attemptStartedAt?: Date | string | null
  externalPostId?: string | null
}

export function isTargetUncertain(target: RetryState): boolean {
  return target.status === 'FAILED' && (
    Boolean(target.attemptStartedAt || target.externalPostId) ||
    !target.dispatchAttemptId ||
    isUncertain(target.errorMessage)
  )
}

export interface RetryCandidate extends RetryState {
  id: string
  socialAccount?: { isActive?: boolean; updatedAt?: Date | string | null } | null
}

export interface RetryClassification {
  retryable: string[]
  uncertain: string[]
  inactive: string[]
}

export function classifyRetryable(targets: RetryCandidate[], lastOutcomeAt?: Date | string): RetryClassification {
  const out: RetryClassification = { retryable: [], uncertain: [], inactive: [] }
  for (const target of targets) {
    if (target.status !== 'FAILED') continue
    if (isTargetUncertain(target)) {
      out.uncertain.push(target.id)
    } else if (target.socialAccount?.isActive === false || (
      target.errorMessage?.startsWith(REAUTH_PREFIX) &&
      !(lastOutcomeAt && target.socialAccount?.updatedAt && new Date(target.socialAccount.updatedAt) > new Date(lastOutcomeAt))
    )) {
      out.inactive.push(target.id)
    } else {
      out.retryable.push(target.id)
    }
  }
  return out
}
