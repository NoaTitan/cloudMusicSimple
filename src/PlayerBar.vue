<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { Captions, Heart, ListMusic, LoaderCircle, Pause, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, X } from 'lucide-vue-next'
import CoverArt from './CoverArt.vue'
import PlaybackQueue from './PlaybackQueue.vue'
import type { PlayMode, Song } from '../shared/music'
import { useMusic } from './store'

const store = useMusic()
const queueOpen = ref(false)
const queuePanel = ref<HTMLElement>()
const queueButton = ref<HTMLButtonElement>()
const seek = ref<number>()
const desktopLyricsOpen = ref(false)
const canUseDesktopLyrics = Boolean(window.desktopLyrics)
let unsubscribeDesktopLyrics: (() => void) | undefined
const song = computed(() => store.playback.song)
const displayedSong = computed(() => store.pendingSong ?? song.value)
const loadingSound = computed(() => Boolean(store.pendingSong) || store.playback.buffering === true)
const active = computed(() => store.playback.playing)
const position = computed(() => {
  if (store.pendingSong) return 0
  return Math.min(store.playback.duration, seek.value ?? store.position)
})
const time = (value: number) => `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, '0')}`
const liked = computed(() => Boolean(displayedSong.value && store.liked.has(displayedSong.value.id)))
const modeLabels: Record<PlayMode, string> = {
  loop: '列表循环',
  shuffle: '随机播放',
  'repeat-one': '单曲循环',
}
const modeLabel = computed(() => modeLabels[store.playback.mode])

function cyclePlayMode() {
  const mode = store.playback.mode
  const next = mode === 'loop' ? 'shuffle' : mode === 'shuffle' ? 'repeat-one' : 'loop'
  void store.act({ type: 'mode', mode: next })
}

async function togglePlayback() {
  if (song.value) await store.act({ type: active.value ? 'pause' : 'resume' })
}

function changePosition() {
  const value = seek.value
  if (value !== undefined) store.seekTo(value)
  seek.value = undefined
}

function outside(event: PointerEvent) {
  const target = event.target
  if (!queueOpen.value || !(target instanceof Node) || queuePanel.value?.contains(target) || queueButton.value?.contains(target)) return
  queueOpen.value = false
}

async function toggleQueue(event: MouseEvent) {
  queueOpen.value = !queueOpen.value
  // Wait for the virtual list to mount its current track before moving keyboard focus.
  if (!queueOpen.value || event.detail !== 0) return
  await nextTick()
  const panel = queuePanel.value
  const target = panel?.querySelector<HTMLButtonElement>('[aria-current="true"]') ?? panel
  target?.focus({ preventScroll: true })
}

function closeQueueOnEscape(event: KeyboardEvent) {
  if (event.key !== 'Escape') return
  // Let the IME consume Escape while composing without triggering overlay navigation.
  if (event.isComposing || event.keyCode === 229) {
    event.stopPropagation()
    return
  }
  if (!queueOpen.value) return
  // Capture Escape before the playback page handles it, even if focus has left the queue.
  event.preventDefault()
  event.stopPropagation()
  queueOpen.value = false
  queueButton.value?.focus({ preventScroll: true })
}

function selectTrack(index: number, track: Song) {
  void store.act({ type: 'select', index }, track)
}

async function toggleDesktopLyrics() {
  const desktop = window.desktopLyrics
  if (!desktop) return
  try {
    const state = desktopLyricsOpen.value ? await desktop.close() : await desktop.open()
    desktopLyricsOpen.value = state.open
  } catch { /* The button stays available if the native window is being restored. */ }
}

onMounted(() => {
  document.addEventListener('pointerdown', outside)
  window.addEventListener('keydown', closeQueueOnEscape, true)
  const desktop = window.desktopLyrics
  if (!desktop) return
  unsubscribeDesktopLyrics = desktop.onStateChanged(state => { desktopLyricsOpen.value = state.open })
  void desktop.getState().then(state => { desktopLyricsOpen.value = state.open }).catch(() => undefined)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', outside)
  window.removeEventListener('keydown', closeQueueOnEscape, true)
  unsubscribeDesktopLyrics?.()
})
</script>

