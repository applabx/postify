/**
 * Account lockout policy.
 *
 * The previous implementation locked an account after 5 failed attempts and
 * then kept re-arming `lockedUntil` on every further attempt, so anyone who
 * knew an email address could lock the account out indefinitely (a login DoS).
 *
 * New policy:
 *  - below the threshold: no lock, attempts are counted;
 *  - at the threshold: a single bounded lock (15 min);
 *  - after the lock expires the counter is reset (see `shouldResetAttempts`),
 *    so a lock can never be extended or made permanent by repeated failures.
 *
 * Brute-force protection itself lives in the Redis rate limiter (per IP and
 * per email); the account lock is defence in depth, not the DoS lever.
 */

export const LOCKOUT_THRESHOLD = 10
export const LOCKOUT_DURATION_MS = 15 * 60 * 1000

export interface LockoutState {
  failedLoginAttempts: number
  lockedUntil: Date | null
}

export function nextLockoutState(
  previousAttempts: number,
  now: number = Date.now()
): LockoutState {
  const attempts = Math.max(0, previousAttempts) + 1
  if (attempts >= LOCKOUT_THRESHOLD) {
    return {
      failedLoginAttempts: LOCKOUT_THRESHOLD,
      lockedUntil: new Date(now + LOCKOUT_DURATION_MS),
    }
  }
  return { failedLoginAttempts: attempts, lockedUntil: null }
}

export function isLocked(lockedUntil: Date | null, now: number = Date.now()): boolean {
  return !!lockedUntil && lockedUntil.getTime() > now
}

/** True when an expired lock should clear the counter. */
export function shouldResetAttempts(lockedUntil: Date | null, now: number = Date.now()): boolean {
  return !!lockedUntil && lockedUntil.getTime() <= now
}
