<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ChevronLeft, Languages, Music2 } from 'lucide-vue-next'
import { activeLineIndex } from '../shared/lyrics'
import { prefersReducedMotion, type Lyrics } from '../shared/music'
import { useScrollFollow } from './scroll-follow'
import { ApiError } from './api'
import { useMusic } from './store'

const store = useMusic()
const router = useRouter()
const displayedSong = computed(() => store.pendingSong ?? store.playback.song)
const coverUrl = computed(() => displayedSong.value?.artwork?.url)
const lyrics = shallowRef<Lyrics>()
const lyricLines = computed(() => lyrics.value?.lines ?? [])
const hasTranslation = computed(() => lyricLines.value.some(line => line.translation))
// Keep this playback-page choice persistent and independent from desktop lyrics.
const showTranslation = computed({
  get: () => store.preferences.showTranslation,
  set: value => store.setPreference('showTranslation', value),
})
const timed = computed(() => lyrics.value?.timed ?? false)
// Only commit when the line changes so the 250ms playback clock does not rebind every row.
const activeIndex = ref(-1)
const loading = ref(false)
const failure = ref('')
const coverFailed = ref(false)
const viewport = ref<HTMLElement>()
const list = ref<HTMLElement>()
const { following, onWheel, onTouchStart, onTouchMove, onScrollKey } = useScrollFollow(viewport)
const estimatedRowHeight = 30
const overscan = 8
const heights = shallowRef<number[]>([])
const offsets = shallowRef<number[]>([0])
const first = ref(0)
const last = ref(0)
const windowSize = ref({ width: window.innerWidth, height: window.innerHeight })
const visibleLines = computed(() => lyricLines.value.slice(first.value, last.value).map((line, offset) => ({ line, index: first.value + offset })))
const rowGap = computed(() => windowSize.value.width <= 700 || windowSize.value.height <= 760 ? 14 : 18)
const verticalPadding = computed(() => windowSize.value.height * (windowSize.value.width <= 700 ? .22 : windowSize.value.height <= 760 ? .24 : .3))
const totalHeight = computed(() => offsets.value[lyricLines.value.length] ?? 0)
const spacerHeight = computed(() => verticalPadding.value * 2 + totalHeight.value)
let request = 0
let rowObserver: ResizeObserver | undefined
let viewportObserver: ResizeObserver | undefined
let rangeFrame = 0
let measureFrame = 0
const pendingMeasurements = new Map<number, number>()
let observedRows = new Set<Element>()

async function load(force = false) {
  const id = ++request
  const songId = displayedSong.value?.id
  failure.value = ''
  if (!songId) {
    lyrics.value = undefined
    loading.value = false
    return
  }
  lyrics.value = undefined
  loading.value = true
  try {
    const loaded = await store.loadLyrics(songId, force)
    if (id === request) lyrics.value = loaded
  } catch (error) {
    if (id !== request) return
    if (error instanceof ApiError && error.code === 'AUTH') store.expire()
    else failure.value = error instanceof Error ? error.message : '歌词加载失败'
  } finally {
    if (id === request) loading.value = false
  }
}

function resumeFollowing() {
  following.value = true
  viewport.value?.focus({ preventScroll: true })
  scrollActive()
}

function syncActiveIndex() {
  const next = timed.value ? activeLineIndex(lyricLines.value, store.position * 1000) : -1
  if (activeIndex.value !== next) activeIndex.value = next
}

function rebuildOffsets() {
  const next = [0]
  const count = heights.value.length
  for (let index = 0; index < count; index++) {
    next.push(next[index] + heights.value[index] + (index < count - 1 ? rowGap.value : 0))
  }
  offsets.value = next
}

function indexAt(offset: number) {
  const count = heights.value.length
  if (!count) return 0
  let low = 0
  let high = count - 1
  while (low < high) {
    const middle = (low + high) >> 1
    if (offsets.value[middle + 1] <= offset) low = middle + 1
    else high = middle
  }
  return low
}

function updateRange() {
  const container = viewport.value
  const count = lyricLines.value.length
  if (!container || !count) {
    first.value = 0
    last.value = 0
    return
  }
  const start = indexAt(Math.max(0, container.scrollTop - verticalPadding.value))
  const end = indexAt(Math.max(0, container.scrollTop + container.clientHeight - verticalPadding.value))
  first.value = Math.max(0, start - overscan)
  last.value = Math.min(count, end + 1 + overscan)
}

function scheduleRange() {
  if (rangeFrame) return
  rangeFrame = requestAnimationFrame(() => { rangeFrame = 0; updateRange() })
}

