import { createReadStream } from 'node:fs'
import { access, open } from 'node:fs/promises'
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
  'gateway/bad-request': 400,
  'gateway/cancelled': 499,
  'workspace-file/not-found': 404,
  'workspace-file/not-regular-file': 403,
  'workspace-file/outside-workspace': 403,
  'workspace-file/too-large': 413,
  FS_NOT_FOUND: 404,
  FS_NOT_REGULAR_FILE: 403,
  FS_PERMISSION_DENIED: 403,
  FS_SANDBOX_DENIED: 403,
  FS_TOO_LARGE: 413,
  FS_ABORTED: 499,
  FS_IO_ERROR: 500,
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

function noContent() {
  return new Response(null, { status: 204, headers: { ...BASE_HEADERS, 'Cache-Control': 'private, no-store' } })
}

function mapFsError(method, error) {
  const code = error && typeof error === 'object' ? error.code : undefined
  if (typeof code === 'string' && Object.hasOwn(FS_ERROR_STATUS, code)) {
    return fail(method, FS_ERROR_STATUS[code], code)
  }
  throw error
}

// Preserve the address's own Session and any leading slashes or `..` segments.
// A URL parser would normalize the path before the Session filesystem sees it.
function sessionFile(address) {
  const match = /^dsh-resource:\/\/file\/session\/([^/?#]+)\/([^?#]+)/.exec(address)
  if (!match) return null
  try {
    const sessionId = decodeURIComponent(match[1])
    const path = decodeURIComponent(match[2])
    if (sessionId.includes('\0') || path.includes('\0')) return null
    return { sessionId, path }
  } catch {
    return null
  }
}

async function resolveAllowedFile(request, workspaceFiles) {
  const params = new URL(request.url).searchParams
  const file = sessionFile(params.get('address'))
  if (!file) return { error: fail(request.method, 400, 'session file address required') }
  const scope = await workspaceFiles.scopeOf(file.sessionId, request.signal)
  if (!scope) return { error: fail(request.method, 404, 'session not found') }
  // Use the same regular-file and final-symlink checks as the sidebar.
  const info = await workspaceFiles.stat(scope, file.path, request.signal)
  const ext = extname(info.absolutePath).toLowerCase()
  if (!Object.hasOwn(MIME_BY_EXT, ext)) {
    return { error: fail(request.method, 403, 'unsupported file type') }
  }
  const version = params.get('v')
  if (version && version !== info.version) return { error: fail(request.method, 409, 'file changed') }
  return { info, mimeType: MIME_BY_EXT[ext], versioned: Boolean(version) }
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

async function serveByteSource(request, { size, mimeType, versioned, maxChunk = MAX_CHUNK_BYTES, read, stream }) {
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
      const bytes = await read(parsed.start, length)
      headers['Content-Length'] = String(bytes.byteLength)
      if (bytes.byteLength < length && bytes.byteLength > 0) {
        headers['Content-Range'] = `bytes ${parsed.start}-${parsed.start + bytes.byteLength - 1}/${size}`
      }
      return new Response(bytes, { status: 206, headers })
    }
    return new Response(stream(parsed.start, parsed.end), { status: 206, headers })
  }

  headers['Content-Length'] = String(size)
  if (request.method === 'HEAD') return new Response(null, { status: 200, headers })
  if (size <= maxChunk) {
    const bytes = await read(0, size)
    headers['Content-Length'] = String(bytes.byteLength)
    return new Response(bytes, { status: 200, headers })
  }
  return new Response(stream(0, size - 1), { status: 200, headers })
}

async function serveLocalFile(request, filePath, size, mimeType, versioned, maxChunk = MAX_CHUNK_BYTES) {
  await access(filePath)
  return serveByteSource(request, {
    size,
    mimeType,
    versioned,
    maxChunk,
    read: (offset, length) => readLocalRange(filePath, offset, length),
    stream: (start, end) => Readable.toWeb(createReadStream(filePath, { start, end })),
  })
}

export async function serveMedia(request, { workspaceFiles, fs }, maxChunk = MAX_CHUNK_BYTES) {
  try {
    const resolved = await resolveAllowedFile(request, workspaceFiles)
    if (resolved.error) return resolved.error
    const { info, mimeType, versioned } = resolved
    if (!Number.isSafeInteger(info.bytes) || info.bytes < 0) return fail(request.method, 500, 'unavailable file size')
    const target = await fs.resolve(info.absolutePath, { signal: request.signal })
    if (fs.processPath(target) !== info.absolutePath) return fail(request.method, 409, 'file changed')
    return await serveByteSource(request, {
      size: info.bytes,
      mimeType,
      versioned,
      maxChunk,
      read: async (offset, length) => (await fs.readByteRange(target, { offset, length }, request.signal)).slice(),
      stream: (start, end) => streamRange(fs, target, start, end, request.signal, maxChunk),
    })
  } catch (error) {
    return mapFsError(request.method, error)
  }
}

export async function serveAudio(request, { workspaceFiles, fs }, audioCache, maxChunk = MAX_CHUNK_BYTES) {
  try {
    const resolved = await resolveAllowedFile(request, workspaceFiles)
    if (resolved.error) return resolved.error
    const { info, versioned } = resolved

    // An execution host can have a different file at the same absolute path.
    // Only send a verified Host path to the local decoder.
    const localPath = info.absolutePath
    if (!isAbsolute(localPath)) return noContent()
    const mapped = fs.processPathFromHostPath(localPath)
    if (mapped === undefined) return noContent()
    const target = await fs.resolve(mapped, { signal: request.signal })
    if (fs.processPath(target) !== localPath) return noContent()
    if (!(await access(localPath).then(() => true, () => false))) return noContent()

    const cacheKey = `${target.targetKey}\0${info.version}`
    for (let attempt = 0; attempt < 2; attempt++) {
      const extracted = await audioCache.getOrExtract(cacheKey, localPath, request.signal)
      if (extracted.kind !== 'audio') return noContent()
      try {
        return await serveLocalFile(request, extracted.filePath, extracted.size, extracted.mimeType, versioned, maxChunk)
      } catch (err) {
        if (err?.code === 'ENOENT') {
          audioCache.invalidate?.(cacheKey)
          if (attempt === 0) continue
          return noContent()
        }
        throw err
      }
    }
    return noContent()
  } catch (error) {
    return mapFsError(request.method, error)
  }
}

export const inject = ['connection', 'workspaceFiles', 'fs']

export function apply(ctx) {
  const audioCache = createAudioCache()
  ctx.effect(() => () => audioCache.dispose(), 'dsh-plugin-file-view: audio cache')

  ctx.effect(() => ctx.connection.fetch.register({
    path: MEDIA_ROUTE,
    methods: ['GET', 'HEAD'],
    requestBody: 'buffered',
    fetch: (request) => serveMedia(request, ctx),
  }), 'dsh-plugin-file-view: /api/file-view-media')

  ctx.effect(() => ctx.connection.fetch.register({
    path: AUDIO_ROUTE,
    methods: ['GET', 'HEAD'],
    requestBody: 'buffered',
    fetch: (request) => serveAudio(request, ctx, audioCache),
  }), 'dsh-plugin-file-view: /api/file-view-audio')
}
