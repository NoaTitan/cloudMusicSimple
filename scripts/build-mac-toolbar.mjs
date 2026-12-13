import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'

// The Windows build and browser preview need no Apple toolchain.
if (process.platform === 'darwin') {
  const prefix = process.env.npm_config_nodedir || resolve(dirname(process.execPath), '..')
  const headers = join(prefix, 'include', 'node')
  if (!existsSync(join(headers, 'node_api.h'))) {
    throw new Error('缺少 Node.js 开发头文件，请安装完整的 Node.js 或设置 npm_config_nodedir。')
  }
  const output = '.local/mac-window'
  mkdirSync(output, { recursive: true })
  // With multiple SDKs (e.g. a beta beside the release SDK), use the host's SDK when installed.
  const defaultSdk = execFileSync('xcrun', ['--sdk', 'macosx', '--show-sdk-path'], { encoding: 'utf8' }).trim()
  const hostMajor = execFileSync('sw_vers', ['-productVersion'], { encoding: 'utf8' }).split('.')[0]
  const hostSdk = join(dirname(defaultSdk), `MacOSX${hostMajor}.sdk`)
  const sdk = process.env.SDKROOT || (existsSync(hostSdk) ? hostSdk : defaultSdk)
  // A universal Node-API module works both in local Electron and in the arm64 DMG.
  execFileSync('xcrun', [
    '--sdk', sdk, 'clang', '-arch', 'arm64', '-arch', 'x86_64', '-mmacosx-version-min=15.0',
    '-fobjc-arc', '-bundle', '-undefined', 'dynamic_lookup', '-framework', 'AppKit', '-framework', 'QuartzCore',
    '-I', headers, 'electron/macos/window-toolbar.m', 'electron/macos/window-glass.m', '-o', join(output, 'window-toolbar.node'),
  ], { stdio: 'inherit' })
}
