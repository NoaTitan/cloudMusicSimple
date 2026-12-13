<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { Languages, Lock, Pause, Play, SkipBack, SkipForward, Unlock, X } from 'lucide-vue-next'
import { activeLineIndex } from '../shared/lyrics'
import DesktopLyricLine from './DesktopLyricLine.vue'
import {
  emptyPlayback,
  mergePlaybackSnapshot,
  needsPlaybackQueue,
  playbackPosition,
  type DesktopLyricsState,
  type Lyrics,
  type PlaybackPoll,
  type PlaybackSnapshot,
  type PlayerAction,
  type Preferences,
} from '../shared/music'
import { PageCache } from './page-cache'
import { useLyricSong } from './lyric-song'
import { preferencesKey, readPreferences } from './preferences'
import { api, readPlaybackState } from './store'

const playback = shallowRef<PlaybackSnapshot>({ ...emptyPlayback(), queueVersion: '' })
const lyrics = shallowRef<Lyrics>()
const lyricState = ref<'idle' | 'pending' | 'loading' | 'error' | 'ready'>('idle')
const motionQuery = window.matchMedia('(prefers-reduced-motion: reduce)')
const systemReducedMotion = ref(motionQuery.matches)
const cachedPreferences = () => readPreferences({ getItem: key => localStorage.getItem(key) })
const appPerformanceMode = ref(cachedPreferences().performanceMode)
const reducedMotion = computed(() => systemReducedMotion.value || appPerformanceMode.value)
const scrollArea = ref<HTMLElement>()
const copy = ref<HTMLElement>()
const overflowing = ref(false)
const clock = ref(Date.now())
const locked = ref(false)
const showTranslation = ref(false)
const controlBusy = ref(false)
const toolbarVisible = ref(true)
const pageVisible = ref(!document.hidden)
// Desktop lyrics has its own long-lived window, so apply the same lyric cache bounds as the main UI.
const lyricCache = new PageCache<Lyrics>({
  maxEntries: 48,
  maxWeight: 20_000,
  weightOf: value => value.lines.length,
})
let pollTimer: number | undefined
let clockTimer: number | undefined
let toolbarHideTimer: number | undefined
let unsubscribe: (() => void) | undefined
let unsubscribeHover: (() => void) | undefined
let unsubscribePlayback: (() => void) | undefined
let unsubscribePreview: (() => void) | undefined
let lyricRequest = 0
let loadingTimer: number | undefined
let sizeObserver: ResizeObserver | undefined
let preferencesRevision = 0
let polling = false
let playbackRevision = 0
let resizeFrame = 0
let resizeStart: { pointerId: number; screenX: number; screenY: number; width: number; height: number } | undefined

const pendingSongId = ref<string>()
const position = computed(() => playbackPosition(playback.value, clock.value, Boolean(pendingSongId.value)))
const song = computed(() => playback.value.song)
const songId = useLyricSong(() => pendingSongId.value, () => song.value?.id)
const activeIndex = computed(() => {
  const value = lyrics.value
  if (!value?.lines.length) return -1
  // Preview the first line during an instrumental intro before its timestamp.
  return value.timed ? Math.max(0, activeLineIndex(value.lines, position.value * 1000)) : 0
})
const currentLine = computed(() => activeIndex.value >= 0 ? lyrics.value?.lines[activeIndex.value] : undefined)
const hasTranslation = computed(() => Boolean(lyrics.value?.lines.some(line => line.translation)))
const advanceClock = computed(() => pageVisible.value && !pendingSongId.value && playback.value.playing && Boolean(song.value)
  && lyrics.value?.timed === true && playback.value.buffering !== true)
const statusText = computed(() => {
  switch (lyricState.value) {
    case 'idle': return pendingSongId.value ? '' : '尚未播放'
    case 'loading': return '正在加载歌词…'
    case 'error': return '歌词加载失败'
    case 'ready': return lyrics.value?.lines.length ? '' : '暂无歌词'
    default: return ''
  }
})

function syncSystemMotion() {
  systemReducedMotion.value = motionQuery.matches
}

