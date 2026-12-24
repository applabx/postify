import { createHash, createSign, randomBytes } from 'node:crypto'
import { prisma } from '../../prisma'
import { decryptSecret, encryptSecret } from '../../secrets'

export const GA4_READONLY_SCOPE = 'https://www.googleapis.com/auth/analytics.readonly'
export const GA4_REQUIRED_SCOPES = [GA4_READONLY_SCOPE]
export const GA4_QUOTA_NOTES = [
  'GA4 Data API standard property free quota: 200,000 core tokens per property per day, 40,000 per property per hour, 14,000 per project per property per hour, 10 concurrent requests per property.',
  'Standard properties allow up to 120 potentially thresholded requests per hour; GA4 may omit small rows when thresholding applies.',
  'No Google Cloud paid services, GA360, or paid data warehouse is enabled by this connector.',
]

export type Ga4AuthMode =
  | 'oauth_connection'
  | 'service_account_json'
  | 'service_account_fields'
  | 'oauth_refresh_token_env'
  | 'unconfigured'

export interface Ga4AuthStatus {
  configured: boolean
  mode: Ga4AuthMode
  credentialSource: string | null
  scopes: string[]
  missingScopes: string[]
  blockers: Array<{ code: string; message: string }>
  oauthConnectAvailable: boolean
  oauthClientConfigured: boolean
  serviceAccountConfigured: boolean
  refreshTokenEnvConfigured: boolean
  connectionStored: boolean
  connectionStatus: string | null
  connectionLastError: string | null
  redirectUri: string | null
  quotaNotes: string[]
  ownerAction: string
  notes: string[]
}

export interface Ga4ErrorInit {
  status?: number
  code: string
  retryable?: boolean
  retryAfterMs?: number
  details?: Record<string, unknown>
}

export class Ga4Error extends Error {
  readonly status: number
  readonly code: string
  readonly retryable: boolean
  readonly retryAfterMs?: number
  readonly details?: Record<string, unknown>
  constructor(message: string, init: Ga4ErrorInit) {
    super(message)
    this.name = 'Ga4Error'
    this.status = init.status ?? 500
    this.code = init.code
    this.retryable = init.retryable === true
    this.retryAfterMs = init.retryAfterMs
    this.details = init.details
  }
}

type Env = Record<string, string | undefined>

interface ServiceAccountCredential {
  clientEmail: string
  privateKey: string
  tokenUri: string
}

