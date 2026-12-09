# cloudMusicSimple

一个在 Windows 和 Apple Silicon Mac 上本地运行的第三方网易云音乐桌面播放器。可以浏览每日推荐、红心曲目和收藏歌单，搜索歌曲，管理播放队列，并自定义背景图。

> 本项目仅用于个人学习与研究。

## 功能

- **浏览**：每日推荐、我喜欢的音乐、收藏的歌单、关键词搜索。每日推荐、红心曲目、歌单详情和每个关键词的搜索结果会在当前标签页内缓存 10 分钟，可手动刷新。
- **播放**：点击列表里的任意一首，即把整份列表作为队列并从该曲开始播放；支持列表循环（默认）、随机播放与单曲循环；可上一首、下一首、拖动进度。
- **红心**：曲目行和播放栏都能喜欢或取消喜欢。
- **队列**：队列面板可查看与切换曲目，点击面板外部关闭。
- **界面**：默认毛玻璃材质；可上传自定义背景图（PNG、JPEG、WebP 或 GIF，8 MB 以内）并调节背景遮罩；文字颜色会根据背景自动在浅色与深色之间切换；性能模式可关闭毛玻璃、背景模糊与动态效果。
- **账号**：用手机网易云音乐 App 扫码登录；登录凭证通过 Windows 当前用户加密（DPAPI）保存在本机，退出登录即删除。
- **隐私**：本地服务只监听 `127.0.0.1` 并校验请求来源；除向网易云接口和封面图片地址发起请求外，不向任何第三方发送数据；应用不提供音源下载或导出功能。

## 从源码运行

需要 Node.js 22.18 或更高版本，以及一个网易云音乐账号。在项目目录执行：

```powershell
npm ci
npm run dev
```

然后打开 <http://127.0.0.1:5173/>。开发服务器和本地 API 共用这个地址。

如果需要直接查看 Electron 窗口并启用前端热更新，执行：

```powershell
npm run dev:electron
```

该命令会启动 Vite 开发服务器（5173）和 Electron 窗口；渲染进程的 `/api` 请求会代理到 Electron 主进程内的本地 API（5174），不会生成安装包。不要和 `npm run dev` 同时运行，两者会占用同一个 5173 端口。

播放需要 [mpv](https://mpv.io/installation/)：把 Windows 版 `mpv.exe` 及其同包文件放进项目的 `.local/mpv/`，或让系统的 `PATH` 能找到 `mpv`。

## 构建与打包

```powershell
npm run check          # Vue 与 TypeScript 类型检查
npm test               # 单元测试（node:test）
npm run build          # 构建前端到 dist/
npm run preview        # 用已构建的页面启动本地服务
npm run build:desktop  # 构建前端与 Electron 主进程到 dist-electron/
npm run package        # 生成 Windows 安装包 release/CloudMusic Simple Setup.exe
```

`npm run package` 需要 `.local/mpv/` 里放好 mpv（它会被打进安装包），并会下载 Electron 运行时与 NSIS 工具。

### Apple Silicon Mac

在 macOS 15 或更高版本安装 Node.js 22.18+ 和 Xcode Command Line Tools 后执行。桌面构建会用系统编译器生成 Mac 原生工具栏模块。

```sh
npm ci
npm run package:mac
```

构建脚本会下载并校验固定版本的 arm64 mpv，然后把播放器和动态库打进应用。在 `release/` 打开 DMG，将应用拖到「应用程序」后启动。源码开发可用 `sh scripts/prepare-mpv-mac.sh` 准备同一套 mpv，再运行 `npm run dev`。Mac 上的登录状态只保留到当前服务退出。

![macOS 安装版的每日推荐页与原生窗口标题栏](docs/macos-player.jpg)

## 项目结构

```text
src/        Vue 3 界面、路由、Pinia 状态、页面缓存与样式
server/     只监听回环地址的本地 API：网易云社区接口适配、会话存储、mpv 控制、背景图存取
shared/     前后端共用的 TypeScript 契约
electron/   Electron 主进程：同源提供界面与 API，创建窗口
tests/      node:test 单元测试
public/     界面素材
assets/     应用图标
THIRD-PARTY-NOTICES.md  发布包内第三方二进制的许可与来源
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
| [Vite](https://github.com/vitejs/vite)、[@vitejs/plugin-vue](https://github.com/vuejs/vite-plugin-vue) | 构建 | MIT |
| [TypeScript](https://github.com/microsoft/TypeScript)、[vue-tsc](https://github.com/vuejs/language-tools) | 类型检查 | Apache-2.0、MIT |
| [vite-plugin-electron](https://github.com/electron-vite/vite-plugin-electron) | 构建 Electron 主进程 | MIT |
| [electron-builder](https://github.com/electron-userland/electron-builder) | 打包 Windows 安装版 | MIT |

## 已知限制

- Windows 通过 DPAPI 保存登录凭证。Mac 版使用随包附带的 arm64 mpv，重新启动后需再次扫码。
- 需要网易云音乐账号；受版权或会员限制的曲目会标记为不可播放，试听曲目只播放上游标出的范围。
- 社区接口不是官方接口，可用性取决于网易云服务的变化。

## 许可证

[MIT](LICENSE)
