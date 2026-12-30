/**
 * Refuses destructive integration tests against non-local databases.
 *
 * `scripts/check-dev-env.cjs` protects `npm test`/`npm run dev`, but direct
 * invocations such as `npx tsx --test tests/foo.test.ts` bypass npm scripts.
 * This guard runs whenever the Prisma client is created inside the Node test
 * runner and fails closed on remote hosts (including production) unless the
 * caller explicitly sets POSTIFY_ALLOW_REMOTE_TEST_DB=1 for an isolated
 * remote test fixture.
 */

const LOCAL_DATABASE_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '::1',
  '[::1]',
  'postgres',
  'db',
])

export function isTestRuntime(
  env: Record<string, string | undefined> = process.env,
  argv: string[] = process.argv,
): boolean {
  if (env.NODE_TEST_CONTEXT) return true
  if (argv.some(arg => arg === '--test' || arg.startsWith('--test-'))) return true
  return env.POSTIFY_TESTING === '1'
}

function databaseHost(value: string): string | null {
  try {
    const parsed = new URL(value)
    if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) return null
    return parsed.hostname
  } catch {
    return null
  }
}

export function assertSafeTestDatabase(
  env: Record<string, string | undefined> = process.env,
  argv: string[] = process.argv,
): void {
  if (!isTestRuntime(env, argv)) return
  if (env.POSTIFY_ALLOW_REMOTE_TEST_DB === '1') return

  for (const key of ['TEST_DATABASE_URL', 'DATABASE_URL'] as const) {
    const value = env[key]?.trim()
    if (!value) continue
    const host = databaseHost(value)
    if (!host) {
      throw new Error(`${key} must be a valid postgres URL before running tests.`)
    }
    if (!LOCAL_DATABASE_HOSTS.has(host.toLowerCase())) {
      throw new Error(
        `Refusing to run tests against non-local ${key} host "${host}". ` +
        'Point TEST_DATABASE_URL/DATABASE_URL at a loopback test database, ' +
        'or set POSTIFY_ALLOW_REMOTE_TEST_DB=1 only for an isolated remote test fixture. ' +
        'Never run tests against production.',
      )
    }
  }
}