function syncStoredMotion(event: StorageEvent) {
  if (event.storageArea !== localStorage || (event.key !== preferencesKey && event.key !== null)) return
  preferencesRevision++
  appPerformanceMode.value = cachedPreferences().performanceMode
}

async function loadMotionPreference() {
  // A new loopback origin can have no cache. A later edit in the main window takes precedence.
  const revision = preferencesRevision
  try {
    if (localStorage.getItem(preferencesKey) !== null) return
  } catch { /* The preferences endpoint also works with browser storage disabled. */ }
  try {
    const { preferences } = await api<{ preferences: Preferences | null }>('preferences')
    if (preferences && revision === preferencesRevision) appPerformanceMode.value = preferences.performanceMode
  } catch { /* Continue with the cached or system preference while offline. */ }
}

function measureScrollArea() {
  const area = scrollArea.value
  overflowing.value = Boolean(area && area.scrollHeight > area.clientHeight)
}

function applyState(state: DesktopLyricsState) {
  locked.value = state.locked
  showTranslation.value = state.showTranslation
}

function clearToolbarHideTimer() {
  if (!toolbarHideTimer) return
  window.clearTimeout(toolbarHideTimer)
  toolbarHideTimer = undefined
}

function showToolbar() {
  toolbarVisible.value = true
  clearToolbarHideTimer()
}

function scheduleToolbarHide() {
  clearToolbarHideTimer()
  toolbarHideTimer = window.setTimeout(() => {
    toolbarHideTimer = undefined
    toolbarVisible.value = false
  }, 5000)
}

function applyHover(next: boolean) {
  if (next) showToolbar()
  else scheduleToolbarHide()
}

function previewPointerEnter() {
  // Locked native windows stay click-through and use IPC hover updates instead.
  if (!window.desktopLyrics || !locked.value) showToolbar()
}

function previewPointerLeave() {
  if (!window.desktopLyrics || !locked.value) scheduleToolbarHide()
}

function syncVisibility() {
  pageVisible.value = !document.hidden
  window.desktopPlayback?.setVisible(pageVisible.value)
}

function syncClock() {
  clock.value = Date.now()
}

function startClock() {
  window.clearInterval(clockTimer)
  if (!advanceClock.value) return
  syncClock()
  clockTimer = window.setInterval(syncClock, 250)
}

function applyPlaybackSnapshot(next: PlaybackPoll) {
  if (controlBusy.value || next.sampledAt < playback.value.sampledAt) return
  if (needsPlaybackQueue(playback.value, next)) {
    // Only the renderer that missed the transfer needs a full queue.
    void pollPlayback()
    return
  }
  playback.value = mergePlaybackSnapshot(playback.value, next)
  syncClock()
}

async function pollPlayback() {
  // Browser previews retain HTTP polling; Electron windows use the shared main-process bridge.
  if (controlBusy.value || polling) return
  polling = true
  const revision = playbackRevision
  try {
    const next = await readPlaybackState(playback.value)
    // A control response is newer than any poll that started before it.
    if (revision !== playbackRevision) return
    applyPlaybackSnapshot(next)
  } catch { /* Keep the last valid playback state while the local service reconnects. */ }
  finally { polling = false }
}

async function loadLyrics(id: string | undefined) {
  const request = ++lyricRequest
  window.clearTimeout(loadingTimer)
  const cached = id ? lyricCache.read(id) : undefined
  lyrics.value = cached?.data
  lyricState.value = !id ? 'idle' : cached ? 'ready' : 'pending'
  if (!id || cached?.fresh) return
  // Keep stale lyrics visible during a refresh; only first-time reads need a loading message.
  if (!cached) {
    loadingTimer = window.setTimeout(() => {
      if (request === lyricRequest) lyricState.value = 'loading'
    }, 1000)
  }
  try {
    const value = await lyricCache.load(id, () => api<Lyrics>(`lyrics?id=${encodeURIComponent(id)}`))
    if (request !== lyricRequest) return
    lyrics.value = value
    lyricState.value = 'ready'
    syncClock()
  } catch {
    if (request === lyricRequest) lyricState.value = cached ? 'ready' : 'error'
  } finally {
    if (request === lyricRequest) window.clearTimeout(loadingTimer)
  }
}

