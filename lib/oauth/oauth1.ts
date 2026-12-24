import { createHmac, randomBytes } from 'node:crypto'

/**
 * Minimal OAuth 1.0a HMAC-SHA1 header builder (RFC 5849) for Tumblr's
 * request-token and access-token endpoints. Each key/value must be
 * percent-encoded before the parameter string is built, and all parameters
 * (including oauth_* plus any body/query parameters) must be sorted.
 */

export function oauth1Encode(value: string): string {
  return encodeURIComponent(value).replace(/[!*'()]/g, ch =>
    `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  )
}

export function oauth1Signature(params: {
  method: string
  url: string
  consumerSecret: string
  tokenSecret?: string
  oauthParams: Record<string, string>
  extraParams?: Record<string, string>
}): { baseString: string; signature: string; header: string; params: Record<string, string> } {
  const all: Record<string, string> = {
    ...(params.extraParams ?? {}),
    ...params.oauthParams,
  }
  const normalized = Object.keys(all)
    .sort()
    .map(key => `${oauth1Encode(key)}=${oauth1Encode(all[key])}`)
    .join('&')
  const baseString = [
    params.method.toUpperCase(),
    oauth1Encode(params.url),
    oauth1Encode(normalized),
  ].join('&')
  const signingKey = `${oauth1Encode(params.consumerSecret)}&${oauth1Encode(params.tokenSecret ?? '')}`
  const signature = createHmac('sha1', signingKey).update(baseString).digest('base64')
  const signedParams: Record<string, string> = { ...all, oauth_signature: signature }
  const header = 'OAuth ' + Object.keys(signedParams)
    .sort()
    .map(key => `${oauth1Encode(key)}="${oauth1Encode(signedParams[key])}"`)
    .join(', ')
  return { baseString, signature, header, params: signedParams }
}

export function buildOAuth1Header(input: {
  method: string
  url: string
  consumerKey: string
  consumerSecret: string
  token?: string
  tokenSecret?: string
  extraParams?: Record<string, string>
  nonce?: string
  timestamp?: string
}): string {
  const oauthParams: Record<string, string> = {
    oauth_consumer_key: input.consumerKey,
    oauth_nonce: input.nonce ?? randomBytes(16).toString('hex'),
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: input.timestamp ?? Math.floor(Date.now() / 1000).toString(),
    oauth_version: '1.0',
    ...(input.token ? { oauth_token: input.token } : {}),
  }
  return oauth1Signature({
    method: input.method,
    url: input.url,
    consumerSecret: input.consumerSecret,
    tokenSecret: input.tokenSecret,
    oauthParams,
    extraParams: input.extraParams,
  }).header
}
