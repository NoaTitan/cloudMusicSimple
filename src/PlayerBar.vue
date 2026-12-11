<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { AudioLines, Captions, Heart, ListMusic, LoaderCircle, Pause, Play, Repeat, Repeat1, Shuffle, SkipBack, SkipForward, X } from 'lucide-vue-next'
import CoverArt from './CoverArt.vue'
import PlaybackQueue from './PlaybackQueue.vue'
import { soundQualities, soundQualityLabels, type ChorusSegment, type PlayMode, type Song, type SoundQuality } from '../shared/music'
import { useMusic } from './store'

const store = useMusic()
const queueOpen = ref(false)
const queuePanel = ref<HTMLElement>()
const queueButton = ref<HTMLButtonElement>()
const qualityOpen = ref(false)
const qualityPanel = ref<HTMLElement>()
const qualityButton = ref<HTMLButtonElement>()
const qualityMenuStyle = ref<Record<string, string>>({})
const seek = ref<number>()
const desktopLyricsOpen = ref(false)
const canUseDesktopLyrics = Boolean(window.desktopLyrics)
let unsubscribeDesktopLyrics: (() => void) | undefined
const chorusSegments = shallowRef<ChorusSegment[]>([])
let chorusRequest = 0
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
const qualityLabel = computed(() => soundQualityLabels[store.preferences.soundQuality])
/** Keep markers inside the playable duration (trial clips can be shorter than the catalog length). */
const chorusMarks = computed(() => {
  const duration = store.playback.duration
  if (!duration || store.pendingSong) return []
  return chorusSegments.value
    .filter(segment => segment.start < duration)
    .map(segment => ({
      start: segment.start,
      startRatio: segment.start / duration,
    }))
})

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

function seekChorus(start: number) {
  if (!song.value || store.playerBusy || !store.playback.duration) return
  store.seekTo(Math.min(start, store.playback.duration))
}

watch([() => displayedSong.value?.id, () => store.authenticated], ([id, authenticated]) => {
  const request = ++chorusRequest
  chorusSegments.value = []
  if (!id || !authenticated) return
  void store.loadChorus(id).then(chorus => {
    if (request !== chorusRequest) return
    chorusSegments.value = chorus.segments
  }).catch(() => {
    // Missing chorus data is normal; keep the timeline clear instead of surfacing an error.
    if (request === chorusRequest) chorusSegments.value = []
  })
}, { immediate: true })

function outside(event: PointerEvent) {
  const target = event.target
  if (!(target instanceof Node)) return
  if (queueOpen.value && !queuePanel.value?.contains(target) && !queueButton.value?.contains(target)) {
    queueOpen.value = false
  }
  if (qualityOpen.value && !qualityPanel.value?.contains(target) && !qualityButton.value?.contains(target)) {
    qualityOpen.value = false
  }
}

/** Anchor the menu to the trigger so it stays above the quality button, not the window edge. */
function placeQualityMenu(width: number) {
  const button = qualityButton.value
  if (!button) return
  const buttonRect = button.getBoundingClientRect()
  // Clear the whole player chrome; gap from the icon alone still sits on the bar.
  const playerRect = (button.closest('.player') ?? button).getBoundingClientRect()
  const gap = 12
  const left = Math.max(8, Math.min(
    buttonRect.left + buttonRect.width / 2 - width / 2,
    window.innerWidth - width - 8,
  ))
  qualityMenuStyle.value = {
    left: `${Math.round(left)}px`,
    right: 'auto',
    bottom: `${Math.round(window.innerHeight - playerRect.top + gap)}px`,
  }
}

function positionQualityMenu() {
  if (!qualityOpen.value) return
  const panel = qualityPanel.value
  if (!panel) return
  // First paint can report 0 width; fall back to the CSS min-width so left is not button.right.
  placeQualityMenu(Math.max(panel.offsetWidth, 132))
}

function scheduleQualityMenuPosition() {
  // Wait for Vue to mount the panel, then for layout so offsetWidth is real.
  void nextTick(() => {
    requestAnimationFrame(() => {
      positionQualityMenu()
      requestAnimationFrame(positionQualityMenu)
    })
  })
}

async function toggleQueue(event: MouseEvent) {
  qualityOpen.value = false
  queueOpen.value = !queueOpen.value
  // Wait for the virtual list to mount its current track before moving keyboard focus.
  if (!queueOpen.value || event.detail !== 0) return
  await nextTick()
  const panel = queuePanel.value
  const target = panel?.querySelector<HTMLButtonElement>('[aria-current="true"]') ?? panel
  target?.focus({ preventScroll: true })
}

async function toggleQuality(event: MouseEvent) {
  queueOpen.value = false
  if (qualityOpen.value) {
    qualityOpen.value = false
    return
  }
  // Place it before the first paint so the open spring does not play off-screen.
  placeQualityMenu(132)
  qualityOpen.value = true
  scheduleQualityMenuPosition()
  if (event.detail !== 0) return
  await nextTick()
  const selected = qualityPanel.value?.querySelector<HTMLButtonElement>('[aria-selected="true"]')
  selected?.focus({ preventScroll: true })
}

