import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildOAuth1Header, oauth1Encode, oauth1Signature } from '../lib/oauth/oauth1'

test('OAuth 1.0a encoding follows RFC 5849 percent-encoding', () => {
  assert.equal(oauth1Encode("a b!*'()~-_."), 'a%20b%21%2A%27%28%29~-_.')
})

test('OAuth 1.0a HMAC-SHA1 signature normalizes parameters and produces a valid Authorization header', () => {
  const result = oauth1Signature({
    method: 'POST',
    url: 'https://www.tumblr.com/oauth/request_token',
    consumerSecret: 'cs',
    oauthParams: {
      oauth_callback: 'https://postify.applabx.com/api/oauth/tumblr/callback?state=deadbeef',
      oauth_consumer_key: 'ck',
      oauth_nonce: 'abc123',
      oauth_signature_method: 'HMAC-SHA1',
      oauth_timestamp: '1700000000',
      oauth_version: '1.0',
    },
  })
  assert.equal(
    result.baseString,
    'POST&https%3A%2F%2Fwww.tumblr.com%2Foauth%2Frequest_token&oauth_callback%3Dhttps%253A%252F%252Fpostify.applabx.com%252Fapi%252Foauth%252Ftumblr%252Fcallback%253Fstate%253Ddeadbeef%26oauth_consumer_key%3Dck%26oauth_nonce%3Dabc123%26oauth_signature_method%3DHMAC-SHA1%26oauth_timestamp%3D1700000000%26oauth_version%3D1.0',
  )
  assert.equal(result.signature, 'yeqFGROiqKed6aoAk7UIqrT4Mmg=')
  assert.match(result.header, /^OAuth /)
  assert.ok(result.header.includes('oauth_signature="yeqFGROiqKed6aoAk7UIqrT4Mmg%3D"'))
  assert.ok(!result.header.includes('oauth_signature_method="HMAC-SHA1"') === false)
})

test('buildOAuth1Header accepts extra params and token secret for access-token exchange', () => {
  const header = buildOAuth1Header({
    method: 'POST',
    url: 'https://www.tumblr.com/oauth/access_token',
    consumerKey: 'ck',
    consumerSecret: 'cs',
    token: 'req-token',
    tokenSecret: 'req-secret',
    extraParams: { oauth_verifier: 'verifier-1' },
    nonce: 'fixed-nonce',
    timestamp: '1700000001',
  })
  assert.match(header, /oauth_token="req-token"/)
  assert.match(header, /oauth_verifier="verifier-1"/)
  assert.match(header, /oauth_signature="[A-Za-z0-9%]+"/)
  assert.ok(!header.includes('oauth_token_secret'))
})
