# dsh-plugin-file-view

[简体中文](./README.md) | English

A lightweight, zero-dependency, extensible DeepSeek Harness (DSH) plugin that adds previews for more file formats in the right Sidebar.

**Requirements:** Plugin `0.3.0` targets DSH `^0.4.0-alpha.1` (the 0.4 series starting at `0.4.0-alpha.1`). DSH 0.3 and earlier are not supported.

## Supported Formats

- **Video**: `.mp4`, `.webm`, `.ogv`, `.mov`, `.m4v`, `.mkv`, `.avi`, `.3gp`. Playback depends on the codecs supported by your browser or Electron.

Click a video in the Files sidebar to play, pause, or seek. With automatic refresh paused, file change notifications do not reset the player. Use Reload in the preview toolbar to load the new version.

Video and companion audio stream over authenticated DSH HTTP Range routes. Both routes resolve files through the session named by the preview resource; a bare `path` parameter is no longer accepted. If an audio codec such as AAC is missing, the plugin tries `ffmpeg`, Windows Media Foundation, or macOS `afconvert` only for files that DSH can map to the local host. Native playback still works without a local mapping.

## Install

In DSH **Plugins** → **Add plugin**, install from npm:

```text
dsh-plugin-file-view
```

Or install directly from GitHub:

```text
github:dawn2766/dsh-plugin-file-view
```

## Extending with More Formats

1. Add MIME types (if served over `/api/file-view-media`) to `MIME_BY_EXT` in `index.js`.
2. Append a viewer entry `{ id, extensions, binaryExtensions, loading, titleKey, Component }` to `VIEWERS` in `client.js`.
3. Add localized labels to `LOCALES` in `client.js`.
