import type { DesktopLyricsState, PlaybackPoll, PlaybackSnapshot } from '../shared/music'
import type { OverlayKind, OverlayGlassBounds, GlassLayout } from '../shared/window-glass'

export interface DesktopWindowState {
  visible: boolean
  maximized: boolean
  fullScreen: boolean
  windowCornerRadius: number
  glassAvailable: boolean
}

declare global {
  interface Window {
    desktopWindow?: {
      usesCustomTitleBar: boolean
      minimize(): void
      toggleMaximize(): void
      close(): void
      getState(): Promise<DesktopWindowState>
      positionOverlay(kind: OverlayKind, bounds: OverlayGlassBounds | null): Promise<boolean>
      setGlass(layout: GlassLayout | null): Promise<boolean>
      onStateChanged(listener: (state: DesktopWindowState) => void): () => void
    }
    desktopPlayback?: {
      getSnapshot(): Promise<PlaybackSnapshot>
      setVisible(visible: boolean): void
      setPendingSong(id: string | null): void
      onPendingSong(listener: (id: string | null) => void): () => void
      onPlaybackChanged(listener: (snapshot: PlaybackPoll) => void): () => void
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
    /** Present only in the desktop shell; the browser build has no startup telemetry. */
    startupTrace?: {
      mark(name: string): void
    }
    desktopStartup?: {
      /** The user is still interacting, which keeps the player warmup countdown from expiring. */
      activity(): void
    }
  }
}
