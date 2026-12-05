import { createReadStream, existsSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { extname, isAbsolute } from 'node:path'
import { Readable } from 'node:stream'
import { createAudioCache } from './audio-extract.js'

export const MEDIA_ROUTE = '/api/file-view-media'
export const AUDIO_ROUTE = '/api/file-view-audio'
export const MAX_CHUNK_BYTES = 4 * 1024 * 1024

// Extensible MIME table: add new extensions here as more previewers are added.
export const MIME_BY_EXT = {
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.webm': 'video/webm',
  '.ogv': 'video/ogg',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.avi': 'video/x-msvideo',
  '.3gp': 'video/3gpp',
}

const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "sandbox; default-src 'none'",
  'Accept-Ranges': 'bytes',
}

const FS_ERROR_STATUS = {
  FS_NOT_FOUND: 404,
  FS_NOT_REGULAR_FILE: 403,
  FS_PERMISSION_DENIED: 403,
  FS_SANDBOX_DENIED: 403,
  FS_TOO_LARGE: 413,
  FS_ABORTED: 499,
}

export function mimeForPath(filePath) {
  return MIME_BY_EXT[extname(filePath).toLowerCase()] ?? 'application/octet-stream'
}

export function parseRange(header, size) {
  if (!header || size <= 0) return null
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header.trim())
  if (!match) return { invalid: true }
  const [, rawStart, rawEnd] = match
  if (rawStart === '' && rawEnd === '') return { invalid: true }

  let start
  let end
  if (rawStart === '') {
    const suffix = Number(rawEnd)
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return { invalid: true }
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(rawStart)
    end = rawEnd === '' ? size - 1 : Number(rawEnd)
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= size || end < start) {
      return { invalid: true }
    }
    if (end >= size) end = size - 1
  }

  // Never clamp end: Chromium ignores Content-Range on custom schemes (dsh-app://) and locks EOF as total length.
  return { start, end }
}

function fail(method, status, text, extra = {}) {
  return new Response(method === 'HEAD' ? null : text, {
    status,
    headers: { ...BASE_HEADERS, 'Cache-Control': 'private, no-store', ...extra },
  })
}

function streamRange(fs, target, start, end, signal, chunkSize = MAX_CHUNK_BYTES) {
  let offset = start
  const limit = end + 1
  return new ReadableStream({
    async pull(controller) {
      if (offset >= limit) {
        controller.close()
        return
      }
      const chunk = await fs.readByteRange(target, { offset, length: Math.min(chunkSize, limit - offset) }, signal)
      if (chunk.byteLength === 0) {
        controller.close()
        return
      }
      offset += chunk.byteLength
      controller.enqueue(chunk.slice())
      if (offset >= limit) controller.close()
    },
  })
}

async function readLocalRange(filePath, offset, length) {
  const handle = await open(filePath, 'r')
  try {
    const buf = Buffer.allocUnsafe(length)
    const { bytesRead } = await handle.read(buf, 0, length, offset)
    return buf.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

async function serveLocalFile(request, filePath, size, mimeType, versioned, maxChunk = MAX_CHUNK_BYTES) {
  const headers = {
    ...BASE_HEADERS,
    'Content-Type': mimeType,
    'Cache-Control': versioned ? 'private, max-age=31536000, immutable' : 'private, no-store',
  }
  const rangeHeader = request.headers.get('range')
  if (rangeHeader) {
    const parsed = parseRange(rangeHeader, size)
    if (!parsed || parsed.invalid) {
      return fail(request.method, 416, 'range not satisfiable', { 'Content-Range': `bytes */${size}` })
    }
    const length = parsed.end - parsed.start + 1
    headers['Content-Range'] = `bytes ${parsed.start}-${parsed.end}/${size}`
    headers['Content-Length'] = String(length)
    if (request.method === 'HEAD') return new Response(null, { status: 206, headers })
    if (length <= maxChunk) {
      const bytes = await readLocalRange(filePath, parsed.start, length)
      headers['Content-Length'] = String(bytes.byteLength)
      return new Response(bytes, { status: 206, headers })
    }
    return new Response(Readable.toWeb(createReadStream(filePath, { start: parsed.start, end: parsed.end })), {
      status: 206,
      headers,
    })
  }

  headers['Content-Length'] = String(size)
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers })
  if (size <= maxChunk) {
    const bytes = await readLocalRange(filePath, 0, size)
    return new Response(bytes, { status: 200, headers })
  }
  return new Response(Readable.toWeb(createReadStream(filePath)), { status: 200, headers })
}

