<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ChevronLeft, Languages, Music2 } from 'lucide-vue-next'
import { activeLineIndex } from '../shared/lyrics'
import type { Lyrics } from '../shared/music'
import { useScrollFollow } from './scroll-follow'
import { ApiError, useMusic } from './store'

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
const activeIndex = computed(() => timed.value ? activeLineIndex(lyricLines.value, store.position * 1000) : -1)
const loading = ref(false)
const failure = ref('')
const coverFailed = ref(false)
const viewport = ref<HTMLElement>()
const { following, onWheel, onTouchStart, onTouchMove, onScrollKey } = useScrollFollow(viewport)
let request = 0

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

function scrollActive(immediate = false) {
  const container = viewport.value
  const index = activeIndex.value
  if (!container || index < 0 || !following.value) return
  const line = container.querySelector<HTMLElement>(`[data-lyric-index="${index}"]`)
  if (!line) return
  // Use layout offsets so the active row's scale animation cannot shift its scroll target.
  const top = line.offsetTop + (line.offsetHeight - container.clientHeight) / 2
  const reduced = store.preferences.reducedMotion || window.matchMedia('(prefers-reduced-motion: reduce)').matches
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
watch(activeIndex, () => { void nextTick(() => scrollActive()) })
// Measure the new row heights after Vue adds or removes translations.
watch(showTranslation, () => scrollActive(true), { flush: 'post' })
watch(lyrics, () => {
  void nextTick(() => scrollActive(true))
}, { flush: 'post' })

onMounted(() => {
  document.addEventListener('keydown', onKey)
})
onBeforeUnmount(() => {
  request++
  document.removeEventListener('keydown', onKey)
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
          @wheel.passive="onWheel" @touchstart.passive="onTouchStart" @touchmove.passive="onTouchMove" @keydown="onScrollKey">
          <div v-if="loading" class="lyrics-state" role="status"><span class="spinner"></span><span>正在加载歌词…</span></div>
          <div v-else-if="failure" class="lyrics-state lyrics-error" role="alert">
            <strong>{{ failure }}</strong>
            <button class="secondary-button" type="button" @click="load(true)">重试</button>
          </div>
          <div v-else-if="!lyricLines.length" class="lyrics-state">暂无歌词</div>
          <ol v-else class="lyrics-list" :class="{ untimed: !timed }">
            <li v-for="(line, index) in lyricLines" :key="`${line.timeMs ?? 'text'}-${index}`" :data-lyric-index="index" :class="{ active: index === activeIndex }" :aria-current="index === activeIndex ? 'true' : undefined">
              {{ line.text }}
              <span v-if="showTranslation && line.translation" class="lyric-translation">{{ line.translation }}</span>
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
.lyrics-viewport:focus-visible { outline: 2px solid rgba(255, 255, 255, .65); outline-offset: -2px; }
/* Float the action outside the lyric mask so it stays legible without moving the reader's lines. */
.return-lyric { position: absolute; align-self: center; bottom: 0; padding: 6px 14px; border: 1px solid rgba(255, 255, 255, .3); border-radius: 20px; background: #303033; color: #fff; font-size: 13px; }
.return-lyric:hover { background: #424247; }
</style>