<template>
  <div v-if="queueOpen" id="playback-queue" ref="queuePanel" class="queue-panel glass" role="region" aria-label="播放队列" tabindex="-1">
    <div class="queue-title"><strong>播放队列 <small>{{ store.playback.queue.length }} 首</small></strong></div>
    <p v-if="!store.playback.queue.length" class="queue-empty">播放歌曲或把它加入队列</p>
    <PlaybackQueue v-else :queue="store.playback.queue" :current-index="store.playback.index" :reduced-motion="store.preferences.performanceMode" @select="selectTrack" />
  </div>
  <div class="player-wrapper">
    <div v-if="store.playerError || store.likeError" class="player-notice glass" role="status">
      {{ store.playerError || store.likeError }}
      <button class="icon-button" aria-label="关闭提示" @click="store.playerError = ''; store.likeError = ''"><X :size="16" /></button>
    </div>
    <footer class="player glass" aria-label="音乐播放器">
      <div class="now-playing">
        <RouterLink class="now-playing-link" :to="{ name: 'now-playing' }" aria-label="打开播放页" title="打开播放页">
          <CoverArt :artwork="displayedSong?.artwork" />
          <div><strong>{{ displayedSong?.title ?? '暂无播放' }}</strong>
            <small v-if="loadingSound" class="loading-sound" role="status">正在加载音源…</small>
            <small v-else>{{ displayedSong?.artist ?? '选择一首歌开始' }}</small>
          </div>
        </RouterLink>
      </div>
      <div class="transport">
        <div class="transport-buttons">
          <button class="icon-button" aria-label="上一首" :disabled="!song || store.playerBusy" @click="store.act({ type: 'previous' })"><SkipBack :size="19" fill="currentColor" /></button>
          <button class="round-play" :aria-label="loadingSound ? '正在加载音源' : active ? '暂停' : '播放'" :disabled="(!song && !loadingSound) || store.playerBusy" @click="togglePlayback">
            <LoaderCircle v-if="loadingSound" :size="20" class="player-spinner" /><Pause v-else-if="active" :size="20" fill="currentColor" /><Play v-else :size="19" fill="currentColor" />
          </button>
          <button class="icon-button" aria-label="下一首" :disabled="!store.playback.queue.length || store.playerBusy" @click="store.act({ type: 'next' })"><SkipForward :size="19" fill="currentColor" /></button>
        </div>
        <div class="timeline">
          <span>{{ time(position) }}</span>
          <input aria-label="播放进度" type="range" min="0" :max="store.playback.duration || 1" step="0.1" :value="position" :disabled="!song || !store.playback.duration || store.playerBusy"
            :style="{ '--range-ratio': String(store.playback.duration ? position / store.playback.duration : 0) }"
            @input="seek = Number(($event.target as HTMLInputElement).value)" @change="changePosition" />
          <span>{{ time(store.playback.duration) }}</span>
        </div>
      </div>
      <div class="player-actions">
        <button v-if="displayedSong && store.authenticated" class="icon-button like-button" :aria-pressed="liked" :aria-label="(liked ? '取消喜欢 ' : '喜欢 ') + displayedSong.title" @click="store.setLiked(displayedSong.id, !liked)"><Heart :size="18" :fill="liked ? 'currentColor' : 'none'" /></button>
        <button v-if="canUseDesktopLyrics" class="icon-button desktop-lyrics-button" :aria-pressed="desktopLyricsOpen" :aria-label="desktopLyricsOpen ? '关闭桌面歌词' : '开启桌面歌词'" :title="desktopLyricsOpen ? '关闭桌面歌词' : '开启桌面歌词'" @click="toggleDesktopLyrics"><Captions :size="18" /></button>
        <button class="icon-button mode-button" :aria-label="`播放模式：${modeLabel}`" :title="`播放模式：${modeLabel}`" @click="cyclePlayMode"><Repeat1 v-if="store.playback.mode === 'repeat-one'" :size="18" /><Shuffle v-else-if="store.playback.mode === 'shuffle'" :size="18" /><Repeat v-else :size="18" /></button>
        <button ref="queueButton" class="icon-button queue-button" :aria-pressed="queueOpen" :aria-controls="queueOpen ? 'playback-queue' : undefined" aria-label="播放队列" @click="toggleQueue"><ListMusic :size="18" /></button>
      </div>
    </footer>
  </div>
</template>
