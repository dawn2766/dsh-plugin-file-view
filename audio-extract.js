import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const WIN_ROOT = process.env.SystemRoot || process.env.WINDIR || 'C:\\Windows'
const CSC_PATHS = [
  join(WIN_ROOT, 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
  join(WIN_ROOT, 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
]

const MF_HELPER_VERSION = 'v1'
const DEFAULT_EXEC_TIMEOUT_MS = 60_000

// Minimal Windows Media Foundation audio extractor (decodes AAC/MP3/AC3/WMA/etc. -> 16-bit PCM WAV).
// Exit codes: 0 = ok, 2 = no audio stream in file, 1 = other failure.
const MF_CS_SOURCE = `
using System;
using System.IO;
using System.Runtime.InteropServices;

static class Program {
  const uint MF_VERSION = 0x00020070;
  const uint MF_SOURCE_READER_ALL_STREAMS = 0xFFFFFFFE;
  const uint MF_SOURCE_READER_FIRST_AUDIO_STREAM = 0xFFFFFFFD;
  const uint MF_SOURCE_READERF_ENDOFSTREAM = 0x00000002;
  const int MF_E_INVALIDSTREAMNUMBER = unchecked((int)0xC00D36B3);

  static readonly Guid MF_MT_MAJOR_TYPE = new Guid("48eba18e-f8c9-4687-bf11-0a74c9f96a8f");
  static readonly Guid MF_MT_SUBTYPE = new Guid("f7e34c9a-42e8-4714-b74b-cb29d72c35e5");
  static readonly Guid MF_MT_AUDIO_NUM_CHANNELS = new Guid("37e48bf5-645e-4c5b-89de-ada9e29b696a");
  static readonly Guid MF_MT_AUDIO_SAMPLES_PER_SECOND = new Guid("5faeeae7-0290-4c31-9e8a-c534f68d9dba");
  static readonly Guid MF_MT_AUDIO_BITS_PER_SAMPLE = new Guid("f2deb57f-40fa-4764-aa33-ed4f2d1ff669");
  static readonly Guid MFMediaType_Audio = new Guid("73647561-0000-0010-8000-00aa00389b71");
  static readonly Guid MFAudioFormat_PCM = new Guid("00000001-0000-0010-8000-00aa00389b71");

  [DllImport("mfplat.dll", ExactSpelling = true)]
  static extern int MFStartup(uint version, uint flags);

  [DllImport("mfplat.dll", ExactSpelling = true)]
  static extern int MFShutdown();

  [DllImport("mfplat.dll", ExactSpelling = true)]
  static extern int MFCreateMediaType(out IMFMediaType ppMFType);

  [DllImport("mfreadwrite.dll", ExactSpelling = true, CharSet = CharSet.Unicode)]
  static extern int MFCreateSourceReaderFromURL(string pwszURL, IntPtr pAttributes, out IMFSourceReader ppSourceReader);

  [ComImport, Guid("44AE0FA8-EA31-4109-8D2E-4CAE4997C555"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMFMediaType {
    void _01(); void _02(); void _03(); void _04();
    [PreserveSig] int GetUINT32(ref Guid guidKey, out uint punValue);
    void _06(); void _07(); void _08(); void _09(); void _10();
    void _11(); void _12(); void _13(); void _14(); void _15();
    void _16(); void _17(); void _18();
    [PreserveSig] int SetUINT32(ref Guid guidKey, uint unValue);
    void _20(); void _21();
    [PreserveSig] int SetGUID(ref Guid guidKey, ref Guid guidValue);
    void _23(); void _24(); void _25(); void _26(); void _27(); void _28(); void _29(); void _30();
  }

  [ComImport, Guid("045FA593-8799-42B8-BC8D-8968C6453507"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMFMediaBuffer {
    [PreserveSig] int Lock(out IntPtr ppbBuffer, out uint pcbMaxLength, out uint pcbCurrentLength);
    [PreserveSig] int Unlock();
    [PreserveSig] int GetCurrentLength(out uint pcbCurrentLength);
    [PreserveSig] int SetCurrentLength(uint cbCurrentLength);
    [PreserveSig] int GetMaxLength(out uint pcbMaxLength);
  }

  [ComImport, Guid("C40A00F2-B93A-4D80-AE8C-5A1C634F58E4"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMFSample {
    void _01(); void _02(); void _03(); void _04(); void _05();
    void _06(); void _07(); void _08(); void _09(); void _10();
    void _11(); void _12(); void _13(); void _14(); void _15();
    void _16(); void _17(); void _18(); void _19(); void _20();
    void _21(); void _22(); void _23(); void _24(); void _25();
    void _26(); void _27(); void _28(); void _29(); void _30();
    void _31(); void _32(); void _33(); void _34(); void _35();
    void _36(); void _37(); void _38();
    [PreserveSig] int ConvertToContiguousBuffer(out IMFMediaBuffer ppBuffer);
  }

  [ComImport, Guid("70AE66F2-C809-4E4F-8915-BDCB406B7993"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IMFSourceReader {
    void _01();
    [PreserveSig] int SetStreamSelection(uint dwStreamIndex, [MarshalAs(UnmanagedType.Bool)] bool fSelected);
    void _03();
    [PreserveSig] int GetCurrentMediaType(uint dwStreamIndex, out IMFMediaType ppMediaType);
    [PreserveSig] int SetCurrentMediaType(uint dwStreamIndex, IntPtr pdwReserved, IMFMediaType pMediaType);
    void _06();
    [PreserveSig] int ReadSample(uint dwStreamIndex, uint dwControlFlags, out uint pdwActualStreamIndex, out uint pdwStreamFlags, out long pllTimestamp, out IMFSample ppSample);
  }

  static int Main(string[] args) {
    if (args.Length < 2) return 1;
    string inputPath = args[0];
    string outputPath = args[1];
    int hr = MFStartup(MF_VERSION, 0);
    if (hr < 0) return 1;
    try {
      IMFSourceReader reader;
      hr = MFCreateSourceReaderFromURL(inputPath, IntPtr.Zero, out reader);
      if (hr < 0) return 1;
      try {
        reader.SetStreamSelection(MF_SOURCE_READER_ALL_STREAMS, false);
        hr = reader.SetStreamSelection(MF_SOURCE_READER_FIRST_AUDIO_STREAM, true);
        if (hr == MF_E_INVALIDSTREAMNUMBER) return 2;
        if (hr < 0) return 1;

        IMFMediaType partial;
        hr = MFCreateMediaType(out partial);
        if (hr < 0) return 1;
        try {
          Guid kMajor = MF_MT_MAJOR_TYPE, vAudio = MFMediaType_Audio;
          Guid kSub = MF_MT_SUBTYPE, vPcm = MFAudioFormat_PCM;
          Guid kBits = MF_MT_AUDIO_BITS_PER_SAMPLE;
          partial.SetGUID(ref kMajor, ref vAudio);
          partial.SetGUID(ref kSub, ref vPcm);
          partial.SetUINT32(ref kBits, 16);
          hr = reader.SetCurrentMediaType(MF_SOURCE_READER_FIRST_AUDIO_STREAM, IntPtr.Zero, partial);
          if (hr == MF_E_INVALIDSTREAMNUMBER) return 2;
          if (hr < 0) return 1;
        } finally {
          Marshal.ReleaseComObject(partial);
        }

        IMFMediaType actual;
        hr = reader.GetCurrentMediaType(MF_SOURCE_READER_FIRST_AUDIO_STREAM, out actual);
        if (hr < 0) return 1;
        uint channels = 2, sampleRate = 48000, bits = 16;
        try {
          Guid kCh = MF_MT_AUDIO_NUM_CHANNELS, kSr = MF_MT_AUDIO_SAMPLES_PER_SECOND, kB = MF_MT_AUDIO_BITS_PER_SAMPLE;
          actual.GetUINT32(ref kCh, out channels);
          actual.GetUINT32(ref kSr, out sampleRate);
          actual.GetUINT32(ref kB, out bits);
        } finally {
          Marshal.ReleaseComObject(actual);
        }
        if (channels == 0 || sampleRate == 0 || bits == 0) return 1;

        long dataBytes = 0;
        byte[] copyBuf = new byte[65536];
        using (var fs = new FileStream(outputPath, FileMode.Create, FileAccess.Write, FileShare.Read))
        using (var bw = new BinaryWriter(fs)) {
          bw.Write(new byte[44]);
          while (true) {
            uint actualIdx, flags;
            long ts;
            IMFSample sample;
            hr = reader.ReadSample(MF_SOURCE_READER_FIRST_AUDIO_STREAM, 0, out actualIdx, out flags, out ts, out sample);
            if (hr < 0) return 1;
            if (sample != null) {
              try {
                IMFMediaBuffer buf;
                hr = sample.ConvertToContiguousBuffer(out buf);
                if (hr >= 0 && buf != null) {
                  try {
                    IntPtr ptr;
                    uint maxLen, curLen;
                    if (buf.Lock(out ptr, out maxLen, out curLen) >= 0) {
                      try {
                        if (curLen > 0) {
                          if (copyBuf.Length < curLen) copyBuf = new byte[curLen];
                          Marshal.Copy(ptr, copyBuf, 0, (int)curLen);
                          fs.Write(copyBuf, 0, (int)curLen);
                          dataBytes += curLen;
                        }
                      } finally {
                        buf.Unlock();
                      }
                    }
                  } finally {
                    Marshal.ReleaseComObject(buf);
                  }
                }
              } finally {
                Marshal.ReleaseComObject(sample);
              }
            }
            if ((flags & MF_SOURCE_READERF_ENDOFSTREAM) != 0) break;
          }
          if (dataBytes == 0) return 2;
          uint clampedData = dataBytes > uint.MaxValue - 36 ? uint.MaxValue - 36 : (uint)dataBytes;
          ushort blockAlign = (ushort)(channels * (bits / 8));
          uint byteRate = sampleRate * blockAlign;
          fs.Seek(0, SeekOrigin.Begin);
          bw.Write(new char[] { 'R', 'I', 'F', 'F' });
          bw.Write((uint)(36 + clampedData));
          bw.Write(new char[] { 'W', 'A', 'V', 'E' });
          bw.Write(new char[] { 'f', 'm', 't', ' ' });
          bw.Write((uint)16);
          bw.Write((ushort)1);
          bw.Write((ushort)channels);
          bw.Write((uint)sampleRate);
          bw.Write((uint)byteRate);
          bw.Write((ushort)blockAlign);
          bw.Write((ushort)bits);
          bw.Write(new char[] { 'd', 'a', 't', 'a' });
          bw.Write((uint)clampedData);
        }
        return 0;
      } finally {
        Marshal.ReleaseComObject(reader);
      }
    } finally {
      MFShutdown();
    }
  }
}
`

function abortError() {
  return Object.assign(new Error('aborted'), { code: 'FS_ABORTED' })
}

function runExec(cmd, args, signal, timeout = DEFAULT_EXEC_TIMEOUT_MS) {
  return new Promise((resolve) => {
    execFile(cmd, args, { windowsHide: true, signal, timeout, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) return resolve({ code: 0, stdout, stderr })
      if (err.code === 'ENOENT') return resolve({ code: -1, notFound: true, stdout, stderr })
      if (err.name === 'AbortError') return resolve({ code: -2, aborted: true, stdout, stderr })
      resolve({ code: typeof err.code === 'number' ? err.code : 1, stdout, stderr })
    })
  })
}

async function runExtractor(cmd, args, outPath, mimeType, minBytes, signal) {
  const res = await runExec(cmd, args, signal)
  if (res.aborted) {
    await unlink(outPath).catch(() => {})
    throw abortError()
  }
  if (res.code === 0) {
    const st = await stat(outPath).catch(() => null)
    if (st && st.size > minBytes) {
      return { ok: true, result: { kind: 'audio', filePath: outPath, mimeType, size: st.size } }
    }
  }
  await unlink(outPath).catch(() => {})
  return { ok: false, res }
}

let mfHelperPromise = null

async function ensureWinMfHelper() {
  const exePath = join(tmpdir(), `dsh-file-view-mf-audio-${MF_HELPER_VERSION}.exe`)
  if (existsSync(exePath)) return exePath
  const csc = CSC_PATHS.find((p) => existsSync(p))
  if (!csc) return null
  if (!mfHelperPromise) {
    mfHelperPromise = (async () => {
      const csPath = join(tmpdir(), `dsh-file-view-mf-audio-${MF_HELPER_VERSION}-${process.pid}.cs`)
      const tmpExe = join(tmpdir(), `dsh-file-view-mf-audio-${MF_HELPER_VERSION}-${process.pid}.exe`)
      try {
        await writeFile(csPath, MF_CS_SOURCE, 'utf8')
        const res = await runExec(csc, ['/nologo', '/optimize+', '/target:exe', `/out:${tmpExe}`, csPath])
        if (res.code !== 0 || !existsSync(tmpExe)) return null
        try {
          await rename(tmpExe, exePath)
          return exePath
        } catch {
          if (existsSync(exePath)) {
            await unlink(tmpExe).catch(() => {})
            return exePath
          }
          return tmpExe
        }
      } finally {
        await unlink(csPath).catch(() => {})
        if (existsSync(exePath)) await unlink(tmpExe).catch(() => {})
      }
    })().finally(() => { mfHelperPromise = null })
  }
  return mfHelperPromise
}

export async function extractAudioTrack(inputPath, outputBase, signal) {
  // 1. Prefer ffmpeg if present on PATH (compact Opus in Ogg, natively supported by stock Electron).
  const oggPath = `${outputBase}.ogg`
  const ff = await runExtractor('ffmpeg', [
    '-v', 'error', '-y', '-i', inputPath,
    '-vn', '-map', '0:a:0', '-c:a', 'libopus', '-b:a', '96k',
    oggPath,
  ], oggPath, 'audio/ogg', 0, signal)
  if (ff.ok) return ff.result
  if (!ff.res.notFound && /matches no streams|does not contain any stream/i.test(ff.res.stderr || '')) {
    return { kind: 'no-audio' }
  }

  // 2. Windows built-in Media Foundation decoder (zero external dependencies).
  if (process.platform === 'win32') {
    const helper = await ensureWinMfHelper()
    if (!helper) return { kind: 'unsupported' }
    const wavPath = `${outputBase}.wav`
    const mf = await runExtractor(helper, [inputPath, wavPath], wavPath, 'audio/wav', 44, signal)
    if (mf.ok) return mf.result
    return mf.res.code === 2 ? { kind: 'no-audio' } : { kind: 'unsupported' }
  }

  // 3. macOS built-in afconvert decoder.
  if (process.platform === 'darwin') {
    const wavPath = `${outputBase}.wav`
    const af = await runExtractor('afconvert', ['-f', 'WAVE', '-d', 'LEI16', inputPath, wavPath], wavPath, 'audio/wav', 44, signal)
    if (af.ok) return af.result
  }

  return { kind: 'unsupported' }
}

// Bounded LRU cache of extracted audio files in os.tmpdir(), cleaned up on eviction and dispose.
export function createAudioCache(maxEntries = 6, extract = extractAudioTrack) {
  const entries = new Map()
  const inflight = new Map()
  let cacheDir = null
  let dirPromise = null
  let disposed = false

  async function ensureDir() {
    if (cacheDir) return cacheDir
    if (!dirPromise) {
      dirPromise = mkdtemp(join(tmpdir(), 'dsh-file-view-audio-')).then((dir) => {
        cacheDir = dir
        return dir
      })
    }
    return dirPromise
  }

  function waitOnTask(task, signal) {
    if (disposed || signal?.aborted) return Promise.reject(abortError())
    task.waiters += 1
    return new Promise((resolve, reject) => {
      let settled = false
      const onAbort = () => {
        if (settled) return
        settled = true
        task.waiters -= 1
        if (task.waiters === 0) task.controller.abort()
        reject(abortError())
      }
      signal?.addEventListener('abort', onAbort, { once: true })
      task.promise.then(
        (val) => {
          if (settled) return
          settled = true
          signal?.removeEventListener('abort', onAbort)
          resolve(val)
        },
        (err) => {
          if (settled) return
          settled = true
          signal?.removeEventListener('abort', onAbort)
          reject(err)
        },
      )
    })
  }

  async function getOrExtract(key, inputPath, signal) {
    if (disposed || signal?.aborted) throw abortError()
    if (entries.has(key)) {
      const hit = entries.get(key)
      entries.delete(key)
      entries.set(key, hit)
      return hit
    }
    if (inflight.has(key)) return waitOnTask(inflight.get(key), signal)

    const controller = new AbortController()
    const task = { controller, waiters: 0, promise: null }
    task.promise = (async () => {
      const dir = await ensureDir()
      if (disposed || controller.signal.aborted) throw abortError()
      const hash = createHash('sha256').update(key).digest('hex').slice(0, 16)
      const result = await extract(inputPath, join(dir, hash), controller.signal)
      if (disposed) {
        if (result?.filePath) await unlink(result.filePath).catch(() => {})
        throw abortError()
      }
      if (result.kind === 'audio' || result.kind === 'no-audio') {
        entries.set(key, result)
        while (entries.size > maxEntries) {
          const [oldKey, oldVal] = entries.entries().next().value
          entries.delete(oldKey)
          if (oldVal.filePath) await unlink(oldVal.filePath).catch(() => {})
        }
      }
      return result
    })().finally(() => { inflight.delete(key) })
    task.promise.catch(() => {})

    inflight.set(key, task)
    return waitOnTask(task, signal)
  }

  function invalidate(key) {
    const old = entries.get(key)
    if (!old) return
    entries.delete(key)
    if (old.filePath) unlink(old.filePath).catch(() => {})
  }

  async function dispose() {
    disposed = true
    for (const task of inflight.values()) task.controller.abort()
    inflight.clear()
    entries.clear()
    const dir = cacheDir || (dirPromise ? await dirPromise.catch(() => null) : null)
    if (dir) await rm(dir, { recursive: true, force: true }).catch(() => {})
  }

  return { getOrExtract, invalidate, dispose }
}
