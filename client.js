window.__ModuleLoader__.load({
  id: 'dsh-plugin-file-view',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useMemo, useRef, useState } = React

    const NS = 'fileView'
    const MEDIA_ENDPOINT = 'api/file-view-media'
    const AUDIO_ENDPOINT = 'api/file-view-audio'
    const VIDEO_EXTS = ['mp4', 'webm', 'ogv', 'mov', 'm4v', 'mkv', 'avi', '3gp']
    // Containers commonly carrying AAC/AC3 audio that stock Electron's open-source ffmpeg.dll cannot decode.
    const PROPRIETARY_AUDIO_EXTS = new Set(['mp4', 'm4v', 'mov', 'mkv', 'avi', '3gp'])

    const LOCALES = {
      en: {
        videoTitle: 'Video',
        loading: 'Loading preview...',
        unsupported: 'Unable to play this video. The container or codec may not be supported by this browser.',
        retry: 'Retry',
        duration: 'Duration',
        resolution: 'Resolution',
        size: 'Size',
        audioPreparing: 'Preparing audio...',
        audioCompat: 'Compat audio',
        mute: 'Mute',
        unmute: 'Unmute',
        volume: 'Volume',
      },
      zh: {
        videoTitle: '视频',
        loading: '正在加载预览...',
        unsupported: '无法播放该视频，当前浏览器可能不支持此封装或编码格式。',
        retry: '重试',
        duration: '时长',
        resolution: '分辨率',
        size: '大小',
        audioPreparing: '音频解码中...',
        audioCompat: '兼容音轨',
        mute: '静音',
        unmute: '取消静音',
        volume: '音量',
      },
    }

    function runtimeSupportsAac() {
      try {
        const v = document.createElement('video')
        return v.canPlayType('audio/mp4; codecs="mp4a.40.2"') !== ''
      } catch {
        return true
      }
    }

    const SUPPORTS_AAC = runtimeSupportsAac()

    function extOf(filePath) {
      if (!filePath) return ''
      const base = filePath.replace(/\\/g, '/').split('/').pop() || ''
      const dot = base.lastIndexOf('.')
      return dot > 0 ? base.slice(dot + 1).toLowerCase() : ''
    }

    function buildRouteUrl(endpoint, absolutePath, version, revision) {
      if (!absolutePath) return undefined
      const base = document.baseURI
      if (!/^https?:/i.test(base) && !base.startsWith('dsh-app://app/')) return undefined
      const params = new URLSearchParams({ path: absolutePath, rev: String(revision) })
      if (version) params.set('v', version)
      return new URL(`${endpoint}?${params.toString()}`, base).href
    }

    function formatDuration(seconds) {
      if (!Number.isFinite(seconds) || seconds < 0) return null
      const total = Math.floor(seconds)
      const hrs = Math.floor(total / 3600)
      const mins = Math.floor((total % 3600) / 60)
      const secs = total % 60
      const pad = (n) => String(n).padStart(2, '0')
      return hrs > 0 ? `${hrs}:${pad(mins)}:${pad(secs)}` : `${mins}:${pad(secs)}`
    }

    function formatBytes(bytes) {
      if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return null
      const units = ['B', 'KB', 'MB', 'GB']
      let value = bytes
      let idx = 0
      while (value >= 1024 && idx < units.length - 1) {
        value /= 1024
        idx += 1
      }
      return `${value >= 10 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`
    }

    function VideoBody(props) {
      const { content, resourceAddress, t, useResource } = props
      const meta = useResource(resourceAddress)
      const request = content && content.kind === 'renderer' ? content : undefined
      const absolutePath = meta && meta.value ? meta.value.absolutePath : undefined
      const version = meta && meta.value ? meta.value.version : undefined
      const fileBytes = meta && meta.value ? meta.value.bytes : undefined
      const revision = request ? request.revision : 0

      const mediaUrl = useMemo(
        () => buildRouteUrl(MEDIA_ENDPOINT, absolutePath, version, revision),
        [absolutePath, version, revision],
      )
      const audioUrl = useMemo(
        () => buildRouteUrl(AUDIO_ENDPOINT, absolutePath, version, revision),
        [absolutePath, version, revision],
      )

      const preEnableAudio = useMemo(
        () => !SUPPORTS_AAC && PROPRIETARY_AUDIO_EXTS.has(extOf(absolutePath)),
        [absolutePath],
      )

      const videoRef = useRef(null)
      const audioRef = useRef(null)
      const nativeAudioRef = useRef(false)

      const [info, setInfo] = useState(null)
      const [failed, setFailed] = useState(false)
      const [wantAudioUrl, setWantAudioUrl] = useState(null)
      // 'idle' | 'loading' | 'ready' | 'none'
      const [audioState, setAudioState] = useState('idle')
      const [volume, setVolume] = useState(1)
      const [muted, setMuted] = useState(false)
      const wantAudio = preEnableAudio || wantAudioUrl === mediaUrl

      useEffect(() => {
        nativeAudioRef.current = false
        setInfo(null)
        setFailed(false)
        setAudioState('idle')
      }, [mediaUrl])

      // Probe /api/file-view-audio via HEAD so silent videos (204) never trigger media errors.
      useEffect(() => {
        if (failed || !wantAudio || !audioUrl || nativeAudioRef.current) return
        const controller = new AbortController()
        setAudioState('loading')
        fetch(audioUrl, { method: 'HEAD', signal: controller.signal })
          .then((res) => {
            if (controller.signal.aborted) return
            setAudioState(res.status === 200 || res.status === 206 ? 'ready' : 'none')
          })
          .catch(() => {
            if (!controller.signal.aborted) setAudioState('none')
          })
        return () => { controller.abort() }
      }, [failed, wantAudio, audioUrl])

      useEffect(() => {
        const audio = audioRef.current
        if (!audio) return
        audio.volume = volume
        audio.muted = muted
      }, [volume, muted, audioState])

      function syncPlay() {
        const video = videoRef.current
        const audio = audioRef.current
        if (!video || !audio || nativeAudioRef.current) return
        if (Number.isFinite(audio.duration) && video.currentTime >= audio.duration) return
        audio.volume = volume
        audio.muted = muted
        audio.playbackRate = video.playbackRate || 1
        if (Math.abs(audio.currentTime - video.currentTime) > 0.12) {
          try { audio.currentTime = video.currentTime } catch {}
        }
        audio.play().catch(() => {})
      }

      function syncPause() {
        const audio = audioRef.current
        if (audio && !audio.paused) audio.pause()
      }

      function syncTime() {
        const video = videoRef.current
        const audio = audioRef.current
        if (!video || !audio || nativeAudioRef.current) return false
        try { audio.currentTime = video.currentTime } catch {}
        return true
      }

      if (!request) return null

      if (!mediaUrl) {
        return h('div', { style: centerBoxStyle },
          h('p', { style: statusTextStyle }, t('loading')),
        )
      }

      if (failed) {
        return h('div', { style: centerBoxStyle, role: 'alert' },
          h('p', { style: statusTextStyle }, t('unsupported')),
          h('button', {
            type: 'button',
            onClick: () => { setFailed(false); request.reload() },
            style: retryButtonStyle,
          }, t('retry')),
        )
      }

      const metaParts = []
      if (info && info.width && info.height) metaParts.push(`${t('resolution')}: ${info.width}×${info.height}`)
      const dur = info ? formatDuration(info.duration) : null
      if (dur) metaParts.push(`${t('duration')}: ${dur}`)
      const sz = formatBytes(fileBytes)
      if (sz) metaParts.push(`${t('size')}: ${sz}`)
      if (audioState === 'loading') metaParts.push(t('audioPreparing'))
      else if (audioState === 'ready') metaParts.push(t('audioCompat'))

      const showAudioControls = audioState === 'ready'

      return h('div', { style: containerStyle, 'data-file-view-viewer': 'video' },
        h('div', { style: stageStyle },
          h('video', {
            ref: videoRef,
            key: mediaUrl,
            src: mediaUrl,
            controls: true,
            preload: 'metadata',
            playsInline: true,
            style: videoStyle,
            onLoadedMetadata: (e) => {
              const el = e.currentTarget
              setInfo({ width: el.videoWidth, height: el.videoHeight, duration: el.duration })
              if (version) request.loaded(version)
            },
            onPlay: syncPlay,
            onPlaying: syncPlay,
            onPause: syncPause,
            onWaiting: syncPause,
            onEnded: syncPause,
            onSeeking: syncTime,
            onSeeked: () => {
              if (syncTime() && videoRef.current && !videoRef.current.paused) syncPlay()
            },
            onRateChange: () => {
              const video = videoRef.current
              const audio = audioRef.current
              if (video && audio) audio.playbackRate = video.playbackRate || 1
            },
            onVolumeChange: () => {
              const video = videoRef.current
              if (!video) return
              setVolume(video.volume)
              setMuted(video.muted)
            },
            onTimeUpdate: () => {
              const video = videoRef.current
              if (!video) return
              const decoded = video.webkitAudioDecodedByteCount
              if (typeof decoded === 'number' && decoded > 0) {
                // Native video audio is active; disable companion track to avoid echo.
                if (!nativeAudioRef.current) {
                  nativeAudioRef.current = true
                  syncPause()
                  setAudioState('none')
                }
                return
              }
              if (!wantAudio && audioState === 'idle' && !video.paused && video.currentTime > 0.35
                && typeof decoded === 'number' && decoded === 0) {
                setWantAudioUrl(mediaUrl)
                return
              }
              const audio = audioRef.current
              if (audio && !video.paused && !audio.paused && Math.abs(audio.currentTime - video.currentTime) > 0.25) {
                try { audio.currentTime = video.currentTime } catch {}
              }
            },
            onError: () => {
              setFailed(true)
              request.failed()
            },
          }),
          showAudioControls && h('audio', {
            ref: audioRef,
            key: audioUrl,
            src: audioUrl,
            preload: 'auto',
            style: { display: 'none' },
            onCanPlay: () => {
              const video = videoRef.current
              if (video && !video.paused) syncPlay()
            },
            onError: () => {
              setAudioState('none')
            },
          }),
        ),
        (metaParts.length > 0 || showAudioControls) && h('div', { style: metaBarStyle },
          h('span', { style: metaTextStyle }, metaParts.join('  ·  ')),
          showAudioControls && h('div', { style: audioControlStyle },
            h('button', {
              type: 'button',
              title: muted || volume === 0 ? t('unmute') : t('mute'),
              'aria-label': muted || volume === 0 ? t('unmute') : t('mute'),
              onClick: () => {
                const nextMuted = !muted
                const nextVol = !nextMuted && volume === 0 ? 1 : volume
                setMuted(nextMuted)
                if (nextVol !== volume) setVolume(nextVol)
                if (videoRef.current) {
                  videoRef.current.muted = nextMuted
                  videoRef.current.volume = nextVol
                }
              },
              style: muteButtonStyle,
            }, muted || volume === 0 ? '🔇' : '🔊'),
            h('input', {
              type: 'range',
              min: 0,
              max: 1,
              step: 0.05,
              value: muted ? 0 : volume,
              'aria-label': t('volume'),
              onChange: (e) => {
                const next = Number(e.currentTarget.value)
                setVolume(next)
                setMuted(next === 0)
                if (videoRef.current) {
                  videoRef.current.volume = next
                  videoRef.current.muted = next === 0
                }
              },
              style: volumeSliderStyle,
            }),
          ),
        ),
      )
    }

    const containerStyle = {
      display: 'flex',
      flexDirection: 'column',
      height: '100%',
      minHeight: 0,
      boxSizing: 'border-box',
      padding: '12px',
      gap: '8px',
      background: 'var(--dsw-alias-bg-layer-1)',
      color: 'var(--dsw-alias-label-primary)',
    }

    const stageStyle = {
      flex: '1 1 auto',
      minHeight: 0,
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      overflow: 'hidden',
      borderRadius: '8px',
      background: 'var(--dsw-alias-bg-layer-2)',
      border: '0.5px solid var(--dsw-alias-border-l2)',
    }

    const videoStyle = {
      maxWidth: '100%',
      maxHeight: '100%',
      width: 'auto',
      height: 'auto',
      display: 'block',
      outline: 'none',
      borderRadius: '6px',
    }

    const metaBarStyle = {
      flex: '0 0 auto',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: '10px',
      fontSize: '12px',
      lineHeight: 1.4,
      color: 'var(--dsw-alias-label-secondary)',
      fontFamily: 'var(--dsw-font-sans, system-ui, sans-serif)',
      minWidth: 0,
    }

    const metaTextStyle = {
      whiteSpace: 'nowrap',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
      minWidth: 0,
    }

    const audioControlStyle = {
      flex: '0 0 auto',
      display: 'flex',
      alignItems: 'center',
      gap: '6px',
    }

    const muteButtonStyle = {
      padding: '2px 5px',
      fontSize: '12px',
      lineHeight: 1,
      borderRadius: '4px',
      cursor: 'pointer',
      border: '0.5px solid var(--dsw-alias-border-l2)',
      background: 'var(--dsw-alias-bg-layer-2)',
      color: 'var(--dsw-alias-label-primary)',
    }

    const volumeSliderStyle = {
      width: '72px',
      cursor: 'pointer',
      accentColor: 'var(--dsw-alias-label-primary)',
    }

    const centerBoxStyle = {
      display: 'flex',
      flexDirection: 'column',
      alignItems: 'center',
      justifyContent: 'center',
      gap: '10px',
      height: '100%',
      padding: '24px',
      boxSizing: 'border-box',
      textAlign: 'center',
    }

    const statusTextStyle = {
      margin: 0,
      fontSize: '13px',
      color: 'var(--dsw-alias-label-secondary)',
      fontFamily: 'var(--dsw-font-sans, system-ui, sans-serif)',
      maxWidth: '360px',
      whiteSpace: 'normal',
    }

    const retryButtonStyle = {
      padding: '5px 12px',
      fontSize: '12px',
      borderRadius: '6px',
      cursor: 'pointer',
      border: '1px solid var(--dsw-alias-border-l2)',
      background: 'var(--dsw-alias-bg-layer-2)',
      color: 'var(--dsw-alias-label-primary)',
    }

    // Extensible viewer table: append entries here to support more file formats.
    const VIEWERS = [
      {
        id: 'dsh-plugin-file-view/video',
        extensions: VIDEO_EXTS,
        binaryExtensions: VIDEO_EXTS,
        loading: 'renderer',
        titleKey: 'videoTitle',
        Component: VideoBody,
      },
    ]

    return {
      inject: ['slots', 'locale', 'documentPreviews'],
      apply(ctx) {
        const t = ctx.locale.bind(NS)
        ctx.effect(() => ctx.locale.register(NS, LOCALES), 'file-view: locales')

        for (const viewer of VIEWERS) {
          ctx.effect(() => ctx.documentPreviews.register({
            id: viewer.id,
            extensions: viewer.extensions,
            binaryExtensions: viewer.binaryExtensions,
            priority: 'extension',
            title: () => t(viewer.titleKey),
            loading: viewer.loading,
            wrap: false,
          }), `file-view: meta ${viewer.id}`)

          ctx.effect(() => ctx.slots.inject('sidebar.right.tab.document', () => ctx.slots.register({
            name: 'sidebar.right.tab.document',
            key: viewer.id,
            locale: NS,
          }, viewer.Component)), `file-view: slot ${viewer.id}`)
        }
      },
    }
  },
})
