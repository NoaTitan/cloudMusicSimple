import { playerOrigin } from '../server/index.ts'

/** Vite owns the renderer in development; production serves it from the loopback API origin. */
export function rendererUrl(path: string) {
  const developmentUrl = process.env.VITE_DEV_SERVER_URL
  return developmentUrl ? new URL(path, developmentUrl).toString() : playerOrigin + path
}
