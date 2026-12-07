import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import electron from 'vite-plugin-electron/simple'
import { electronDevApiOrigin, electronDevRendererPort } from './server/dev-config.ts'

const htmlInput = (path: string) => fileURLToPath(new URL(path, import.meta.url))

/** Builds the interface into dist/ and the desktop shell into dist-electron/. */
export default defineConfig({
  server: {
    host: '127.0.0.1',
    port: electronDevRendererPort,
    strictPort: true,
    proxy: {
      '/api': {
        target: electronDevApiOrigin,
        changeOrigin: true,
        // The loopback API validates Origin; proxyed renderer requests must use its own origin.
        headers: { origin: electronDevApiOrigin },
      },
    },
  },
  build: {
    rolldownOptions: {
      input: {
        index: htmlInput('./index.html'),
        'desktop-lyrics': htmlInput('./desktop-lyrics.html'),
      },
    },
  },
  plugins: [
    vue(),
    electron({
      main: {
        entry: 'electron/main.ts',
        vite: {
          build: {
            rolldownOptions: { external: ['@neteasecloudmusicapienhanced/api'] },
          },
        },
      },
      preload: {
        input: 'electron/preload.ts',
        vite: {
          build: {
            rolldownOptions: {
              output: { format: 'cjs', entryFileNames: '[name].cjs' },
            },
          },
        },
      },
    }),
  ],
})
