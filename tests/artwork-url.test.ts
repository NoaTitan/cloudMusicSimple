import assert from 'node:assert/strict'
import { test } from 'node:test'
import { coverBackdrop, coverThumbnail } from '../src/artwork-url.ts'

test('small covers request the NetEase CDN thumbnail size', () => {
  const url = 'https://p4.music.126.net/cover.jpg'
  assert.equal(coverThumbnail(url), url + '?param=160y160')
  assert.equal(coverBackdrop(url), url + '?param=400y400')
})

test('existing variants and URLs outside the verified CDN are passed through', () => {
  const originals = [
    'https://p4.music.126.net/cover.jpg?param=600y600',
    'https://p4.music.126.net/cover.jpg?token=fixture',
    'https://p4.music.126.net.example.com/cover.jpg',
    'https://p4.music.126.net:8443/cover.jpg',
    'https://music.163.com/cover.jpg',
    '/cover.jpg',
  ]
  for (const url of originals) {
    assert.equal(coverThumbnail(url), url)
    assert.equal(coverBackdrop(url), url)
  }
})
