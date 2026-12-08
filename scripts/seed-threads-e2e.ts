/**
 * Seeds the local dev user that the Threads browser acceptance run signs in as.
 * Dev auth returns a synthetic `dev_<base64url(email)>` id without creating a
 * User row, and provider callbacks require the FK, so the acceptance run needs
 * the row to exist first.
 */
import { prisma } from '../lib/prisma'

const email = (process.env.E2E_THREADS_EMAIL || 'threads-e2e@example.test').trim().toLowerCase()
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