function syncObservedRows() {
  if (!rowObserver) return
  if (!list.value) {
    for (const row of observedRows) rowObserver.unobserve(row)
    observedRows.clear()
    return
  }
  // Diff against the previous window so sliding the virtual list does not reconnect every row.
  const next = new Set<Element>()
  for (const row of list.value.querySelectorAll<HTMLElement>('[data-lyric-index]')) {
    next.add(row)
    if (!observedRows.has(row)) rowObserver.observe(row)
  }
  for (const row of observedRows) {
    if (!next.has(row)) rowObserver.unobserve(row)
  }
  observedRows = next
}

function applyMeasurements() {
  measureFrame = 0
  const affectsActive = [...pendingMeasurements.keys()].some(index => index <= activeIndex.value)
  const next = heights.value.slice()
  let changed = false
  for (const [index, height] of pendingMeasurements) {
    if (next[index] === undefined || Math.abs(next[index] - height) < .5) continue
    next[index] = height
    changed = true
  }
  pendingMeasurements.clear()
  if (!changed) return
  heights.value = next
  rebuildOffsets()
  updateRange()
  if (affectsActive && following.value) scrollActive(true)
}

function resetVirtualization() {
  // Discard measurements queued for the previous song before resetting the layout.
  pendingMeasurements.clear()
  if (measureFrame) cancelAnimationFrame(measureFrame)
  measureFrame = 0
  heights.value = lyricLines.value.map(() => estimatedRowHeight)
  rebuildOffsets()
  first.value = 0
  last.value = Math.min(lyricLines.value.length, 20)
  if (viewport.value) viewport.value.scrollTop = 0
  void nextTick(() => {
    syncObservedRows()
    updateRange()
    scrollActive(true)
  })
}

function invalidateTranslationHeights() {
  pendingMeasurements.clear()
  if (measureFrame) cancelAnimationFrame(measureFrame)
  measureFrame = 0
  const next = heights.value.slice()
  for (let index = 0; index < lyricLines.value.length; index++) {
    if (lyricLines.value[index].translation) next[index] = estimatedRowHeight
  }
  heights.value = next
  rebuildOffsets()
  void nextTick(() => {
    syncObservedRows()
    updateRange()
    scrollActive(true)
  })
}

function updateViewportMetrics() {
  windowSize.value = { width: window.innerWidth, height: window.innerHeight }
  // Row gaps and edge padding change at responsive breakpoints.
  rebuildOffsets()
  scheduleRange()
  if (following.value) scrollActive(true)
}

function scrollActive(immediate = false) {
  const container = viewport.value
  const index = activeIndex.value
  if (!container || index < 0 || !following.value || !heights.value[index]) return
  // Prefix offsets keep the target independent of whether the active row is currently mounted.
  const target = verticalPadding.value + offsets.value[index] + (heights.value[index] - container.clientHeight) / 2
  const top = Math.max(0, Math.min(target, container.scrollHeight - container.clientHeight))
  const reduced = prefersReducedMotion(store.preferences, window.matchMedia('(prefers-reduced-motion: reduce)').matches)
  container.scrollTo({ top, behavior: immediate || reduced ? 'auto' : 'smooth' })
}

function goBack() {
  if (router.options.history.state.back) router.back()
  else void router.push({ name: 'daily' })
}

function onKey(event: KeyboardEvent) {
  // A held Escape key repeats after the first press closed an overlay; do not skip past it.
  if (event.key === 'Escape' && !event.repeat) goBack()
}

watch(() => displayedSong.value?.id, () => {
  // Reading belongs to one song; the next song starts with its own active line.
  following.value = true
  void load()
}, { immediate: true })
watch(coverUrl, () => { coverFailed.value = false })
watch([timed, lyricLines, () => store.position], syncActiveIndex, { immediate: true })
watch(activeIndex, () => { void nextTick(() => scrollActive()) })
watch(visibleLines, syncObservedRows, { flush: 'post' })
watch(viewport, element => {
  viewportObserver?.disconnect()
  if (element) viewportObserver?.observe(element)
  updateViewportMetrics()
}, { flush: 'post' })
watch(lyricLines, resetVirtualization, { flush: 'post' })
// Translation changes can alter wrapped row heights, so invalidate only affected measurements.
watch(showTranslation, invalidateTranslationHeights, { flush: 'post' })

