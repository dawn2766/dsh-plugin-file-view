import assert from 'node:assert/strict'
import { access, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { createAudioCache } from '../audio-extract.js'
import { MAX_CHUNK_BYTES, mimeForPath, parseRange, serveAudio, serveMedia } from '../index.js'

const sample = new Uint8Array(Array.from({ length: 100 }, (_, i) => i))
const absPath = (...parts) => resolve(tmpdir(), ...parts)

function makeFs(size = sample.byteLength, type = 'file', realPath = undefined, version = 'v1') {
  return {
    async resolve(p) { return { displayPath: p, targetKey: realPath || p } },
    processPath(target) { return realPath || target.displayPath },
    async stat() { return { type, size, version } },
    async readByteRange(_t, { offset, length }) {
      return sample.subarray(offset, offset + length)
    },
  }
}

function makeTinyWav() {
  const sr = 22050
  const frames = 2205
  const dataLen = frames * 2
  const wav = Buffer.alloc(44 + dataLen)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(36 + dataLen, 4)
  wav.write('WAVE', 8)
  wav.write('fmt ', 12)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(sr, 24)
  wav.writeUInt32LE(sr * 2, 28)
  wav.writeUInt16LE(2, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(dataLen, 40)
  for (let i = 0; i < frames; i++) {
    wav.writeInt16LE(Math.round(Math.sin(2 * Math.PI * 440 * i / sr) * 12000), 44 + i * 2)
  }
  return wav
}

test('mimeForPath resolves video extensions and falls back', () => {
  assert.equal(mimeForPath('/tmp/demo.MP4'), 'video/mp4')
  assert.equal(mimeForPath('C:\\clips\\a.webm'), 'video/webm')
  assert.equal(mimeForPath('/tmp/unknown.xyz'), 'application/octet-stream')
})

test('parseRange handles open, bounded, suffix, and invalid ranges without clamping end', () => {
  assert.equal(parseRange(null, 100), null)
  assert.equal(parseRange('bytes=0-1', 0), null)
  assert.deepEqual(parseRange('bytes=0-9', 100), { start: 0, end: 9 })
  assert.deepEqual(parseRange('bytes=0-0', 100), { start: 0, end: 0 })
  assert.deepEqual(parseRange('bytes=0-', 100), { start: 0, end: 99 })
  assert.deepEqual(parseRange('bytes=10-', 100), { start: 10, end: 99 })
  assert.deepEqual(parseRange('bytes=10-500', 100), { start: 10, end: 99 })
  assert.deepEqual(parseRange('bytes=-15', 100), { start: 85, end: 99 })
  assert.deepEqual(parseRange('bytes=-500', 100), { start: 0, end: 99 })
  assert.deepEqual(parseRange('bytes=-', 100), { invalid: true })
  assert.deepEqual(parseRange('bytes=-0', 100), { invalid: true })
  assert.deepEqual(parseRange('bytes=200-300', 100), { invalid: true })
  assert.deepEqual(parseRange('bytes=50-10', 100), { invalid: true })
  assert.deepEqual(parseRange('items=0-1', 100), { invalid: true })
})

test('serveMedia returns 206 Partial Content for bounded and streamed open Range requests', async () => {
  const demoUrl = `http://dsh.internal/api/file-view-media?path=${encodeURIComponent(absPath('demo.mp4'))}`
  const req = new Request(`${demoUrl}&v=v1`, {
    headers: { range: 'bytes=10-19' },
  })
  const res = await serveMedia(req, makeFs(), 50)
  assert.equal(res.status, 206)
  assert.equal(res.headers.get('content-type'), 'video/mp4')
  assert.equal(res.headers.get('content-range'), 'bytes 10-19/100')
  assert.equal(res.headers.get('content-length'), '10')
  assert.equal(res.headers.get('accept-ranges'), 'bytes')
  assert.equal(res.headers.get('cache-control'), 'private, max-age=31536000, immutable')
  const body = new Uint8Array(await res.arrayBuffer())
  assert.deepEqual([...body], [10, 11, 12, 13, 14, 15, 16, 17, 18, 19])

  const readLengths = []
  const fs = makeFs()
  const origRead = fs.readByteRange
  fs.readByteRange = async (t, opts) => {
    readLengths.push(opts.length)
    return origRead(t, opts)
  }
  const openReq = new Request(demoUrl, {
    headers: { range: 'bytes=10-' },
  })
  const openRes = await serveMedia(openReq, fs, 30)
  assert.equal(openRes.status, 206)
  assert.equal(openRes.headers.get('content-range'), 'bytes 10-99/100')
  assert.equal(openRes.headers.get('content-length'), '90')
  const streamed = new Uint8Array(await openRes.arrayBuffer())
  assert.equal(streamed.byteLength, 90)
  assert.equal(streamed[0], 10)
  assert.equal(streamed[89], 99)
  assert.deepEqual(readLengths, [30, 30, 30])
})

test('serveMedia returns 200 and streams when file exceeds chunk size', async () => {
  const req = new Request(`http://dsh.internal/api/file-view-media?path=${encodeURIComponent(absPath('demo.mp4'))}`)
  const res = await serveMedia(req, makeFs(), 30)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-length'), '100')
  const body = new Uint8Array(await res.arrayBuffer())
  assert.equal(body.byteLength, 100)
  assert.equal(body[0], 0)
  assert.equal(body[99], 99)
})

test('serveMedia handles HEAD, non-whitelisted ext, null version, and FS error codes', async () => {
  const mp4Url = `http://dsh.internal/api/file-view-media?path=${encodeURIComponent(absPath('demo.mp4'))}`

  const head200 = await serveMedia(new Request(mp4Url, { method: 'HEAD' }), makeFs(100, 'file', undefined, null))
  assert.equal(head200.status, 200)
  assert.equal(head200.headers.get('content-length'), '100')
  assert.equal(head200.headers.get('cache-control'), 'private, no-store')
  assert.equal((await head200.arrayBuffer()).byteLength, 0)

  const head206 = await serveMedia(new Request(mp4Url, { method: 'HEAD', headers: { range: 'bytes=0-9' } }), makeFs())
  assert.equal(head206.status, 206)
  assert.equal(head206.headers.get('content-range'), 'bytes 0-9/100')
  assert.equal(head206.headers.get('content-length'), '10')
  assert.equal((await head206.arrayBuffer()).byteLength, 0)

  const forbiddenExt = await serveMedia(
    new Request(`http://dsh.internal/api/file-view-media?path=${encodeURIComponent(absPath('secret.txt'))}`),
    makeFs(),
  )
  assert.equal(forbiddenExt.status, 403)

  const ioErrFs = { ...makeFs(), async stat() { throw Object.assign(new Error('io'), { code: 'FS_IO_ERROR' }) } }
  assert.equal((await serveMedia(new Request(mp4Url), ioErrFs)).status, 500)

  const notFoundFs = { ...makeFs(), async resolve() { throw Object.assign(new Error('missing'), { code: 'FS_NOT_FOUND' }) } }
  assert.equal((await serveMedia(new Request(mp4Url), notFoundFs)).status, 404)
})

test('serveMedia rejects invalid paths, non-files, and unsatisfiable ranges', async () => {
  const badPath = await serveMedia(new Request('http://dsh.internal/api/file-view-media?path=relative.mp4'), makeFs())
  assert.equal(badPath.status, 400)

  const dirRes = await serveMedia(
    new Request(`http://dsh.internal/api/file-view-media?path=${encodeURIComponent(absPath('dir'))}`),
    makeFs(0, 'directory'),
  )
  assert.equal(dirRes.status, 403)

  const badRange = await serveMedia(
    new Request(`http://dsh.internal/api/file-view-media?path=${encodeURIComponent(absPath('demo.mp4'))}`, { headers: { range: 'bytes=500-' } }),
    makeFs(),
  )
  assert.equal(badRange.status, 416)
  assert.equal(badRange.headers.get('content-range'), 'bytes */100')
  assert.ok(MAX_CHUNK_BYTES > 0)
})

test('serveAudio returns 204 when no audio is available and 206 for extracted audio', async () => {
  const wavPath = join(tmpdir(), `fv-serve-audio-test-${process.pid}.wav`)
  await writeFile(wavPath, makeTinyWav())
  const cache = createAudioCache(2)
  try {
    const fs = makeFs(4454, 'file', wavPath)
    const url = `http://dsh.internal/api/file-view-audio?path=${encodeURIComponent(absPath('demo.mp4'))}&v=v1`

    const badExtRes = await serveAudio(
      new Request(`http://dsh.internal/api/file-view-audio?path=${encodeURIComponent(absPath('secret.txt'))}`),
      fs,
      cache,
    )
    assert.equal(badExtRes.status, 403)

    const noProcessPathFs = { resolve: fs.resolve, stat: fs.stat }
    const noProcRes = await serveAudio(new Request(url), noProcessPathFs, cache)
    assert.equal(noProcRes.status, 204)

    const headRes = await serveAudio(new Request(url, { method: 'HEAD' }), fs, cache)
    assert.equal(headRes.status, 200)
    const mime = headRes.headers.get('content-type') || ''
    assert.match(mime, /^audio\/(wav|ogg)$/)
    assert.ok(Number(headRes.headers.get('content-length')) > 44)

    const rangeRes = await serveAudio(new Request(url, { headers: { range: 'bytes=0-11' } }), fs, cache)
    assert.equal(rangeRes.status, 206)
    assert.equal(rangeRes.headers.get('content-length'), '12')
    const chunk = Buffer.from(await rangeRes.arrayBuffer())
    if (mime === 'audio/wav') {
      assert.equal(chunk.subarray(0, 4).toString('ascii'), 'RIFF')
      assert.equal(chunk.subarray(8, 12).toString('ascii'), 'WAVE')
    } else {
      assert.equal(chunk.subarray(0, 4).toString('ascii'), 'OggS')
    }

    const totalAudioSize = Number(headRes.headers.get('content-length'))
    const streamedRangeRes = await serveAudio(new Request(url, { headers: { range: 'bytes=0-' } }), fs, cache, 512)
    assert.equal(streamedRangeRes.status, 206)
    assert.equal(streamedRangeRes.headers.get('content-range'), `bytes 0-${totalAudioSize - 1}/${totalAudioSize}`)
    assert.equal(streamedRangeRes.headers.get('content-length'), String(totalAudioSize))
    const fullAudio = Buffer.from(await streamedRangeRes.arrayBuffer())
    assert.equal(fullAudio.byteLength, totalAudioSize)
    assert.equal(fullAudio.subarray(0, 4).toString('ascii'), mime === 'audio/wav' ? 'RIFF' : 'OggS')

    const noAudioCache = { async getOrExtract() { return { kind: 'no-audio' } } }
    const noAudioRes = await serveAudio(new Request(url, { method: 'HEAD' }), fs, noAudioCache)
    assert.equal(noAudioRes.status, 204)
  } finally {
    await cache.dispose()
    await unlink(wavPath).catch(() => {})
  }
})

test('createAudioCache isolates concurrent aborts, evicts LRU, and cleans up on dispose', async () => {
  let releaseFirst
  let markStarted
  const firstStarted = new Promise((resolve) => { markStarted = resolve })
  let firstAborted = false

  const cache = createAudioCache(2, async (_input, outBase, signal) => {
    const filePath = `${outBase}.wav`
    if (!releaseFirst) {
      await new Promise((resolve, reject) => {
        releaseFirst = resolve
        markStarted()
        signal.addEventListener('abort', () => {
          firstAborted = true
          reject(Object.assign(new Error('aborted'), { code: 'FS_ABORTED' }))
        }, { once: true })
      })
    }
    await writeFile(filePath, 'RIFF')
    return { kind: 'audio', filePath, mimeType: 'audio/wav', size: 4 }
  })

  const ac1 = new AbortController()
  const ac2 = new AbortController()
  const p1 = cache.getOrExtract('k1', 'in1', ac1.signal)
  const p2 = cache.getOrExtract('k1', 'in1', ac2.signal)
  await firstStarted
  ac1.abort()
  await assert.rejects(p1, { code: 'FS_ABORTED' })
  assert.equal(firstAborted, false)

  releaseFirst()
  const r1 = await p2
  assert.equal(r1.kind, 'audio')

  const r2 = await cache.getOrExtract('k2', 'in2')
  // Touch k1 so k2 becomes least-recently used.
  await cache.getOrExtract('k1', 'in1')
  const r3 = await cache.getOrExtract('k3', 'in3')

  await assert.rejects(access(r2.filePath))
  await access(r1.filePath)
  await access(r3.filePath)

  await cache.dispose()
  await assert.rejects(access(r1.filePath))
  await assert.rejects(access(r3.filePath))
  await assert.rejects(cache.getOrExtract('k4', 'in4'), { code: 'FS_ABORTED' })
})
