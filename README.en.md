# dsh-plugin-file-view

[简体中文](./README.md) | English

A lightweight, zero-dependency, extensible DeepSeek Harness (DSH) plugin that adds previews for more file formats in the right Sidebar.

## Supported Formats

- **Video**: `.mp4`, `.webm`, `.ogv`, `.mov`, `.m4v`, `.mkv`, `.avi`, `.3gp` (authenticated HTTP Range streaming via `/api/file-view-media`, plus automatic synced companion audio via `/api/file-view-audio` using `ffmpeg`, Windows Media Foundation, or macOS `afconvert` when the Electron runtime lacks proprietary audio codecs such as AAC).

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
