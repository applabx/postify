export function blueskyAccessExpiry(accessJwt: string): Date | null {
  try {
    const payload = JSON.parse(Buffer.from(accessJwt.split('.')[1], 'base64url').toString('utf8'))
    const expiry = new Date(Number(payload.exp) * 1000)
    return typeof payload.exp === 'number' && Number.isFinite(expiry.getTime()) ? expiry : null
  } catch {
    return null
  }
}