function sanitizeText(value: unknown, max = 300): string {
  return String(value ?? '')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[redacted]')
    .replace(/(refresh_token|access_token|client_secret|private_key)["'=:\s]+[^"',\s}]+/gi, '$1=[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

function envName(env: Env, names: string[]): string | null {
  for (const name of names) {
    if (env[name]?.trim()) return name
  }
  return null
}

function oauthClient(env: Env): { clientId: string; clientSecret: string; source: string } | null {
  const clientId = env.GA4_CLIENT_ID?.trim() || env.GOOGLE_CLIENT_ID?.trim()
  const clientSecret = env.GA4_CLIENT_SECRET?.trim() || env.GOOGLE_CLIENT_SECRET?.trim()
  if (!clientId || !clientSecret) return null
  return {
    clientId,
    clientSecret,
    source: env.GA4_CLIENT_ID?.trim() ? 'GA4_CLIENT_ID/GA4_CLIENT_SECRET' : 'GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET',
  }
}

function tokenOrigin(env: Env): string {
  return (env.GA4_TOKEN_ORIGIN || 'https://oauth2.googleapis.com/token').replace(/\/+$/, '')
}

function authOrigin(env: Env): string {
  return env.GA4_AUTH_ORIGIN || 'https://accounts.google.com/o/oauth2/v2/auth'
}

export function ga4RedirectUri(env: Env = process.env): string {
  const base = env.GA4_OAUTH_REDIRECT_BASE || env.APP_REDIRECT_BASE || env.NEXT_PUBLIC_APP_URL || 'http://localhost:3000'
  return `${String(base).replace(/\/+$/, '')}/api/oauth/ga4/callback`
}

export function parseServiceAccountJson(raw: string): ServiceAccountCredential | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    const clientEmail = typeof parsed.client_email === 'string' ? parsed.client_email.trim() : ''
    let privateKey = typeof parsed.private_key === 'string' ? parsed.private_key : ''
    if (!privateKey && typeof parsed.privateKey === 'string') privateKey = parsed.privateKey
    privateKey = privateKey.replace(/\\n/g, '\n').trim()
    if (!clientEmail || !privateKey || !privateKey.includes('BEGIN PRIVATE KEY')) return null
    return {
      clientEmail,
      privateKey,
      tokenUri: typeof parsed.token_uri === 'string' && parsed.token_uri.trim() ? parsed.token_uri.trim() : tokenOrigin(process.env),
    }
  } catch {
    return null
  }
}

function serviceAccountFromEnv(env: Env): { mode: 'service_account_json' | 'service_account_fields'; credential: ServiceAccountCredential | null; invalid: boolean } {
  if (env.GA4_SERVICE_ACCOUNT_JSON?.trim()) {
    const credential = parseServiceAccountJson(env.GA4_SERVICE_ACCOUNT_JSON)
    return { mode: 'service_account_json', credential, invalid: !credential }
  }
  const email = env.GA4_SERVICE_ACCOUNT_EMAIL?.trim()
  const key = env.GA4_SERVICE_ACCOUNT_PRIVATE_KEY?.trim()
  if (email && key) {
    const privateKey = key.replace(/\\n/g, '\n')
    if (!privateKey.includes('BEGIN PRIVATE KEY')) return { mode: 'service_account_fields', credential: null, invalid: true }
    return {
      mode: 'service_account_fields',
      credential: { clientEmail: email, privateKey, tokenUri: tokenOrigin(env) },
      invalid: false,
    }
  }
  return { mode: 'service_account_fields', credential: null, invalid: false }
}

export async function getGa4AuthStatus(
  ownerId: string | null,
  env: Env = process.env,
): Promise<Ga4AuthStatus> {
  const connection = ownerId
    ? await prisma.ga4Connection.findUnique({
        where: { ownerId },
        select: {
          status: true, scopes: true, refreshTokenEncrypted: true,
          lastErrorCode: true, lastErrorMessage: true,
        },
      }).catch(() => null)
    : null
  const oauth = oauthClient(env)
  const service = serviceAccountFromEnv(env)
  const refreshEnv = env.GA4_REFRESH_TOKEN?.trim() || ''
  const blockers: Array<{ code: string; message: string }> = []
  const notes: string[] = []

  let mode: Ga4AuthMode = 'unconfigured'
  let credentialSource: string | null = null
  let configured = false
  let scopes: string[] = []

  if (connection?.refreshTokenEncrypted) {
    scopes = Array.isArray(connection.scopes) ? connection.scopes : []
    if (!oauth) {
      blockers.push({
        code: 'google_oauth_client_missing',
        message: 'Stored GA4 OAuth connection exists but GA4/Google OAuth client credentials are missing; token refresh cannot run.',
      })
    } else if (connection.status === 'needs_reconnect') {
      blockers.push({
        code: 'ga4_reconnect_required',
        message: 'Google rejected the stored GA4 authorization grant. Reconnect GA4 read-only access.',
      })
    } else {
      configured = true
      mode = 'oauth_connection'
      credentialSource = 'Stored OAuth refresh token (encrypted)'
    }
    if (scopes.length > 0 && !scopes.includes(GA4_READONLY_SCOPE)) {
      blockers.push({
        code: 'ga4_readonly_scope_missing',
        message: 'Stored GA4 connection does not include the read-only analytics scope.',
      })
    }
  } else if (service.invalid) {
    blockers.push({
      code: 'service_account_invalid',
      message: 'GA4 service account credentials are present but malformed; configure a valid read-only service account key JSON.',
    })
  } else if (service.credential) {
    configured = true
    mode = service.mode
    credentialSource = service.mode === 'service_account_json'
      ? 'GA4_SERVICE_ACCOUNT_JSON (service account)'
      : 'GA4_SERVICE_ACCOUNT_EMAIL / GA4_SERVICE_ACCOUNT_PRIVATE_KEY (service account)'
    scopes = [GA4_READONLY_SCOPE]
  } else if (refreshEnv) {
    if (!oauth) {
      blockers.push({
        code: 'google_oauth_client_missing',
        message: 'GA4_REFRESH_TOKEN is present but GA4/Google OAuth client credentials are missing.',
      })
    } else {
      configured = true
      mode = 'oauth_refresh_token_env'
      credentialSource = 'GA4_REFRESH_TOKEN environment variable (OAuth, read-only scope)'
      scopes = [GA4_READONLY_SCOPE]
    }
  } else {
    blockers.push({
      code: 'ga4_not_configured',
      message: 'No read-only GA4 authorization is configured. Connect GA4 with Google OAuth (analytics.readonly) or configure a read-only service account added as Viewer to the GA4 property.',
    })
  }

  if (connection?.lastErrorMessage && connection.status !== 'connected') {
    blockers.push({
      code: connection.lastErrorCode || 'ga4_connection_error',
      message: sanitizeText(connection.lastErrorMessage),
    })
  }
  const oauthConnectAvailable = Boolean(oauth)
  if (!oauth) {
    notes.push('Google OAuth connect button requires GOOGLE_CLIENT_ID/GOOGLE_CLIENT_SECRET (or GA4_CLIENT_ID/GA4_CLIENT_SECRET) and an authorized redirect URI.')
  }
  notes.push('Only the read-only scope https://www.googleapis.com/auth/analytics.readonly is requested. No GA4 Admin write APIs are implemented.')
  return {
    configured,
    mode,
    credentialSource,
    scopes,
    missingScopes: configured ? [] : GA4_REQUIRED_SCOPES,
    blockers,
    oauthConnectAvailable,
    oauthClientConfigured: Boolean(oauth),
    serviceAccountConfigured: Boolean(service.credential),
    refreshTokenEnvConfigured: Boolean(refreshEnv),
    connectionStored: Boolean(connection?.refreshTokenEncrypted),
    connectionStatus: connection?.status ?? null,
    connectionLastError: connection?.lastErrorMessage ? sanitizeText(connection.lastErrorMessage) : null,
    redirectUri: ga4RedirectUri(env),
    quotaNotes: GA4_QUOTA_NOTES,
    ownerAction: configured
      ? 'Authorize GA4 property access: add the service account or Google user as Viewer on each GA4 property, then validate/map the property to a website.'
      : 'In Postify Operations → GA4 settings, connect with Google OAuth (read-only analytics scope), or add a read-only GA4 service account/refresh token credential in Coolify environment variables and grant Viewer on the GA4 property. No paid Google Cloud services are required.',
    notes,
  }
}

export function getGa4OAuthAuthUrl(state: string, env: Env = process.env): string | null {
  const oauth = oauthClient(env)
  if (!oauth) return null
  const params = new URLSearchParams({
    client_id: oauth.clientId,
    redirect_uri: ga4RedirectUri(env),
    response_type: 'code',
    scope: GA4_READONLY_SCOPE,
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'false',
    state,
  })
  return `${authOrigin(env)}?${params.toString()}`
}

export function newGa4OAuthState(): string {
  return randomBytes(16).toString('hex')
}

interface GoogleTokenResponse {
  access_token?: string
  refresh_token?: string
  expires_in?: number
  scope?: string
  token_type?: string
  error?: string
  error_description?: string
}

async function parseTokenResponse(
  res: Response,
  context: 'refresh' | 'service_account' | 'authorization_code',
): Promise<GoogleTokenResponse> {
  let body: GoogleTokenResponse = {}
  try {
    body = await res.json() as GoogleTokenResponse
  } catch {
    // ignore malformed body
  }
  if (!res.ok || !body.access_token) {
    const code = body.error || `http_${res.status}`
    const message = sanitizeText(body.error_description || code)
    if (res.status === 429 || res.status >= 500) {
      throw new Ga4Error('Google authorization is temporarily unavailable; retry shortly.', {
        status: 503, code: 'ga4_auth_unavailable', retryable: true, retryAfterMs: 30_000,
      })
    }
    if (context === 'authorization_code') {
      throw new Ga4Error('Google rejected the GA4 authorization code.', {
        status: 400, code: 'ga4_oauth_exchange_failed', details: { reason: message },
      })
    }
    if (code === 'invalid_grant' || code === 'invalid_client' || res.status === 400 || res.status === 401) {
      throw new Ga4Error('Google rejected the GA4 authorization grant. Reconnect or replace the read-only credential.', {
        status: 403, code: 'ga4_authorization_invalid', retryable: false, details: { reason: message },
      })
    }
    throw new Ga4Error('Could not obtain a Google Analytics access token.', {
      status: 502, code: 'ga4_token_failed', retryable: false, details: { reason: message },
    })
  }
  return body
}

export async function exchangeGa4AuthorizationCode(
  code: string,
  env: Env = process.env,
  fetchImpl: typeof fetch = fetch,
): Promise<{
  accessToken: string
  refreshToken: string | null
  scopes: string[]
  expiresAt: Date
}> {
  const oauth = oauthClient(env)
  if (!oauth) {
    throw new Ga4Error('Google OAuth client credentials are not configured.', {
      status: 503, code: 'ga4_oauth_not_configured',
    })
  }
  const body = new URLSearchParams({
    code,
    client_id: oauth.clientId,
    client_secret: oauth.clientSecret,
    redirect_uri: ga4RedirectUri(env),
    grant_type: 'authorization_code',
  })
  let res: Response
  try {
    res = await fetchImpl(tokenOrigin(env), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(20_000),
    })
  } catch {
    throw new Ga4Error('Could not reach Google token endpoint.', {
      status: 502, code: 'ga4_network_error', retryable: true,
    })
  }
  const token = await parseTokenResponse(res, 'authorization_code')
  const scopes = (token.scope || '').split(/\s+/).filter(Boolean)
  if (scopes.length > 0 && !scopes.includes(GA4_READONLY_SCOPE)) {
    throw new Ga4Error('Google did not grant the read-only analytics scope.', {
      status: 403, code: 'ga4_readonly_scope_missing',
    })
  }
  return {
    accessToken: token.access_token as string,
    refreshToken: token.refresh_token ?? null,
    scopes: scopes.length > 0 ? scopes : [GA4_READONLY_SCOPE],
    expiresAt: new Date(Date.now() + Math.max(60, Number(token.expires_in || 3600)) * 1000),
  }
}

export async function saveGa4OAuthConnection(input: {
  ownerId: string
  refreshToken: string | null
  scopes: string[]
  env?: Env
}): Promise<void> {
  const env = input.env ?? process.env
  if (!input.scopes.includes(GA4_READONLY_SCOPE)) {
    throw new Ga4Error('The GA4 connection must grant analytics.readonly.', {
      status: 403, code: 'ga4_readonly_scope_missing',
    })
  }
  const existing = await prisma.ga4Connection.findUnique({
    where: { ownerId: input.ownerId },
    select: { id: true, refreshTokenEncrypted: true },
  })
  if (!input.refreshToken && !existing?.refreshTokenEncrypted) {
    throw new Ga4Error('Google did not return a refresh token. Revoke prior consent or use prompt=consent and retry.', {
      status: 400, code: 'ga4_refresh_token_missing',
    })
  }
  const encrypted = input.refreshToken ? encryptSecret(input.refreshToken) : (existing?.refreshTokenEncrypted as string)
  const data = {
    refreshTokenEncrypted: encrypted,
    scopes: input.scopes,
    status: 'connected',
    lastErrorCode: null,
    lastErrorMessage: null,
    lastVerifiedAt: new Date(),
  }
  if (existing) {
    await prisma.ga4Connection.update({ where: { ownerId: input.ownerId }, data })
  } else {
    await prisma.ga4Connection.create({ data: { ownerId: input.ownerId, ...data } })
  }
  // Clear in-process token cache for this owner so a reconnection is used immediately.
  for (const key of [...tokenCache.keys()]) {
    if (key.includes(`:${input.ownerId}:`)) tokenCache.delete(key)
  }
  void env
}

export async function deleteGa4OAuthConnection(ownerId: string): Promise<void> {
  await prisma.ga4Connection.deleteMany({ where: { ownerId } })
  for (const key of [...tokenCache.keys()]) {
    if (key.includes(`:${ownerId}:`)) tokenCache.delete(key)
  }
}

interface CachedToken {
  accessToken: string
  expiresAt: number
}

const tokenCache = new Map<string, CachedToken>()

async function refreshOAuthToken(input: {
  refreshToken: string
  env: Env
  fetchImpl: typeof fetch
}): Promise<{ accessToken: string; expiresAt: number; scopes: string[] }> {
  const oauth = oauthClient(input.env)
  if (!oauth) {
    throw new Ga4Error('Google OAuth client credentials are missing.', {
      status: 503, code: 'ga4_oauth_client_missing',
    })
  }
  const body = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: input.refreshToken,
    client_id: oauth.clientId,
    client_secret: oauth.clientSecret,
  })
  let res: Response
  try {
    res = await input.fetchImpl(tokenOrigin(input.env), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(20_000),
    })
  } catch {
    throw new Ga4Error('Could not reach Google token endpoint.', {
      status: 502, code: 'ga4_network_error', retryable: true,
    })
  }
  const token = await parseTokenResponse(res, 'refresh')
  const expiresIn = Math.max(60, Number(token.expires_in || 3600))
  return {
    accessToken: token.access_token as string,
    expiresAt: Date.now() + expiresIn * 1000,
    scopes: (token.scope || '').split(/\s+/).filter(Boolean),
  }
}

