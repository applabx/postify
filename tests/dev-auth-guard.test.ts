import { test } from 'node:test'
import assert from 'node:assert/strict'
import { getDevAuthEnabled } from '../lib/auth'

// Dev auth accepts password "dev" for any email. It must be impossible to
// enable it on a public production deployment, whatever the env says.
function withEnv(env: Record<string, string | undefined>, fn: () => void) {
  const keys = ['NODE_ENV', 'ENABLE_DEV_AUTH', 'NEXTAUTH_URL', 'NEXT_PUBLIC_APP_URL']
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]))
  try {
    for (const k of keys) {
      if (env[k] === undefined) delete (process.env as Record<string, string | undefined>)[k]
      else (process.env as Record<string, string | undefined>)[k] = env[k]
    }
    fn()
  } finally {
    for (const k of keys) {
      if (saved[k] === undefined) delete (process.env as Record<string, string | undefined>)[k]
      else (process.env as Record<string, string | undefined>)[k] = saved[k]
    }
  }
}

test('dev auth is refused in production on a public host even when ENABLE_DEV_AUTH=true', () => {
  withEnv(
    { NODE_ENV: 'production', ENABLE_DEV_AUTH: 'true', NEXTAUTH_URL: 'https://postify.applabx.com', NEXT_PUBLIC_APP_URL: 'https://postify.applabx.com' },
    () => assert.equal(getDevAuthEnabled(), false),
  )
})

test('dev auth is off in production by default', () => {
  withEnv(
    { NODE_ENV: 'production', ENABLE_DEV_AUTH: undefined, NEXTAUTH_URL: 'http://localhost:3000', NEXT_PUBLIC_APP_URL: undefined },
    () => assert.equal(getDevAuthEnabled(), false),
  )
})

test('dev auth can be enabled for a production build on a loopback host (local docker)', () => {
  withEnv(
    { NODE_ENV: 'production', ENABLE_DEV_AUTH: 'true', NEXTAUTH_URL: 'http://localhost:3000', NEXT_PUBLIC_APP_URL: undefined },
    () => assert.equal(getDevAuthEnabled(), true),
  )
})

test('dev auth is refused on a public host when NODE_ENV is unset or development', () => {
  for (const NODE_ENV of [undefined, 'development']) {
    withEnv(
      { NODE_ENV, ENABLE_DEV_AUTH: 'true', NEXTAUTH_URL: 'https://postify.applabx.com', NEXT_PUBLIC_APP_URL: undefined },
      () => assert.equal(getDevAuthEnabled(), false),
    )
  }
})

test('dev auth is on in development', () => {
  withEnv(
    { NODE_ENV: 'development', ENABLE_DEV_AUTH: undefined, NEXTAUTH_URL: 'http://127.0.0.1:3150', NEXT_PUBLIC_APP_URL: undefined },
    () => assert.equal(getDevAuthEnabled(), true),
  )
})