export async function serveMedia(request, fs, maxChunk = MAX_CHUNK_BYTES) {
  const params = new URL(request.url).searchParams
  const filePath = params.get('path')
  if (!filePath || filePath.includes('\0') || !isAbsolute(filePath)) {
    return fail(request.method, 400, 'absolute path required')
  }

  try {
    const target = await fs.resolve(filePath, { signal: request.signal })
    const info = await fs.stat(target, request.signal)
    if (!info) return fail(request.method, 404, 'not found')
    if (info.type !== 'file') return fail(request.method, 403, 'not a regular file')
    if (typeof info.size !== 'number' || info.size < 0) return fail(request.method, 500, 'unavailable file size')

    const versioned = params.get('v') === info.version
    const headers = {
      ...BASE_HEADERS,
      'Content-Type': mimeForPath(target.displayPath || filePath),
      'Cache-Control': versioned ? 'private, max-age=31536000, immutable' : 'private, no-store',
    }

    const rangeHeader = request.headers.get('range')
    if (rangeHeader) {
      const parsed = parseRange(rangeHeader, info.size)
      if (!parsed || parsed.invalid) {
        return fail(request.method, 416, 'range not satisfiable', { 'Content-Range': `bytes */${info.size}` })
      }
      const length = parsed.end - parsed.start + 1
      headers['Content-Range'] = `bytes ${parsed.start}-${parsed.end}/${info.size}`
      headers['Content-Length'] = String(length)
      if (request.method === 'HEAD') return new Response(null, { status: 206, headers })
      if (length <= maxChunk) {
        const bytes = await fs.readByteRange(target, { offset: parsed.start, length }, request.signal)
        headers['Content-Length'] = String(bytes.byteLength)
        return new Response(bytes.slice(), { status: 206, headers })
      }
      return new Response(streamRange(fs, target, parsed.start, parsed.end, request.signal, maxChunk), {
        status: 206,
        headers,
      })
    }

    headers['Content-Length'] = String(info.size)
    if (request.method === 'HEAD') return new Response(null, { status: 200, headers })
    if (info.size <= maxChunk) {
      const bytes = await fs.readByteRange(target, { offset: 0, length: info.size }, request.signal)
      return new Response(bytes.slice(), { status: 200, headers })
    }
    return new Response(streamRange(fs, target, 0, info.size - 1, request.signal, maxChunk), { status: 200, headers })
  } catch (error) {
    const code = error && typeof error === 'object' ? error.code : undefined
    if (typeof code === 'string' && Object.hasOwn(FS_ERROR_STATUS, code)) {
      return fail(request.method, FS_ERROR_STATUS[code], code)
    }
    throw error
  }
}

export async function serveAudio(request, fs, audioCache, maxChunk = MAX_CHUNK_BYTES) {
  const params = new URL(request.url).searchParams
  const filePath = params.get('path')
  if (!filePath || filePath.includes('\0') || !isAbsolute(filePath)) {
    return fail(request.method, 400, 'absolute path required')
  }

  try {
    const target = await fs.resolve(filePath, { signal: request.signal })
    const info = await fs.stat(target, request.signal)
    if (!info) return fail(request.method, 404, 'not found')
    if (info.type !== 'file') return fail(request.method, 403, 'not a regular file')

    const localPath = typeof fs.processPath === 'function' ? fs.processPath(target) : filePath
    if (!localPath || !existsSync(localPath)) {
      return new Response(null, { status: 204, headers: { ...BASE_HEADERS, 'Cache-Control': 'private, no-store' } })
    }

    const cacheKey = `${target.targetKey || localPath}\0${info.version || ''}`
    const extracted = await audioCache.getOrExtract(cacheKey, localPath, request.signal)
    if (extracted.kind !== 'audio') {
      return new Response(null, { status: 204, headers: { ...BASE_HEADERS, 'Cache-Control': 'private, no-store' } })
    }
    const versioned = params.get('v') === info.version
    return await serveLocalFile(request, extracted.filePath, extracted.size, extracted.mimeType, versioned, maxChunk)
  } catch (error) {
    const code = error && typeof error === 'object' ? error.code : undefined
    if (typeof code === 'string' && Object.hasOwn(FS_ERROR_STATUS, code)) {
      return fail(request.method, FS_ERROR_STATUS[code], code)
    }
    throw error
  }
}

export const inject = ['connection', 'fs']

export function apply(ctx) {
  const audioCache = createAudioCache()
  ctx.effect(() => () => { audioCache.dispose() }, 'dsh-plugin-file-view: audio cache')

  ctx.effect(() => ctx.connection.fetch.register({
    path: MEDIA_ROUTE,
    methods: ['GET', 'HEAD'],
    requestBody: 'buffered',
    fetch: (request) => serveMedia(request, ctx.fs),
  }), 'dsh-plugin-file-view: /api/file-view-media')

  ctx.effect(() => ctx.connection.fetch.register({
    path: AUDIO_ROUTE,
    methods: ['GET', 'HEAD'],
    requestBody: 'buffered',
    fetch: (request) => serveAudio(request, ctx.fs, audioCache),
  }), 'dsh-plugin-file-view: /api/file-view-audio')
}
