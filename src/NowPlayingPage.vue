<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useRouter } from 'vue-router'
import { ChevronLeft, Languages, Music2 } from 'lucide-vue-next'
import { activeLineIndex } from '../shared/lyrics'
import type { Lyrics } from '../shared/music'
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
let request = 0
let resumeTimer: number | undefined
let pausedUntil = 0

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

function pauseAutoScroll() {
  pausedUntil = Date.now() + 4000
  window.clearTimeout(resumeTimer)
  resumeTimer = window.setTimeout(() => {
    pausedUntil = 0
    void nextTick(() => scrollActive())
  }, 4000)
}

function scrollActive(immediate = false) {
  const container = viewport.value
  const index = activeIndex.value
  if (!container || index < 0 || Date.now() < pausedUntil) return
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
  if (event.key === 'Escape') goBack()
}

watch(() => displayedSong.value?.id, () => { void load() }, { immediate: true })
watch(coverUrl, () => { coverFailed.value = false })
watch(activeIndex, () => { void nextTick(() => scrollActive()) })
// Measure the new row heights after Vue adds or removes translations.
watch(showTranslation, () => scrollActive(true), { flush: 'post' })
watch(lyrics, () => {
  pausedUntil = 0
  void nextTick(() => scrollActive(true))
}, { flush: 'post' })

onMounted(() => {
  document.addEventListener('keydown', onKey)
})
onBeforeUnmount(() => {
  request++
  window.clearTimeout(resumeTimer)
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
          <h1>{{ displayedSong.title }}</h1>
          <p>{{ displayedSong.album }} · {{ displayedSong.artist }}</p>
        </header>
      </div>

      <div class="now-playing-details">
        <div ref="viewport" class="lyrics-viewport" @wheel.passive="pauseAutoScroll" @touchstart.passive="pauseAutoScroll">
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
      </div>
    </div>
  </section>
</template>
