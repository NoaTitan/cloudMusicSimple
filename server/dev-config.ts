const configuredPort = Number(process.env.CLOUDMUSIC_DEV_API_PORT ?? 5174)

/** A fixed loopback port lets Vite proxy API requests before the Electron window opens. */
export const electronDevApiPort = Number.isInteger(configuredPort) && configuredPort > 0 && configuredPort <= 65535
  ? configuredPort
  : 5174
export const electronDevApiOrigin = `http://127.0.0.1:${electronDevApiPort}`
export const electronDevRendererPort = 5173