onMounted(() => {
  document.addEventListener('keydown', onKey)
  window.addEventListener('resize', updateViewportMetrics)
  rowObserver = new ResizeObserver(entries => {
    for (const entry of entries) {
      const index = Number(entry.target.getAttribute('data-lyric-index'))
      if (Number.isInteger(index)) pendingMeasurements.set(index, (entry.target as HTMLElement).offsetHeight)
    }
    if (!measureFrame) measureFrame = requestAnimationFrame(applyMeasurements)
  })
  viewportObserver = new ResizeObserver(() => {
    updateViewportMetrics()
    scheduleRange()
    if (following.value) scrollActive(true)
  })
  if (viewport.value) viewportObserver.observe(viewport.value)
  updateViewportMetrics()
  syncObservedRows()
  updateRange()
  scrollActive(true)
})
onBeforeUnmount(() => {
  request++
  document.removeEventListener('keydown', onKey)
  window.removeEventListener('resize', updateViewportMetrics)
  rowObserver?.disconnect()
  viewportObserver?.disconnect()
  observedRows.clear()
  cancelAnimationFrame(rangeFrame)
  cancelAnimationFrame(measureFrame)
})
</script>

<template>
  <section class="now-playing-page">
    <header class="now-playing-header">
      <button class="icon-button" type="button" aria-label="返回上一页" title="返回" @click="goBack"><ChevronLeft :size="26" /></button>
      <button
        v-if="hasTranslation"
        class="icon-button"
        type="button"
        aria-label="歌词翻译"
        :aria-pressed="showTranslation"
        :title="showTranslation ? '隐藏歌词翻译' : '显示歌词翻译'"
        @click="showTranslation = !showTranslation"
      ><Languages :size="21" aria-hidden="true" /></button>
    </header>

    <div v-if="!displayedSong" class="now-playing-empty">
      <Music2 :size="34" :stroke-width="1.4" />
      <strong>还没有播放歌曲</strong>
      <span>从每日推荐、收藏或搜索结果中选择一首歌</span>
    </div>

    <div v-else class="now-playing-layout">
      <div class="now-playing-left">
        <div class="now-playing-art">
          <img v-if="coverUrl && !coverFailed" :src="coverUrl" :alt="`${displayedSong.title} 专辑封面`" decoding="async" @error="coverFailed = true" />
          <Music2 v-else :size="64" :stroke-width="1.2" />
        </div>
        <header class="now-playing-meta">
          <h1 :title="displayedSong.title">{{ displayedSong.title }}</h1>
          <p :title="`${displayedSong.album} · ${displayedSong.artist}`">{{ displayedSong.album }} · {{ displayedSong.artist }}</p>
        </header>
      </div>

      <div class="now-playing-details">
        <div ref="viewport" class="lyrics-viewport" :tabindex="lyricLines.length ? 0 : undefined" role="region" aria-label="歌词"
          @scroll.passive="scheduleRange" @wheel.passive="onWheel" @touchstart.passive="onTouchStart" @touchmove.passive="onTouchMove" @keydown="onScrollKey">
          <div v-if="loading" class="lyrics-state" role="status"><span class="spinner"></span><span>正在加载歌词…</span></div>
          <div v-else-if="failure" class="lyrics-state lyrics-error" role="alert">
            <strong>{{ failure }}</strong>
            <button class="secondary-button" type="button" @click="load(true)">重试</button>
          </div>
          <div v-else-if="!lyricLines.length" class="lyrics-state">暂无歌词</div>
          <ol v-else ref="list" class="lyrics-list lyrics-virtual" :class="{ untimed: !timed }" :style="{ height: spacerHeight + 'px' }">
            <li v-for="row in visibleLines" :key="`${row.line.timeMs ?? 'text'}-${row.index}`" :data-lyric-index="row.index" :style="{ top: verticalPadding + offsets[row.index] + 'px' }" :class="{ active: row.index === activeIndex }" :aria-current="row.index === activeIndex ? 'true' : undefined" :aria-posinset="row.index + 1" :aria-setsize="lyricLines.length">
              {{ row.line.text }}
              <span v-if="showTranslation && row.line.translation" class="lyric-translation">{{ row.line.translation }}</span>
            </li>
          </ol>
        </div>
        <button v-if="!following && activeIndex >= 0" type="button" class="return-lyric" @click="resumeFollowing">回到当前歌词</button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.now-playing-details { position: relative; }
.lyrics-list.lyrics-virtual { display: block; padding: 0; }
.lyrics-virtual li { position: absolute; left: 4%; right: 4%; box-sizing: border-box; margin: 0; }
.lyrics-viewport:focus-visible { outline: 2px solid rgba(255, 255, 255, .65); outline-offset: -2px; }
/* Float the action outside the lyric mask so it stays legible without moving the reader's lines. */
.return-lyric { position: absolute; align-self: center; bottom: 0; padding: 6px 14px; border: 1px solid rgba(255, 255, 255, .3); border-radius: var(--radius-panel); background: #303033; color: #fff; font-size: 13px; }
.return-lyric:hover { background: #424247; }
</style>