function base64Url(value: string | Buffer): string {
  return Buffer.from(value).toString('base64url')
}

export function createServiceAccountAssertion(input: {
  credential: ServiceAccountCredential
  scope: string
  nowMs?: number
  tokenUri?: string
}): string {
  const now = Math.floor((input.nowMs ?? Date.now()) / 1000)
  const header = base64Url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))
  const payload = base64Url(JSON.stringify({
    iss: input.credential.clientEmail,
    scope: input.scope,
    aud: input.tokenUri ?? input.credential.tokenUri,
    iat: now,
    exp: now + 3600,
  }))
  const signingInput = `${header}.${payload}`
  const signer = createSign('RSA-SHA256')
  signer.update(signingInput)
  signer.end()
  const signature = signer.sign(input.credential.privateKey).toString('base64url')
  return `${signingInput}.${signature}`
}

async function exchangeServiceAccountToken(input: {
  credential: ServiceAccountCredential
  env: Env
  fetchImpl: typeof fetch
  nowMs?: number
}): Promise<{ accessToken: string; expiresAt: number }> {
  const tokenUri = input.env.GA4_TOKEN_ORIGIN
    ? tokenOrigin(input.env)
    : input.credential.tokenUri || tokenOrigin(input.env)
  const assertion = createServiceAccountAssertion({
    credential: input.credential,
    scope: GA4_READONLY_SCOPE,
    nowMs: input.nowMs,
    tokenUri,
  })
  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  })
  let res: Response
  try {
    res = await input.fetchImpl(tokenUri, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
      signal: AbortSignal.timeout(20_000),
    })
  } catch {
    throw new Ga4Error('Could not reach Google token endpoint for the service account.', {
      status: 502, code: 'ga4_network_error', retryable: true,
    })
  }
  const token = await parseTokenResponse(res, 'service_account')
  const expiresIn = Math.max(60, Number(token.expires_in || 3600))
  return { accessToken: token.access_token as string, expiresAt: Date.now() + expiresIn * 1000 }
}

