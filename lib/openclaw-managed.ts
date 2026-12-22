/**
 * Marker for posts created by the OpenClaw control plane through the internal
 * machine API. Those publications are owned by OpenClaw's approval ledger:
 * Postify's browser UI must not retry, reschedule or otherwise re-dispatch them.
 */
export const OPENCLAW_SUBMISSION_PREFIX = 'openclaw:'

export function openClawSubmissionKey(executionId: string): string {
  return `${OPENCLAW_SUBMISSION_PREFIX}${executionId}`
}

export function isOpenClawManagedSubmission(submissionKey: string | null | undefined): boolean {
  return typeof submissionKey === 'string' && submissionKey.startsWith(OPENCLAW_SUBMISSION_PREFIX)
}
