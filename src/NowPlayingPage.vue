<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { onBeforeRouteLeave, useRouter } from 'vue-router'
import { ChevronLeft, Languages, Music2 } from 'lucide-vue-next'
import { activeLineIndex } from '../shared/lyrics'
import { prefersReducedMotion, type Lyrics } from '../shared/music'
import { bridgeCover, detailMotion, rememberCover, takeCover, visibleCover } from './detail-entry'
import { useScrollFollow } from './scroll-follow'
import { useLyricSong } from './lyric-song'
import PlayingArtwork from './PlayingArtwork.vue'
import { ApiError } from './api'
import { useMusic } from './store'

const store = useMusic()
const router = useRouter()
const displayedSong = computed(() => store.pendingSong ?? store.playback.song)
const lyricSong = useLyricSong(() => store.pendingSong?.id, () => store.playback.song?.id)
const coverUrl = computed(() => displayedSong.value?.artwork?.url)
const mac = window.desktopWindow?.usesCustomTitleBar === false
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
const reducedMotion = () => prefersReducedMotion(store.preferences, reduced.matches)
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
const art = ref<HTMLElement>()
const entry = takeCover(displayedSong.value?.id)
// Reveal the title after the artwork has crossed the caption on its way up.
const captionDelay = entry ? Math.round((entry.duration ?? detailMotion.duration) * .85) + 'ms' : undefined
let releasePreview: (() => void) | undefined
let coverFlight: Animation | undefined

function animateCover() {
  const el = art.value
  if (!entry || !el || entry.songId !== displayedSong.value?.id || reducedMotion()) return
  const end = el.getBoundingClientRect()
  if (!entry.width || !end.width) return
  // Keep the thumbnail visible while the large image decodes. Animate only the
  // transform so the lyric column and the cover's final layout stay stationary.
  releasePreview = bridgeCover(el, entry.preview)
  entry.preview = undefined
  el.classList.add('cover-in-flight')
  coverFlight = el.animate([
    { transform: `translate(${entry.x - end.x}px, ${entry.y - end.y}px) scale(${entry.width / end.width})` },
    { transform: 'none' },
  ], { ...detailMotion, duration: entry.duration ?? detailMotion.duration })
  coverFlight.onfinish = coverFlight.oncancel = () => el.classList.remove('cover-in-flight')
}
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
let followFrame = 0
let metricsDirty = false
let translationDirty = false
let centerRequested = false
let viewportWidth = 0
let inset = 0
const pendingMeasurements = new Map<number, number>()
let observedRows = new Set<Element>()