async function control(action: PlayerAction) {
  if (controlBusy.value || locked.value) return
  controlBusy.value = true
  playbackRevision++
  try {
    const next = await api<PlaybackSnapshot>('playback', action)
    playback.value = mergePlaybackSnapshot(playback.value, next)
    syncClock()
  } catch { /* The next poll reconciles the controls with the player. */ }
  finally { controlBusy.value = false }
}

function togglePlayback() {
  if (song.value) void control({ type: playback.value.playing ? 'pause' : 'resume' })
}

async function toggleTranslation() {
  if (!hasTranslation.value) return
  const next = !showTranslation.value
  showTranslation.value = next
  try { await window.desktopLyrics?.setTranslation(next) }
  catch { /* The visible state still works if the window is being closed. */ }
}

async function toggleLock() {
  const desktop = window.desktopLyrics
  if (!desktop) {
    locked.value = !locked.value
    return
  }
  try { applyState(await (locked.value ? desktop.unlock() : desktop.lock())) }
  catch { /* Keep the current lock state if the native window is unavailable. */ }
}

function close() {
  const request = window.desktopLyrics?.close()
  if (request) void request.catch(() => undefined)
}

function startResize(event: PointerEvent) {
  if (locked.value) return
  event.preventDefault()
  const target = event.currentTarget as HTMLElement
  target.setPointerCapture(event.pointerId)
  resizeStart = {
    pointerId: event.pointerId,
    // Screen coordinates stay stable if the native window is shifted to remain on-screen.
    screenX: event.screenX,
    screenY: event.screenY,
    width: window.innerWidth,
    height: window.innerHeight,
  }
}

function resizeMove(event: PointerEvent) {
  if (!resizeStart || event.pointerId !== resizeStart.pointerId) return
  const width = resizeStart.width + event.screenX - resizeStart.screenX
  const height = resizeStart.height + event.screenY - resizeStart.screenY
  // Coalesce pointer samples so the native window is resized at most once per frame.
  if (resizeFrame) cancelAnimationFrame(resizeFrame)
  resizeFrame = requestAnimationFrame(() => {
    resizeFrame = 0
    window.desktopLyrics?.resize({ width, height })
  })
}

function endResize(event: PointerEvent) {
  if (!resizeStart || event.pointerId !== resizeStart.pointerId) return
  resizeMove(event)
  resizeStart = undefined
  const target = event.currentTarget as HTMLElement
  if (target.hasPointerCapture(event.pointerId)) target.releasePointerCapture(event.pointerId)
}

watch(songId, id => { void loadLyrics(id) }, { immediate: true })
watch(advanceClock, startClock, { immediate: true })
watch([currentLine, showTranslation, reducedMotion], () => {
  // Each new line starts at the top even if the listener scrolled to the end of the previous translation.
  if (scrollArea.value) scrollArea.value.scrollTop = 0
}, { flush: 'post' })

onMounted(async () => {
  motionQuery.addEventListener('change', syncSystemMotion)
  window.addEventListener('storage', syncStoredMotion)
  void loadMotionPreference()
  sizeObserver = new ResizeObserver(measureScrollArea)
  if (scrollArea.value) sizeObserver.observe(scrollArea.value)
  if (copy.value) sizeObserver.observe(copy.value)
  const desktop = window.desktopLyrics
  if (desktop) {
    unsubscribe = desktop.onStateChanged(applyState)
    unsubscribeHover = desktop.onHoverChanged(applyHover)
    try {
      applyState(await desktop.getState())
      applyHover(await desktop.getHoverState())
    } catch { /* Browser previews do not have native desktop lyrics state. */ }
  } else {
    scheduleToolbarHide()
  }
  document.addEventListener('visibilitychange', syncVisibility)
  const playbackDesktop = window.desktopPlayback
  // Register before reporting visibility so a selection made during startup cannot be lost.
  unsubscribePreview = playbackDesktop?.onPendingSong?.(id => { pendingSongId.value = id ?? undefined })
  syncVisibility()
  if (playbackDesktop) {
    unsubscribePlayback = playbackDesktop.onPlaybackChanged(applyPlaybackSnapshot)
    void pollPlayback()
  } else {
    void pollPlayback()
    pollTimer = window.setInterval(() => { void pollPlayback() }, 2200)
  }
})

