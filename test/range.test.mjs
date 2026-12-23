import assert from 'node:assert/strict'
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { createAudioCache } from '../audio-extract.js'
import { AUDIO_ROUTE, MAX_CHUNK_BYTES, MEDIA_ROUTE, apply, inject, mimeForPath, parseRange, serveAudio, serveMedia } from '../index.js'

const sample = new Uint8Array(Array.from({ length: 100 }, (_, i) => i))
const mediaAddress = 'dsh-resource://file/session/s1/demo.mp4'

function routeUrl(address = mediaAddress, route = MEDIA_ROUTE) {
  return `http://dsh.internal${route}?${new URLSearchParams({ address })}`
}

function makeContext(workspaceRoot = tmpdir()) {
  return {
    workspaceFiles: {
      async scopeOf(sessionId) {
        return sessionId === 's1' ? { sessionId, workspaceRoot } : undefined
      },
      async stat(scope, path) {
        return { absolutePath: resolve(scope.workspaceRoot, path), bytes: sample.byteLength, version: 'v1' }
      },
    },
    fs: {
      async resolve(path) { return { displayPath: path, targetKey: `key:${path}` } },
      processPath(target) { return target.displayPath },
      processPathFromHostPath(path) { return path },
      async readByteRange(_t, { offset, length }) {
        return sample.subarray(offset, offset + length)
      },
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
  const demoUrl = routeUrl()
  const req = new Request(`${demoUrl}&v=v1`, {
    headers: { range: 'bytes=10-19' },
  })
  const res = await serveMedia(req, makeContext(), 50)
  assert.equal(res.status, 206)
  assert.equal(res.headers.get('content-type'), 'video/mp4')
  assert.equal(res.headers.get('content-range'), 'bytes 10-19/100')
  assert.equal(res.headers.get('content-length'), '10')
  assert.equal(res.headers.get('accept-ranges'), 'bytes')
  assert.equal(res.headers.get('cache-control'), 'private, max-age=31536000, immutable')
  const body = new Uint8Array(await res.arrayBuffer())
  assert.deepEqual([...body], [10, 11, 12, 13, 14, 15, 16, 17, 18, 19])

  const readLengths = []
  const ctx = makeContext()
  const origRead = ctx.fs.readByteRange
  ctx.fs.readByteRange = async (t, opts) => {
    readLengths.push(opts.length)
    return origRead(t, opts)
  }
  const openReq = new Request(demoUrl, {
    headers: { range: 'bytes=10-' },
  })
  const openRes = await serveMedia(openReq, ctx, 30)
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
  const req = new Request(routeUrl())
  const res = await serveMedia(req, makeContext(), 30)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-length'), '100')
  const body = new Uint8Array(await res.arrayBuffer())
  assert.equal(body.byteLength, 100)
  assert.equal(body[0], 0)
  assert.equal(body[99], 99)
})

test('serveMedia handles HEAD, non-whitelisted ext, unversioned requests, and FS error codes', async () => {
  const mp4Url = routeUrl()

  const head200 = await serveMedia(new Request(mp4Url, { method: 'HEAD' }), makeContext())
  assert.equal(head200.status, 200)
  assert.equal(head200.headers.get('content-length'), '100')
  assert.equal(head200.headers.get('cache-control'), 'private, no-store')
  assert.equal((await head200.arrayBuffer()).byteLength, 0)

  const head206 = await serveMedia(new Request(mp4Url, { method: 'HEAD', headers: { range: 'bytes=0-9' } }), makeContext())
  assert.equal(head206.status, 206)
  assert.equal(head206.headers.get('content-range'), 'bytes 0-9/100')
  assert.equal(head206.headers.get('content-length'), '10')
  assert.equal((await head206.arrayBuffer()).byteLength, 0)

  const forbiddenExt = await serveMedia(
    new Request(routeUrl('dsh-resource://file/session/s1/secret.txt')),
    makeContext(),
  )
  assert.equal(forbiddenExt.status, 403)

  const ctx = makeContext()
  for (const [code, status] of [
    ['FS_IO_ERROR', 500], ['FS_NOT_FOUND', 404], ['FS_SANDBOX_DENIED', 403], ['FS_ABORTED', 499],
    ['workspace-file/not-found', 404], ['workspace-file/not-regular-file', 403], ['gateway/bad-request', 400],
  ]) {
    ctx.workspaceFiles.stat = async () => { throw Object.assign(new Error(code), { code }) }
    assert.equal((await serveMedia(new Request(mp4Url), ctx)).status, status, code)
  }
})

test('DSH routes require the resource Session and refuse stale versions before opening the file', async () => {
  assert.deepEqual(inject, ['connection', 'workspaceFiles', 'fs'])
  const ctx = makeContext()
  const routes = new Map()
  const disposers = []
  ctx.effect = (register) => disposers.push(register())
  ctx.connection = { fetch: { register(route) {
    routes.set(route.path, route)
    return async () => { routes.delete(route.path) }
  } } }
  ctx.fs.resolve = () => assert.fail('must not open the file')
  apply(ctx)
  try {
    assert.deepEqual([...routes.keys()], [MEDIA_ROUTE, AUDIO_ROUTE])
    for (const route of routes.values()) {
      assert.deepEqual(route.methods, ['GET', 'HEAD'])
      assert.equal(route.requestBody, 'buffered')
      const legacy = new Request(`http://dsh.internal${route.path}?path=/demo.mp4`)
      assert.equal((await route.fetch(legacy)).status, 400)
      for (const [address, status] of [
        ['dsh-resource://file/absolute/demo.mp4', 400],
        ['dsh-resource://file/session//demo.mp4', 400],
        ['dsh-resource://file/session/s1/a%00.mp4', 400],
        ['dsh-resource://file/session/s1/bad%ZZ.mp4', 400],
        ['dsh-resource://file/session/unknown/demo.mp4', 404],
      ]) {
        const response = await route.fetch(new Request(routeUrl(address, route.path)))
        assert.equal(response.status, status, address)
      }
      const stale = await route.fetch(new Request(`${routeUrl(mediaAddress, route.path)}&v=v0`, { method: 'HEAD' }))
      assert.equal(stale.status, 409)
      assert.equal(stale.body, null)
      assert.equal(stale.headers.get('cache-control'), 'private, no-store')
    }
  } finally {
    for (const dispose of disposers.reverse()) await dispose()
  }
  assert.equal(routes.size, 0)
})

test('passes the exact session address, path and cancellation signal to DSH', async () => {
  const ctx = makeContext()
  const scope = { sessionId: 'session:2', workspaceRoot: tmpdir() }
  const address = 'dsh-resource://file/session/session%3A2//a/../%E5%BD%B1%20%23%3F%2520.mp4?line=2#ignore'
  const req = new Request(routeUrl(address))
  ctx.workspaceFiles.scopeOf = async (id, signal) => {
    assert.equal(id, scope.sessionId)
    assert.equal(signal, req.signal)
    return scope
  }
  ctx.workspaceFiles.stat = async (actual, path, signal) => {
    assert.equal(actual, scope)
    assert.equal(path, '/a/../影 #?%20.mp4')
    assert.equal(signal, req.signal)
    return { absolutePath: '/canonical/movie.mp4', version: 'v1', bytes: sample.length }
  }
  ctx.fs.readByteRange = async (target, range, signal) => {
    assert.equal(target.displayPath, '/canonical/movie.mp4')
    assert.equal(signal, req.signal)
    return sample
  }
  assert.equal((await serveMedia(req, ctx)).status, 200)
})

test('serveMedia rejects unsatisfiable ranges', async () => {
  const badRange = await serveMedia(
    new Request(routeUrl(), { headers: { range: 'bytes=500-' } }),
    makeContext(),
  )
  assert.equal(badRange.status, 416)
  assert.equal(badRange.headers.get('content-range'), 'bytes */100')
  assert.ok(MAX_CHUNK_BYTES > 0)
})

test('serveMedia refuses a path redirected after the workspace stat', async () => {
  const ctx = makeContext()
  ctx.fs.processPath = () => join(tmpdir(), 'different.mp4')
  ctx.fs.readByteRange = () => assert.fail('must not read a different target')
  assert.equal((await serveMedia(new Request(routeUrl()), ctx)).status, 409)
})

test('serveAudio only extracts a verified Host file and streams the resulting audio', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'fv-serve-audio-'))
  const wavPath = join(dir, 'input.wav')
  const cache = createAudioCache(2)
  try {
    const ctx = makeContext(dir)
    const input = join(dir, 'demo.mp4')
    await writeFile(input, sample)
    await writeFile(wavPath, makeTinyWav())
    const url = `${routeUrl(mediaAddress, AUDIO_ROUTE)}&v=v1`

    const badExtRes = await serveAudio(
      new Request(routeUrl('dsh-resource://file/session/s1/secret.txt', AUDIO_ROUTE)),
      ctx,
      cache,
    )
    assert.equal(badExtRes.status, 403)

    const neverExtract = { getOrExtract: () => assert.fail('unverified local file') }
    for (const mapped of [undefined, join(dir, 'other.mp4')]) {
      const remote = makeContext(dir)
      remote.fs.processPathFromHostPath = () => mapped
      assert.equal((await serveAudio(new Request(url), remote, neverExtract)).status, 204)
      assert.equal((await serveMedia(new Request(routeUrl()), remote)).status, 200)
    }

    // Exercise a real decoder with a tiny WAV fixture instead of shipping a video.
    const fixture = { getOrExtract(key, path, signal) {
      assert.equal(key, `key:${input}\0v1`)
      assert.equal(path, input)
      return cache.getOrExtract(key, wavPath, signal)
    } }
    const headRes = await serveAudio(new Request(url, { method: 'HEAD' }), ctx, fixture)
    assert.equal(headRes.status, 200)
    const mime = headRes.headers.get('content-type') || ''
    assert.match(mime, /^audio\/(wav|ogg)$/)
    assert.ok(Number(headRes.headers.get('content-length')) > 44)

    const rangeRes = await serveAudio(new Request(url, { headers: { range: 'bytes=0-11' } }), ctx, fixture)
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
    const streamedRangeRes = await serveAudio(new Request(url, { headers: { range: 'bytes=0-' } }), ctx, fixture, 512)
    assert.equal(streamedRangeRes.status, 206)
    assert.equal(streamedRangeRes.headers.get('content-range'), `bytes 0-${totalAudioSize - 1}/${totalAudioSize}`)
    assert.equal(streamedRangeRes.headers.get('content-length'), String(totalAudioSize))
    const fullAudio = Buffer.from(await streamedRangeRes.arrayBuffer())
    assert.equal(fullAudio.byteLength, totalAudioSize)
    assert.equal(fullAudio.subarray(0, 4).toString('ascii'), mime === 'audio/wav' ? 'RIFF' : 'OggS')

    const noAudioCache = { async getOrExtract() { return { kind: 'no-audio' } } }
    const noAudioRes = await serveAudio(new Request(url, { method: 'HEAD' }), ctx, noAudioCache)
    assert.equal(noAudioRes.status, 204)
  } finally {
    await cache.dispose()
    await rm(dir, { recursive: true, force: true })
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