async function chooseQuality(quality: SoundQuality) {
  qualityOpen.value = false
  await store.setSoundQuality(quality)
  qualityButton.value?.focus({ preventScroll: true })
}

function closeOverlaysOnEscape(event: KeyboardEvent) {
  if (event.key !== 'Escape') return
  // Let the IME consume Escape while composing without triggering overlay navigation.
  if (event.isComposing || event.keyCode === 229) {
    event.stopPropagation()
    return
  }
  if (qualityOpen.value) {
    event.preventDefault()
    event.stopPropagation()
    qualityOpen.value = false
    qualityButton.value?.focus({ preventScroll: true })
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
  window.addEventListener('keydown', closeOverlaysOnEscape, true)
  window.addEventListener('resize', positionQualityMenu)
  const desktop = window.desktopLyrics
  if (!desktop) return
  unsubscribeDesktopLyrics = desktop.onStateChanged(state => { desktopLyricsOpen.value = state.open })
  void desktop.getState().then(state => { desktopLyricsOpen.value = state.open }).catch(() => undefined)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', outside)
  window.removeEventListener('keydown', closeOverlaysOnEscape, true)
  window.removeEventListener('resize', positionQualityMenu)
  unsubscribeDesktopLyrics?.()
})
</script>

<template>
  <Transition name="panel-up">
  <div v-if="queueOpen" id="playback-queue" ref="queuePanel" class="queue-panel glass" role="region" aria-label="播放队列" tabindex="-1">
    <div class="queue-title"><strong>播放队列 <small>{{ store.playback.queue.length }} 首</small></strong></div>
    <p v-if="!store.playback.queue.length" class="queue-empty">播放歌曲或把它加入队列</p>
    <PlaybackQueue v-else :queue="store.playback.queue" :current-index="store.playback.index" :reduced-motion="store.preferences.performanceMode" @select="selectTrack" />
  </div>
  </Transition>
  <Transition name="panel-up">
  <div v-if="qualityOpen" id="sound-quality-menu" ref="qualityPanel" class="quality-menu glass" role="listbox" aria-label="播放音质" :style="qualityMenuStyle">
    <button
      v-for="quality in soundQualities"
      :key="quality"
      type="button"
      role="option"
      class="quality-option"
      :aria-selected="store.preferences.soundQuality === quality"
      @click="chooseQuality(quality)"
    >{{ soundQualityLabels[quality] }}</button>
  </div>
  </Transition>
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
          <div class="timeline-slider">
            <button
              v-for="(mark, index) in chorusMarks"
              :key="'mark-' + index"
              type="button"
              class="chorus-mark"
              :style="{ left: `${mark.startRatio * 100}%` }"
              :aria-label="`跳到副歌 ${time(mark.start)}`"
              :title="`副歌 ${time(mark.start)}`"
              :disabled="!song || store.playerBusy"
              @pointerdown.stop
              @click.stop="seekChorus(mark.start)"
            ></button>
            <input aria-label="播放进度" type="range" min="0" :max="store.playback.duration || 1" step="0.1" :value="position" :disabled="!song || !store.playback.duration || store.playerBusy"
              :style="{ '--range-ratio': String(store.playback.duration ? position / store.playback.duration : 0) }"
              @input="seek = Number(($event.target as HTMLInputElement).value)" @change="changePosition" />
          </div>
          <span>{{ time(store.playback.duration) }}</span>
        </div>
      </div>
      <div class="player-actions">
        <button v-if="displayedSong && store.authenticated" class="icon-button like-button" :aria-pressed="liked" :aria-label="(liked ? '取消喜欢 ' : '喜欢 ') + displayedSong.title" @click="store.setLiked(displayedSong.id, !liked)"><Heart :size="18" :fill="liked ? 'currentColor' : 'none'" /></button>
        <button v-if="canUseDesktopLyrics" class="icon-button desktop-lyrics-button" :aria-pressed="desktopLyricsOpen" :aria-label="desktopLyricsOpen ? '关闭桌面歌词' : '开启桌面歌词'" :title="desktopLyricsOpen ? '关闭桌面歌词' : '开启桌面歌词'" @click="toggleDesktopLyrics"><Captions :size="18" /></button>
        <button ref="qualityButton" class="icon-button quality-button" :aria-expanded="qualityOpen" :aria-controls="qualityOpen ? 'sound-quality-menu' : undefined" :aria-label="`播放音质：${qualityLabel}`" :title="`播放音质：${qualityLabel}`" @click="toggleQuality"><AudioLines :size="18" /></button>
        <button class="icon-button mode-button" :aria-label="`播放模式：${modeLabel}`" :title="`播放模式：${modeLabel}`" @click="cyclePlayMode"><Repeat1 v-if="store.playback.mode === 'repeat-one'" :size="18" /><Shuffle v-else-if="store.playback.mode === 'shuffle'" :size="18" /><Repeat v-else :size="18" /></button>
        <button ref="queueButton" class="icon-button queue-button" :aria-pressed="queueOpen" :aria-controls="queueOpen ? 'playback-queue' : undefined" aria-label="播放队列" @click="toggleQueue"><ListMusic :size="18" /></button>
      </div>
    </footer>
  </div>
</template>