onBeforeUnmount(() => {
  lyricRequest++
  preferencesRevision++
  window.clearTimeout(loadingTimer)
  window.removeEventListener('storage', syncStoredMotion)
  motionQuery.removeEventListener('change', syncSystemMotion)
  sizeObserver?.disconnect()
  unsubscribe?.()
  unsubscribeHover?.()
  unsubscribePlayback?.()
  unsubscribePreview?.()
  window.desktopPlayback?.setVisible(false)
  clearToolbarHideTimer()
  window.clearInterval(pollTimer)
  window.clearInterval(clockTimer)
  document.removeEventListener('visibilitychange', syncVisibility)
  if (resizeFrame) cancelAnimationFrame(resizeFrame)
})
</script>

<template>
  <div class="desktop-lyrics" :class="{ locked }" @pointerenter="previewPointerEnter" @pointerleave="previewPointerLeave">
    <div v-if="!locked && toolbarVisible" class="desktop-lyrics-toolbar" @pointerdown.stop>
      <button type="button" aria-label="上一首" title="上一首" :disabled="!song || !playback.queue.length || controlBusy" @click="control({ type: 'previous' })"><SkipBack :size="17" fill="currentColor" /></button>
      <button type="button" :aria-label="playback.playing ? '暂停' : '播放'" :title="playback.playing ? '暂停' : '播放'" :disabled="!song || controlBusy" @click="togglePlayback">
        <Pause v-if="playback.playing" :size="18" fill="currentColor" /><Play v-else :size="18" fill="currentColor" />
      </button>
      <button type="button" aria-label="下一首" title="下一首" :disabled="!song || !playback.queue.length || controlBusy" @click="control({ type: 'next' })"><SkipForward :size="17" fill="currentColor" /></button>
      <button type="button" aria-label="显示译文" title="显示译文" :aria-pressed="showTranslation" :disabled="!hasTranslation" @click="toggleTranslation"><Languages :size="18" /></button>
      <button type="button" aria-label="锁定位置" title="锁定位置" @click="toggleLock"><Lock :size="17" /></button>
      <button type="button" aria-label="关闭桌面歌词" title="关闭桌面歌词" @click="close"><X :size="18" /></button>
    </div>
    <button v-else-if="toolbarVisible" class="desktop-lyrics-unlock" type="button" aria-label="解锁位置" title="解锁位置" @click="toggleLock"><Unlock :size="18" /></button>

    <div class="desktop-lyrics-stage" :class="{ draggable: !locked }">
      <div ref="scrollArea" class="desktop-lyrics-scroll" :class="{ wrapped: reducedMotion, scrollable: reducedMotion && overflowing && !locked }"
        :tabindex="reducedMotion && overflowing && !locked ? 0 : undefined" role="region" aria-label="桌面歌词">
        <div ref="copy" class="desktop-lyrics-copy">
          <template v-if="currentLine">
            <DesktopLyricLine :text="currentLine.text" :reduced-motion="reducedMotion" />
            <DesktopLyricLine v-if="showTranslation && currentLine.translation" :text="currentLine.translation" :reduced-motion="reducedMotion" translation />
          </template>
          <div v-else class="desktop-lyrics-status" role="status">
            <span>{{ statusText }}</span>
            <button v-if="lyricState === 'error' && !locked" type="button" class="desktop-lyrics-retry" @click="loadLyrics(songId)">重试</button>
          </div>
        </div>
      </div>
    </div>

    <button v-if="!locked && toolbarVisible" class="desktop-lyrics-resize" type="button" aria-label="调整桌面歌词窗口大小" title="拖动调整大小" @pointerdown.stop="startResize" @pointermove.stop="resizeMove" @pointerup.stop="endResize" @pointercancel.stop="endResize"></button>
  </div>