export async function getGa4AccessToken(
  ownerId: string,
  env: Env = process.env,
  options: { forceRefresh?: boolean; fetchImpl?: typeof fetch; nowMs?: number } = {},
): Promise<{ accessToken: string; mode: Ga4AuthMode; expiresAt: number }> {
  const fetchImpl = options.fetchImpl ?? fetch
  const status = await getGa4AuthStatus(ownerId, env)
  if (!status.configured) {
    throw new Ga4Error(status.blockers[0]?.message || 'GA4 is not configured.', {
      status: 503,
      code: status.blockers[0]?.code || 'ga4_not_configured',
      details: { blockers: status.blockers },
    })
  }
  const cacheKey = `${status.mode}:${ownerId}:${status.credentialSource ?? ''}`
  if (!options.forceRefresh) {
    const cached = tokenCache.get(cacheKey)
    if (cached && cached.expiresAt > Date.now() + 30_000) {
      return { accessToken: cached.accessToken, mode: status.mode, expiresAt: cached.expiresAt }
    }
  }
  let result: { accessToken: string; expiresAt: number }
  try {
    if (status.mode === 'oauth_connection') {
      const connection = await prisma.ga4Connection.findUnique({
        where: { ownerId },
        select: { refreshTokenEncrypted: true },
      })
      if (!connection?.refreshTokenEncrypted) {
        throw new Ga4Error('Stored GA4 connection is missing its refresh token.', {
          status: 403, code: 'ga4_connection_missing',
        })
      }
      result = await refreshOAuthToken({
        refreshToken: decryptSecret(connection.refreshTokenEncrypted),
        env,
        fetchImpl,
      })
      await prisma.ga4Connection.update({
        where: { ownerId },
        data: { status: 'connected', lastErrorCode: null, lastErrorMessage: null, lastVerifiedAt: new Date() },
      }).catch(() => {})
    } else if (status.mode === 'oauth_refresh_token_env') {
      result = await refreshOAuthToken({
        refreshToken: env.GA4_REFRESH_TOKEN as string,
        env,
        fetchImpl,
      })
    } else {
      const service = serviceAccountFromEnv(env)
      if (!service.credential) {
        throw new Ga4Error('GA4 service account credentials are invalid.', {
          status: 503, code: 'service_account_invalid',
        })
      }
      result = await exchangeServiceAccountToken({
        credential: service.credential,
        env,
        fetchImpl,
        nowMs: options.nowMs,
      })
    }
  } catch (error) {
    if (status.mode === 'oauth_connection' && error instanceof Ga4Error && error.code === 'ga4_authorization_invalid') {
      await prisma.ga4Connection.update({
        where: { ownerId },
        data: {
          status: 'needs_reconnect',
          lastErrorCode: error.code,
          lastErrorMessage: error.message,
        },
      }).catch(() => {})
    }
    throw error
  }
  tokenCache.set(cacheKey, result)
  return { ...result, mode: status.mode }
}

export function clearGa4TokenCache(): void {
  tokenCache.clear()
}

export function ga4CredentialFingerprint(env: Env = process.env): string {
  const service = serviceAccountFromEnv(env)
  const raw = service.credential
    ? `${service.credential.clientEmail}:${createHash('sha256').update(service.credential.privateKey).digest('hex')}`
    : `${env.GA4_REFRESH_TOKEN ? createHash('sha256').update(env.GA4_REFRESH_TOKEN).digest('hex') : ''}:${oauthClient(env)?.clientId ?? ''}`
  return createHash('sha256').update(raw).digest('hex').slice(0, 12)
}

export { envName, sanitizeText }
