# CloudMusic Simple

在 Windows 和 Apple Silicon Mac 上本地运行的第三方网易云音乐播放器。浏览每日推荐、红心曲目和收藏歌单，搜索歌曲，管理播放队列，还能自定义背景图和桌面歌词。

界面渲染、接口调用和数据存储都在你自己的电脑上完成，播放由 [mpv](https://mpv.io/) 负责。

> 本项目仅用于个人学习与研究。

## 下载与安装

| 平台 | 安装包 | 要求 |
| --- | --- | --- |
| Windows | `CloudMusic Simple Setup.exe` | Windows 10 / 11，x64 |
| Apple Silicon Mac | `CloudMusic Simple.dmg` | macOS 15 或更高版本 |

安装包已经包含 mpv 播放器，**不需要另外下载**。Windows 安装过程可以自选安装目录；Mac 版把应用拖进「应用程序」即可。

首次启动时 Windows 可能弹出「已保护你的电脑」的提示，因为安装包没有购买代码签名证书。选「更多信息」→「仍要运行」即可。

## 快速上手

1. 启动应用，点右上角的头像按钮。
2. 点「网易云扫码授权」，用手机上的网易云音乐 App 扫二维码。
3. 扫码成功后左侧会出现「每日推荐」，点任意一首就开始播放。

登录状态保存在本机，Windows 上重启应用不需要再次扫码。

## 功能

### 浏览

- 左侧导航栏有 **每日推荐**、**发现歌单**、**我喜欢的音乐** 三个固定入口，下方是你收藏的歌单列表。
- **搜索**：顶栏搜索框支持歌曲、歌手和专辑，每个关键词的结果会缓存 10 分钟，可手动刷新。
- 歌单、每日推荐和红心曲目的详情会在当前标签页内保留十分钟，往返切换不会重复加载。

### 播放

- 点列表里的任意一首，**整份列表都会作为队列**并从这一首开始播放。
- 连续点选多首歌曲时，播放栏会立即显示最后点选的歌曲和加载状态。仍在等待发送的中间选择会被跳过。
- 三种播放模式：列表循环（默认）、随机、单曲循环，在播放栏右侧一键切换。
- 上一首、下一首、拖动进度条；播放栏可以直接红心。
- **播放队列**面板可以查看和切换队列里的任意一首，点击面板外部关闭。
- **播放音质**可切换标准、较高、极高、无损、Hi-Res、高清臻音、超清母带等档位（实际可用的档位取决于你的账号权限）。

### 桌面歌词

播放栏上的字幕按钮会在桌面上开出一个透明置顶的歌词窗：

- 歌词逐行高亮跟随播放进度；
- 可以显示或隐藏翻译；
- 拖动工具条边缘调整窗口大小；
- 锁定后鼠标移上去不再显示工具条；
- 位置和大小会被记住。

### 界面

- macOS 26 及以上的桌面版使用 AppKit 原生液态玻璃。歌曲和歌词可从播放栏下方滚过，队列、音质菜单、账号卡片等浮层也使用原生材质。原生材质不可用或系统开启「降低透明度」时，Mac 版改用实色背景。
- **自定义背景**：上传 PNG、JPEG、WebP 或 GIF（8 MB 以内），背景遮罩滑块可以调节明暗程度，文字颜色会根据背景自动在浅色和深色之间切换。
- **性能模式**：关掉毛玻璃、背景模糊和动态效果，老机器或显卡较弱时建议打开。
- 点播放栏左边的封面进入独立播放页。Mac 版的封面会沿直线放大，返回时沿原路径缩小。系统开启「减少动态效果」后会跳过位移和回弹。

### 快捷键

| 按键 | 作用 |
| --- | --- |
| `Esc` | 关闭当前面板，或从播放页返回 |
| `↑` `↓` `PageUp` `PageDown` `Home` `End` | 在列表里滚动 |
| `空格` | 播放 / 暂停（列表获得焦点时） |
| `Shift` + `空格` | 上一首（列表获得焦点时） |

## 隐私

- 本地服务只监听 `127.0.0.1`，并校验请求来源。
- 除了向网易云接口和封面图片地址发起请求外，不向任何第三方发送数据。
- 登录凭证由系统凭据库加密后保存在本机，退出登录即删除。
- 自定义背景图、设置和登录信息都存放在系统数据目录（Windows 为 `%LOCALAPPDATA%\CloudMusicSimple`，Mac 为 `~/Library/Application Support/CloudMusicSimple`）。

## 已知限制

- 需要网易云音乐账号。受版权或会员限制的曲目不可播放。
- 社区接口不是官方接口，可用性取决于网易云服务的变化。
- Mac 版不保留登录状态，重启后需再次扫码。
- Mac 安装包内的 mpv 使用小尺寸本地图标来降低后台播放开销。系统「正在播放」中可能显示应用图标，播放器内仍显示歌曲封面。
- 本程序没有代码签名证书，首次运行需要手动确认 SmartScreen 提示。

---

# 开发

## 从源码运行

需要 Node.js 22.18 或更高版本，以及一个网易云音乐账号。在项目目录执行：

```powershell
npm ci
npm run dev
```

然后打开 <http://127.0.0.1:5173/>，开发服务器和本地 API 共用这个地址。

`npm run dev:electron` 会启动 Vite 开发服务器（5173）和 Electron 窗口，渲染进程的 `/api` 请求会代理到主进程内的本地 API（5174），不会生成安装包。两者不要同时运行，会占用同一个 5173 端口。

播放需要 mpv：把 Windows 版 `mpv.exe` 及其同包文件放进 `.local/mpv/`，或让 `PATH` 能找到 `mpv`。

### 排查切歌延迟

在 Mac 终端运行 `CLOUDMUSIC_PLAYBACK_TIMINGS=1 npm run dev:electron`，依次点选列表中的歌曲。主进程输出的 `source-ms` 是解析音源的耗时，`mpv-ms` 是拿到音源后直到 mpv 发出 `file-loaded` 事件的耗时。两项都以毫秒为单位，默认不输出。要单独看界面响应，在主窗口开发者工具中执行 `performance.getEntriesByName('playback-ui-ms').at(-1)?.duration`，读取最近一次选择到下一次动画帧回调的间隔。这三项都不能直接当作听到声音的时间。

## 构建与打包

```powershell
npm run check          # Vue 与 TypeScript 类型检查
npm test               # 单元测试（node:test）
npm run build          # 构建前端到 dist/
npm run preview        # 用已构建的页面启动本地服务
npm run build:desktop  # 构建前端与 Electron 主进程到 dist-electron/
npm run package        # 生成 Windows 安装包 release/CloudMusic Simple Setup.exe
```

`npm run package` 需要 `.local/mpv/` 里放好 mpv（会打进安装包），并会下载 Electron 运行时与 NSIS 工具。

macOS 侧在 macOS 15+ 与 Xcode Command Line Tools 环境下执行 `npm run package:mac`，脚本会下载并校验固定版本的 arm64 mpv。

## 项目结构

```text
src/        Vue 3 界面、路由、Pinia 状态、页面缓存与样式
server/     只监听回环地址的本地 API：网易云社区接口适配、会话存储、mpv 控制、背景图存取
shared/     前后端共用的 TypeScript 契约
electron/   Electron 主进程：同源提供界面与 API，创建窗口
tests/      node:test 单元测试
public/     界面素材
assets/     应用图标
```

## 第三方项目与许可

本项目使用了以下开源项目。npm 依赖各自的许可文本随包保留在 `node_modules` 与发布包的 `app.asar` 中。

### 运行时依赖

| 项目 | 用途 | 许可证 |
| --- | --- | --- |
| [Vue 3](https://github.com/vuejs/core) | 界面框架 | MIT |
| [Vue Router](https://github.com/vuejs/router) | 路由 | MIT |
| [Pinia](https://github.com/vuejs/pinia) | 状态管理 | MIT |
| [lucide-vue-next](https://github.com/lucide-icons/lucide) | 图标 | ISC |
| [qrcode](https://github.com/soldair/node-qrcode) | 生成登录二维码 | MIT |
| [@neteasecloudmusicapienhanced/api](https://github.com/NeteaseCloudMusicApiEnhanced/api-enhanced) | 网易云音乐社区接口 | MIT |
| [mpv](https://mpv.io/) | 音频播放（IPC 管道） | GPL-2.0-or-later |
| [Electron](https://github.com/electron/electron) | 桌面外壳（仅桌面版） | MIT |

### 构建与打包工具

| 项目 | 用途 | 许可证 |
| --- | --- | --- |
| [Vite](https://github.com/vitejs/vite)、[@vitejs/plugin-vue](https://github.com/vuejs/plugin-vue) | 构建 | MIT |
| [TypeScript](https://github.com/microsoft/TypeScript)、[vue-tsc](https://github.com/vuejs/language-tools) | 类型检查 | Apache-2.0、MIT |
| [vite-plugin-electron](https://github.com/electron-vite/vite-plugin-electron) | 构建 Electron 主进程 | MIT |
| [electron-builder](https://github.com/electron-userland/electron-builder) | 打包 Windows 安装版 | MIT |

## 许可证

[MIT](LICENSE)