</template>

<style scoped>
.desktop-lyrics {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  width: 100%;
  height: 100%;
  color: #fff;
  background: transparent;
  overflow: hidden;
  user-select: none;
  -webkit-app-region: no-drag;
}

.desktop-lyrics-toolbar {
  position: absolute;
  z-index: 2;
  top: 5px;
  left: 50%;
  display: flex;
  align-items: center;
  gap: 2px;
  padding: 3px 6px;
  border-radius: var(--radius-panel);
  background: rgba(0, 0, 0, .28);
  transform: translateX(-50%);
  -webkit-app-region: no-drag;
}

.desktop-lyrics-toolbar button,
.desktop-lyrics-unlock {
  display: grid;
  place-items: center;
  width: 28px;
  height: 28px;
  padding: 0;
  border: 0;
  border-radius: var(--radius-panel);
  color: #fff;
  background: transparent;
  text-shadow: 0 1px 2px #000;
  cursor: pointer;
  -webkit-app-region: no-drag;
}

.desktop-lyrics-toolbar button:not(:disabled):hover,
.desktop-lyrics-unlock:hover {
  background: rgba(255, 255, 255, .16);
}

.desktop-lyrics-toolbar button:disabled {
  opacity: .38;
  cursor: default;
}

.desktop-lyrics-toolbar button[aria-pressed="true"] {
  background: rgba(255, 255, 255, .2);
}

.desktop-lyrics-unlock {
  position: absolute;
  z-index: 3;
  top: 5px;
  left: 50%;
  background: rgba(0, 0, 0, .28);
  transform: translateX(-50%);
}

/* Keep the native drag region clear of the toolbar and resize handle. */
.desktop-lyrics-stage {
  position: absolute;
  inset: 44px 0 28px;
  display: grid;
  grid-template: minmax(0, 1fr) / minmax(0, 1fr);
  place-items: center;
  box-sizing: border-box;
  min-height: 0;
  padding: 0 28px;
}

.desktop-lyrics-stage.draggable {
  -webkit-app-region: drag;
}

.desktop-lyrics-scroll {
  width: 100%;
  min-width: 0;
}

/* Constrain only wrapped text. The side gutters and short lyrics remain native drag targets. */
.desktop-lyrics-scroll.wrapped {
  max-height: 100%;
  overflow: hidden;
}

.desktop-lyrics-scroll.scrollable {
  overflow-y: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  -webkit-app-region: no-drag;
}

.desktop-lyrics-copy {
  width: 100%;
  min-width: 0;
  max-width: 100%;
  font-size: clamp(18px, min(6.5vw, 14vh), 44px);
  text-align: center;
}

.desktop-lyrics-status {
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  font-weight: 650;
  line-height: 1.25;
  text-shadow: 0 1px 3px #000, 0 0 2px #000;
  -webkit-text-stroke: 1px #000;
  paint-order: stroke fill;
}

.desktop-lyrics-retry {
  border: 1px solid rgba(255, 255, 255, .65);
  border-radius: var(--radius-panel);
  padding: 2px 9px;
  color: white;
  background: rgba(0, 0, 0, .65);
  font-size: 14px;
  cursor: pointer;
  -webkit-text-stroke: 0;
  -webkit-app-region: no-drag;
}

.desktop-lyrics-resize {
  position: absolute;
  z-index: 4;
  right: 2px;
  bottom: 2px;
  width: 24px;
  height: 24px;
  padding: 0;
  border: 0;
  background: transparent;
  cursor: nwse-resize;
  touch-action: none;
  -webkit-app-region: no-drag;
}

.desktop-lyrics-resize::after {
  content: "";
  position: absolute;
  right: 3px;
  bottom: 3px;
  width: 9px;
  height: 9px;
  border-right: 2px solid rgba(255, 255, 255, .82);
  border-bottom: 2px solid rgba(255, 255, 255, .82);
  filter: drop-shadow(0 1px 1px #000);
}

.desktop-lyrics.locked .desktop-lyrics-stage {
  pointer-events: none;
  -webkit-app-region: no-drag;
}
</style>
