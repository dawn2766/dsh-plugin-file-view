window.__ModuleLoader__.load({
  id: 'dsh-plugin-file-view',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useMemo, useState } = React

    const NS = 'fileView'
    const MEDIA_ENDPOINT = 'api/file-view-media'

    const LOCALES = {
      en: {
        videoTitle: 'Video',
        loading: 'Loading preview...',
        unsupported: 'Unable to play this video. The container or codec may not be supported by this browser.',
        retry: 'Retry',
        duration: 'Duration',
        resolution: 'Resolution',
        size: 'Size',
      },
      zh: {
        videoTitle: '视频',
        loading: '正在加载预览...',
        unsupported: '无法播放该视频，当前浏览器可能不支持此封装或编码格式。',
        retry: '重试',
        duration: '时长',
        resolution: '分辨率',
        size: '大小',
      },
    }

    function buildMediaUrl(absolutePath, version, revision) {
      if (!absolutePath) return undefined
      const base = document.baseURI
      if (!/^https?:/i.test(base) && !base.startsWith('dsh-app://app/')) return undefined
      const params = new URLSearchParams({ path: absolutePath, rev: String(revision) })
      if (version) params.set('v', version)
      return new URL(`${MEDIA_ENDPOINT}?${params.toString()}`, base).href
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
        () => buildMediaUrl(absolutePath, version, revision),
        [absolutePath, version, revision],
      )
      const [info, setInfo] = useState(null)
      const [failed, setFailed] = useState(false)

      useEffect(() => {
        setInfo(null)
        setFailed(false)
      }, [mediaUrl])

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

      return h('div', { style: containerStyle, 'data-file-view-viewer': 'video' },
        h('div', { style: stageStyle },
          h('video', {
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
            onError: () => {
              setFailed(true)
              request.failed()
            },
          }),
        ),
        metaParts.length > 0 && h('div', { style: metaBarStyle }, metaParts.join('  ·  ')),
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
      fontSize: '12px',
      lineHeight: 1.4,
      color: 'var(--dsw-alias-label-secondary)',
      fontFamily: 'var(--dsw-font-sans, system-ui, sans-serif)',
      whiteSpace: 'nowrap',
      overflow: 'hidden',
      textOverflow: 'ellipsis',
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
        extensions: ['mp4', 'webm', 'ogv', 'mov', 'm4v', 'mkv', 'avi', '3gp'],
        binaryExtensions: ['mp4', 'webm', 'ogv', 'mov', 'm4v', 'mkv', 'avi', '3gp'],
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
