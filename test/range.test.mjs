import assert from 'node:assert/strict'
import { test } from 'node:test'
import { MAX_CHUNK_BYTES, mimeForPath, parseRange, serveMedia } from '../index.js'

const sample = new Uint8Array(Array.from({ length: 100 }, (_, i) => i))

function makeFs(size = sample.byteLength, type = 'file') {
  return {
    async resolve(p) { return { displayPath: p } },
    async stat() { return { type, size, version: 'v1' } },
    async readByteRange(_t, { offset, length }) {
      return sample.subarray(offset, offset + length)
    },
  }
}

test('mimeForPath resolves video extensions and falls back', () => {
  assert.equal(mimeForPath('/tmp/demo.MP4'), 'video/mp4')
  assert.equal(mimeForPath('C:\\clips\\a.webm'), 'video/webm')
  assert.equal(mimeForPath('/tmp/unknown.xyz'), 'application/octet-stream')
})

test('parseRange handles open, bounded, suffix, clamped, and invalid ranges', () => {
  assert.deepEqual(parseRange('bytes=0-9', 100, 50), { start: 0, end: 9 })
  assert.deepEqual(parseRange('bytes=10-', 100, 20), { start: 10, end: 29 })
  assert.deepEqual(parseRange('bytes=-15', 100, 50), { start: 85, end: 99 })
  assert.deepEqual(parseRange('bytes=200-300', 100, 50), { invalid: true })
  assert.deepEqual(parseRange('bytes=50-10', 100, 50), { invalid: true })
  assert.deepEqual(parseRange('items=0-1', 100, 50), { invalid: true })
})

test('serveMedia returns 206 Partial Content for Range requests', async () => {
  const req = new Request('http://dsh.internal/api/file-view-media?path=C%3A%2Fdemo.mp4&v=v1', {
    headers: { range: 'bytes=10-19' },
  })
  const res = await serveMedia(req, makeFs(), 50)
  assert.equal(res.status, 206)
  assert.equal(res.headers.get('content-type'), 'video/mp4')
  assert.equal(res.headers.get('content-range'), 'bytes 10-19/100')
  assert.equal(res.headers.get('content-length'), '10')
  assert.equal(res.headers.get('accept-ranges'), 'bytes')
  const body = new Uint8Array(await res.arrayBuffer())
  assert.deepEqual([...body], [10, 11, 12, 13, 14, 15, 16, 17, 18, 19])
})

test('serveMedia returns 200 and streams when file exceeds chunk size', async () => {
  const req = new Request('http://dsh.internal/api/file-view-media?path=C%3A%2Fdemo.mp4')
  const res = await serveMedia(req, makeFs(), 30)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-length'), '100')
  const body = new Uint8Array(await res.arrayBuffer())
  assert.equal(body.byteLength, 100)
  assert.equal(body[0], 0)
  assert.equal(body[99], 99)
})

test('serveMedia rejects invalid paths, non-files, and unsatisfiable ranges', async () => {
  const badPath = await serveMedia(new Request('http://dsh.internal/api/file-view-media?path=relative.mp4'), makeFs())
  assert.equal(badPath.status, 400)

  const dirRes = await serveMedia(new Request('http://dsh.internal/api/file-view-media?path=C%3A%2Fdir'), makeFs(0, 'directory'))
  assert.equal(dirRes.status, 403)

  const badRange = await serveMedia(
    new Request('http://dsh.internal/api/file-view-media?path=C%3A%2Fdemo.mp4', { headers: { range: 'bytes=500-' } }),
    makeFs(),
  )
  assert.equal(badRange.status, 416)
  assert.equal(badRange.headers.get('content-range'), 'bytes */100')
  assert.ok(MAX_CHUNK_BYTES > 0)
})
