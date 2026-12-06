# dsh-plugin-file-view

简体中文 | [English](./README.en.md)

轻量、零依赖、可扩展的 DeepSeek Harness (DSH) 插件，为右侧栏增加更多文件格式的预览支持。

## 支持格式

- **视频**：`.mp4`、`.webm`、`.ogv`、`.mov`、`.m4v`、`.mkv`、`.avi`、`.3gp`（通过 `/api/file-view-media` 提供带鉴权的 HTTP Range 流式播放；当 Electron 运行时缺少 AAC 等专有音频解码器时，自动通过 `/api/file-view-audio` 调用 `ffmpeg`、Windows Media Foundation 或 macOS `afconvert` 提供同步伴音）。

## 安装

在 DSH 的 **插件（Plugins）** → **添加插件（Add plugin）** 中，从 npm 安装：

```text
dsh-plugin-file-view
```

也可以直接从 GitHub 安装：

```text
github:dawn2766/dsh-plugin-file-view
```

## 扩展更多格式

1. 如需通过 `/api/file-view-media` 提供文件流，在 `index.js` 的 `MIME_BY_EXT` 中添加对应 MIME 类型。
2. 在 `client.js` 的 `VIEWERS` 中追加预览器配置 `{ id, extensions, binaryExtensions, loading, titleKey, Component }`。
3. 在 `client.js` 的 `LOCALES` 中补充多语言文案。
