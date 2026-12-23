# dsh-plugin-file-view

简体中文 | [English](./README.en.md)

轻量、零依赖、可扩展的 DeepSeek Harness (DSH) 插件，为右侧栏增加更多文件格式的预览支持。

**版本要求：** 插件 `0.3.0` 仅支持 DSH `^0.4.0-alpha.1`（从 `0.4.0-alpha.1` 开始的 0.4 系列），不兼容 DSH 0.3 及更早版本。

## 支持格式

- **视频**：`.mp4`、`.webm`、`.ogv`、`.mov`、`.m4v`、`.mkv`、`.avi`、`.3gp`。实际能否播放取决于浏览器或 Electron 支持的编码。

在右侧栏的文件列表中点击视频即可播放、暂停和拖动进度。关闭自动刷新时，文件变更不会直接重置播放器；点击预览栏的重新加载按钮可切换到新版本。

视频和伴音通过 DSH 鉴权的 HTTP Range 路由读取。两个路由都使用预览资源所属的会话解析文件，不再接受单独的 `path` 参数。若缺少 AAC 等音频解码器，插件仅对 DSH 能确认映射到本机的文件尝试用 `ffmpeg`、Windows Media Foundation 或 macOS `afconvert` 提取同步伴音。无本机映射时仍可播放浏览器原生支持的音视频。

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
