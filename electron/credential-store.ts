import { safeStorage } from 'electron'
import type { SessionProtector } from '../server/credential-store.ts'

/**
 * The native Windows credential store, reachable from the main process.
 * macOS keeps its key in the Keychain, and an ad-hoc signed build is asked
 * for permission again after every update, so only Windows uses this store.
 */
export async function safeStorageProtector(): Promise<SessionProtector | undefined> {
  if (process.platform !== 'win32') return undefined
  // The asynchronous API replaces the synchronous one in Electron 46.
  if (typeof safeStorage.isAsyncEncryptionAvailable === 'function') {
    if (await safeStorage.isAsyncEncryptionAvailable()) {
      return {
        format: 'safeStorage',
        async protect(plain: string) {
          const buffer = await safeStorage.encryptStringAsync(plain)
          return buffer.toString('base64')
        },
        async unprotect(cipher: string) {
          const result = await safeStorage.decryptStringAsync(Buffer.from(cipher, 'base64'))
          return result.result
        },
      }
    }
  }
  if (typeof safeStorage.isEncryptionAvailable !== 'function' || !safeStorage.isEncryptionAvailable()) return undefined
  return {
    format: 'safeStorage',
    async protect(plain: string) {
      return safeStorage.encryptString(plain).toString('base64')
    },
    async unprotect(cipher: string) {
      return safeStorage.decryptString(Buffer.from(cipher, 'base64'))
    },
  }
}
