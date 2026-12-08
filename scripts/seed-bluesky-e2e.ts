/**
 * Seeds the local dev user used by the Bluesky browser acceptance run.
 * Dev auth returns a synthetic `dev_<base64url(email)>` id without creating a
 * User row; provider connections need the FK.
 */
import { prisma } from '../lib/prisma'

const email = (process.env.E2E_BLUESKY_EMAIL || 'bluesky-e2e@example.test').trim().toLowerCase()
const id = `dev_${Buffer.from(email).toString('base64url').slice(0, 24)}`

async function main() {
  await prisma.user.upsert({
    where: { email },
    update: {},
    create: { id, email, name: email.split('@')[0] },
  })
  console.log(`seeded ${email} (${id})`)
}

main()
  .catch(error => { console.error(error); process.exitCode = 1 })
  .finally(() => prisma.$disconnect())