async function load(force = false) {
  const id = ++request
  const songId = lyricSong.value
  failure.value = ''
  if (!songId) {
    lyrics.value = undefined
    loading.value = Boolean(store.pendingSong)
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
  requestLayout(true)
}

function syncActiveIndex() {
  const next = timed.value ? activeLineIndex(lyricLines.value, store.pendingSong ? 0 : store.position * 1000) : -1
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

/** ResizeObserver, translations and an active-line change can all land in the same frame. */
function requestLayout(center = false) {
  centerRequested ||= center
  if (!measureFrame) measureFrame = requestAnimationFrame(applyMeasurements)
}

function applyMeasurements() {
  measureFrame = 0
  const container = viewport.value
  if (!container) return
  const width = container.clientWidth
  const widthChanged = width !== viewportWidth
  const oldPadding = verticalPadding.value
  const oldGap = rowGap.value
  // Keep a reader's current line in place when translated lines above it reflow.
  const anchor = !following.value ? indexAt(Math.max(0, container.scrollTop - oldPadding)) : -1
  const previousY = anchor >= 0 ? oldPadding + offsets.value[anchor] : 0
  const recenter = metricsDirty || translationDirty
  if (metricsDirty) {
    viewportWidth = width
    windowSize.value = { width: window.innerWidth, height: window.innerHeight }
    inset = parseFloat(getComputedStyle(container).scrollPaddingBottom) || 0
  }
  let next = heights.value
  let affectsActive = false
  if (widthChanged || translationDirty) {
    // Off-screen line heights depend on wrapping. Visible rows are corrected in this same pass.
    next = heights.value.map((height, i) => widthChanged || lyricLines.value[i]?.translation ? estimatedRowHeight : height)
    for (const row of observedRows) {
      const element = row as HTMLElement
      if (element.isConnected) pendingMeasurements.set(Number(element.dataset.lyricIndex), element.offsetHeight)
    }
  }
  for (const [index, height] of pendingMeasurements) {
    if (!height || next[index] === undefined || Math.abs(next[index] - height) < .5) continue
    if (next === heights.value) next = next.slice()
    next[index] = height
    affectsActive ||= index <= activeIndex.value
  }
  pendingMeasurements.clear()
  const changed = next !== heights.value || rowGap.value !== oldGap
  if (changed) {
    heights.value = next
    rebuildOffsets()
  }
  const center = centerRequested
  metricsDirty = translationDirty = centerRequested = false
  if (anchor >= 0 && (recenter || changed)) {
    container.scrollTop += verticalPadding.value + offsets.value[anchor] - previousY
  } else if (center || recenter || affectsActive) {
    scrollActive(recenter || (!center && !followFrame))
  }
  if (changed || center || recenter) updateRange()
}

function resetVirtualization() {
  // Discard measurements queued for the previous song before resetting the layout.
  stopFollowingAnimation()
  pendingMeasurements.clear()
  heights.value = lyricLines.value.map(() => estimatedRowHeight)
  rebuildOffsets()
  first.value = 0
  last.value = Math.min(lyricLines.value.length, 20)
  if (viewport.value) viewport.value.scrollTop = 0
  updateViewportMetrics()
}

function updateViewportMetrics() {
  metricsDirty = true
  requestLayout()
}

function stopFollowingAnimation() {
  cancelAnimationFrame(followFrame)
  followFrame = 0
}

function scrollActive(immediate = false) {
  stopFollowingAnimation()
  const container = viewport.value
  const index = activeIndex.value
  if (!container || index < 0 || !following.value || !heights.value[index]) return
  // Prefix offsets keep the target independent of whether the active row is currently mounted.
  // Center the current lyric in the readable area while later lines pass behind the bar.
  const target = verticalPadding.value + offsets.value[index] + (heights.value[index] - container.clientHeight + inset) / 2
  const top = Math.max(0, Math.min(target, container.scrollHeight - container.clientHeight))
  const start = container.scrollTop
  const distance = top - start
  if (immediate || reducedMotion() || !mac || Math.abs(distance) > container.clientHeight) {
    // Long seeks should not animate through hundreds of unmeasured lines.
    container.scrollTo({ top, behavior: !mac && !immediate && !reducedMotion() ? 'smooth' : 'instant' })
    return
  }
  if (Math.abs(distance) < .5) return
  const duration = Math.min(340, 220 + Math.abs(distance) * .85)
  const begin = performance.now()
  function advance(now: number) {
    const t = Math.max(0, Math.min(1, (now - begin) / duration))
    // Smooth acceleration at the start, then ease gently into the next line.
    const progress = 1 - (1 - t) ** 3 * (1 + 3 * t)
    container!.scrollTop = start + distance * progress
    followFrame = t < 1 ? requestAnimationFrame(advance) : 0
  }
  followFrame = requestAnimationFrame(advance)
}

// Record the presentation rect even if Back interrupts the opening flight.
onBeforeRouteLeave(() => {
  const el = art.value
  const song = displayedSong.value
  if (!el || !song || !mac || reducedMotion()) return
  const { x, y, width } = el.getBoundingClientRect()
  rememberCover({ songId: song.id, x, y, width, preview: visibleCover(el), returning: true })
})

function goBack() {
  if (router.options.history.state.back) router.back()
  else void router.push({ name: 'daily' })
}

function onKey(event: KeyboardEvent) {
  // A held Escape key repeats after the first press closed an overlay; do not skip past it.
  if (event.key === 'Escape' && !event.repeat) goBack()
}

watch(lyricSong, () => {
  // Reading belongs to one song; the next song starts with its own active line.
  following.value = true
  void load()
}, { immediate: true })
watch(coverUrl, () => {
  coverFailed.value = false
  releasePreview?.()
  coverFlight?.cancel()
})
watch([timed, lyricLines, () => store.position, () => store.pendingSong], syncActiveIndex, { immediate: true })
// Do not let a queued centering frame undo a wheel, touch or keyboard scroll.
watch(following, enabled => { if (!enabled) stopFollowingAnimation() }, { flush: 'sync' })
watch(activeIndex, () => requestLayout(true), { flush: 'post' })
watch(visibleLines, syncObservedRows, { flush: 'post' })
watch(viewport, element => {
  viewportObserver?.disconnect()
  if (element) viewportObserver?.observe(element)
  updateViewportMetrics()
}, { flush: 'post' })
watch(lyricLines, resetVirtualization, { flush: 'post' })
// Translation changes can alter wrapped row heights, so invalidate only affected measurements.
watch(showTranslation, () => {
  translationDirty = true
  requestLayout()
}, { flush: 'post' })

onMounted(() => {
  animateCover()
  document.addEventListener('keydown', onKey)
  window.addEventListener('resize', updateViewportMetrics)
  rowObserver = new ResizeObserver(entries => {
    for (const entry of entries) {
      const index = Number(entry.target.getAttribute('data-lyric-index'))
      if (Number.isInteger(index) && observedRows.has(entry.target)) {
        pendingMeasurements.set(index, entry.borderBoxSize[0]?.blockSize ?? entry.contentRect.height)
      }
    }
    requestLayout()
  })
  viewportObserver = new ResizeObserver(updateViewportMetrics)
  if (viewport.value) viewportObserver.observe(viewport.value)
  updateViewportMetrics()
  syncObservedRows()
})
onBeforeUnmount(() => {
  stopFollowingAnimation()
  releasePreview?.()
  coverFlight?.cancel()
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
        <div ref="art" class="now-playing-art">
          <PlayingArtwork v-if="coverUrl && !coverFailed && mac && !reducedMotion()" large
            :src="coverUrl" :alt="`${displayedSong.title} 专辑封面`" @error="coverFailed = true" />
          <img v-else-if="coverUrl && !coverFailed" :key="coverUrl" :src="coverUrl" :alt="`${displayedSong.title} 专辑封面`" decoding="async" @error="coverFailed = true" />
          <Music2 v-else :size="64" :stroke-width="1.2" />
        </div>
        <header class="now-playing-meta" :style="{ animationDelay: captionDelay }">
          <h1 :title="displayedSong.title">{{ displayedSong.title }}</h1>
          <p>
            <span v-if="displayedSong.album" :title="displayedSong.album">{{ displayedSong.album }}</span>
            <span v-if="displayedSong.artist" :title="displayedSong.artist">{{ displayedSong.artist }}</span>
          </p>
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
