import { spawn } from 'node:child_process'
import { join } from 'node:path'

/**
 * Encrypts the login cookie for the local data directory.
 * Every store names its cipher, so a file written by one store stays
 * readable after the app switches to another one.
 */
export interface SessionProtector {
  readonly format: 'safeStorage' | 'dpapi'
  protect(plain: string): Promise<string>
  unprotect(cipher: string): Promise<string>
}

const powerShell = join(process.env.SystemRoot ?? 'C:\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')

/** Runs one PowerShell snippet with the payload on stdin and returns its stdout. */
function runPowerShell(script: string, input: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(powerShell, ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, stdio: ['pipe', 'pipe', 'ignore'] })
    let output = ''
    const timer = setTimeout(() => child.kill(), 8000)
    child.stdout.setEncoding('ascii')
    child.stdout.on('data', chunk => { output += chunk })
    child.stdin.on('error', () => { /* The process exit handles an unavailable credential store. */ })
    child.once('error', reject)
    child.once('close', code => {
      clearTimeout(timer)
      if (code === 0 && output) resolve(output)
      else reject(new Error('Windows credential storage failed'))
    })
    child.stdin.end(input)
  })
}

// The cookie travels as base64 because PowerShell reads the payload as text.
const protectScript = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $inputText = [Console]::In.ReadToEnd(); $bytes = [Convert]::FromBase64String($inputText); $result = [Security.Cryptography.ProtectedData]::Protect($bytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Write([Convert]::ToBase64String($result))`
const unprotectScript = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; $inputText = [Console]::In.ReadToEnd(); $bytes = [Convert]::FromBase64String($inputText); $result = [Security.Cryptography.ProtectedData]::Unprotect($bytes, $null, [Security.Cryptography.DataProtectionScope]::CurrentUser); [Console]::Write([Convert]::ToBase64String($result))`

/**
 * Windows DPAPI through a short-lived PowerShell process.
 * Starting PowerShell costs roughly half a second, so the desktop build
 * replaces this with the native binding and keeps it for the plain Node server.
 */
export const dpapiProtector: SessionProtector = {
  format: 'dpapi',
  async protect(plain: string) {
    if (process.platform !== 'win32') throw new Error('Windows credential storage is unavailable')
    return runPowerShell(protectScript, Buffer.from(plain, 'utf8').toString('base64'))
  },
  async unprotect(cipher: string) {
    if (process.platform !== 'win32') throw new Error('Windows credential storage is unavailable')
    const decoded = await runPowerShell(unprotectScript, cipher)
    return Buffer.from(decoded, 'base64').toString('utf8')
  },
}
