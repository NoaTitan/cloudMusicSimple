# 第三方软件声明

macOS arm64 安装包在 `Contents/Resources/mpv/mpv.app` 附带 mpv 官方发布的
`v0.42.0` macOS 15 arm 构建及其动态库。mpv 作为独立进程运行，通过本机 IPC 控制。
[发布包与校验值](https://github.com/mpv-player/mpv/releases/tag/v0.42.0) ·
[对应源码与许可](https://github.com/mpv-player/mpv/tree/v0.42.0)。

## Windows 发布包

CloudMusic Simple 以 MIT 许可证发布。发布的 Windows 安装包与便携版在 `resources/mpv/` 目录中
附带以下第三方二进制文件，它们各自遵循自己的许可证，与本项目的 MIT 许可证相互独立。

## mpv

- 版本：`v0.42.0-dev-g97f1d5071`
- 许可：GNU General Public License v2.0 或更高版本（GPL-2.0-or-later）
- 许可全文：同目录的 `LICENSE.GPL` 与 `LICENSE.LGPL`
- 版权：mpv 开发者，<https://mpv.io/>
- 源码：<https://github.com/mpv-player/mpv>，提交 `97f1d50712d2f1256a6a99a5031a91ba9804e65b`
- 该版本包含的子项目（FFmpeg、dav1d、libass、libplacebo 等）及其提交号见同目录的 `build-details.md`

mpv 以独立进程运行，CloudMusic Simple 通过 IPC 管道控制它：没有修改 mpv 的代码，
也没有与它静态或动态链接。本项目按 GPL 的要求随分发物提供上述许可文本与源码获取方式。

## Vulkan Loader

- 文件：`vulkan-1.dll`
- 许可：Apache License 2.0
- 版权：The Khronos Group Inc.，<https://github.com/KhronosGroup/Vulkan-Loader>

## 微软 Visual C++ 运行库

- 文件：`msvcp140.dll`、`vcruntime140.dll`、`vcruntime140_1.dll`
- 版权：Microsoft Corporation
- 许可：依据 Microsoft 的 Visual Studio 许可条款，这些运行库文件可以随应用程序一起再分发，
  说明见 <https://learn.microsoft.com/visualstudio/releases/2022/redistribution>

## 其他

界面与本地服务所依赖的 npm 开源项目，其许可文本保留在 `resources/app.asar` 内的 `node_modules` 中，
清单见仓库 README 的「第三方项目与许可」一节。
