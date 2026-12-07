import type { DesktopLyricsState } from '../shared/music'

export {}

declare global {
  interface Window {
    desktopWindow?: {
      usesCustomTitleBar: boolean
      minimize(): void
      toggleMaximize(): void
      close(): void
      getState(): Promise<{ maximized: boolean }>
      onStateChanged(listener: (state: { maximized: boolean }) => void): () => void
    }
    desktopLyrics?: {
      open(): Promise<DesktopLyricsState>
      close(): Promise<DesktopLyricsState>
      lock(): Promise<DesktopLyricsState>
      unlock(): Promise<DesktopLyricsState>
      setTranslation(show: boolean): Promise<DesktopLyricsState>
      resize(size: { width: number; height: number }): void
      getState(): Promise<DesktopLyricsState>
      getHoverState(): Promise<boolean>
      onStateChanged(listener: (state: DesktopLyricsState) => void): () => void
      onHoverChanged(listener: (hovered: boolean) => void): () => void
    }
  }
}
