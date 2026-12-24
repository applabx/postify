import { test } from 'node:test'
import assert from 'node:assert/strict'
import { pinterestLinkFromText } from '../lib/pinterest-link'

test('Pinterest Pin link uses the first approved HTTPS article URL', () => {
  assert.equal(
    pinterestLinkFromText('New guide for hiring teams.\nhttps://blog.9cv9.com/top-10-best-human-services-software-for-2027/\n#9cv9 #HR'),
    'https://blog.9cv9.com/top-10-best-human-services-software-for-2027/',
  )
  assert.equal(pinterestLinkFromText('Read this (https://blog.9cv9.com/a/).'), 'https://blog.9cv9.com/a/')
  assert.equal(pinterestLinkFromText('No link here #9cv9'), undefined)
  assert.equal(pinterestLinkFromText('Insecure http://blog.9cv9.com/a/'), undefined)
})
