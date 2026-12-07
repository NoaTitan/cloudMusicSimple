<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { Languages, Lock, Pause, Play, SkipBack, SkipForward, Unlock, X } from 'lucide-vue-next'
import { activeLineIndex } from '../shared/lyrics'
import DesktopLyricLine from './DesktopLyricLine.vue'
import {
  emptyPlayback,
  playbackPosition,
  type DesktopLyricsState,
  type Lyrics,
  type PlaybackPoll,
  type PlaybackSnapshot,
  type PlayerAction,
} from '../shared/music'
import { api } from './store'

const playback = shallowRef<PlaybackSnapshot>({ ...emptyPlayback(), queueVersion: '' })
const lyrics = shallowRef<Lyrics>()
const clock = ref(Date.now())
const locked = ref(false)
const showTranslation = ref(false)
const controlBusy = ref(false)
const toolbarVisible = ref(true)
const pageVisible = ref(!document.hidden)
const lyricCache = new Map<string, Lyrics>()
let pollTimer: number | undefined
let clockTimer: number | undefined
let toolbarHideTimer: number | undefined
let unsubscribe: (() => void) | undefined
let unsubscribeHover: (() => void) | undefined
let lyricRequest = 0
let playbackRevision = 0
let resizeFrame = 0
let resizeStart: { pointerId: number; screenX: number; screenY: number; width: number; height: number } | undefined

const position = computed(() => playbackPosition(playback.value, clock.value))
const song = computed(() => playback.value.song)
const songId = computed(() => song.value?.id)
const activeIndex = computed(() => {
  const value = lyrics.value
  if (!value?.lines.length) return -1
  return value.timed ? activeLineIndex(value.lines, position.value * 1000) : 0
})
const currentLine = computed(() => activeIndex.value >= 0 ? lyrics.value?.lines[activeIndex.value] : undefined)
const hasTranslation = computed(() => Boolean(lyrics.value?.lines.some(line => line.translation)))
const advanceClock = computed(() => pageVisible.value && playback.value.playing && Boolean(song.value)
  && lyrics.value?.timed === true && playback.value.buffering !== true)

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

async function pollPlayback() {
  if (controlBusy.value) return
  const revision = playbackRevision
  const version = playback.value.queueVersion
  try {
    const endpoint = version ? `playback?queueVersion=${encodeURIComponent(version)}` : 'playback'
    const next = await api<PlaybackPoll>(endpoint)
    // A control response is newer than any poll that started before it.
    if (revision !== playbackRevision) return
    const sameQueue = next.queueVersion === playback.value.queueVersion
    playback.value = { ...next, queue: next.queue ?? (sameQueue ? playback.value.queue : []) }
    syncClock()
  } catch { /* Keep the last valid playback state while the local service reconnects. */ }
}

async function loadLyrics(id: string | undefined) {
  const request = ++lyricRequest
  lyrics.value = undefined
  if (!id) return
  try {
    let value = lyricCache.get(id)
    if (!value) {
      value = await api<Lyrics>(`lyrics?id=${encodeURIComponent(id)}`)
      lyricCache.set(id, value)
      if (lyricCache.size > 48) {
        const oldest = lyricCache.keys().next().value
        if (oldest !== undefined) lyricCache.delete(oldest)
      }
    }
    if (request === lyricRequest) {
      lyrics.value = value
      syncClock()
    }
  } catch { /* Desktop lyrics stay transparent when lyrics are unavailable. */ }
}

async function control(action: PlayerAction) {
  if (controlBusy.value || locked.value) return
  controlBusy.value = true
  playbackRevision++
  try {
    playback.value = await api<PlaybackSnapshot>('playback', action)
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

onMounted(async () => {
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
  syncVisibility()
  void pollPlayback()
  pollTimer = window.setInterval(() => { void pollPlayback() }, 2200)
})

onBeforeUnmount(() => {
  unsubscribe?.()
  unsubscribeHover?.()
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
      <div class="desktop-lyrics-copy">
        <!-- Keep the empty state visible while lyrics load or no song is selected. -->
        <DesktopLyricLine v-if="currentLine" :text="currentLine.text" />
        <DesktopLyricLine v-else text="暂无歌词" />
        <DesktopLyricLine v-if="showTranslation && currentLine?.translation" :text="currentLine.translation" translation />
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
  border-radius: 999px;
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
  border-radius: 50%;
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
  place-items: center;
  box-sizing: border-box;
  min-height: 0;
  padding: 0 28px;
}

.desktop-lyrics-stage.draggable {
  -webkit-app-region: drag;
}

.desktop-lyrics-copy {
  width: 100%;
  min-width: 0;
  max-width: 100%;
  font-size: clamp(18px, min(6.5vw, 14vh), 44px);
  text-align: center;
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
  -webkit-app-region: no-drag;
}
</style>
