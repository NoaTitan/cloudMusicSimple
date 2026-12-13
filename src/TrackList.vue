<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { AudioLines, Heart, ListPlus, Play } from 'lucide-vue-next'
import CoverArt from './CoverArt.vue'
import { likeFeedback } from './player-feedback'
import { useMusic } from './store'
import type { Song } from '../shared/music'

const props = defineProps<{ songs: Song[] }>()
const store = useMusic()
const area = ref<HTMLElement>()
const rowHeight = 66
const virtual = computed(() => props.songs.length > 14)
const first = ref(0)
const last = ref(19)
const start = computed(() => virtual.value ? first.value : 0)
const finish = computed(() => virtual.value ? last.value : props.songs.length)
const items = computed(() => props.songs.slice(start.value, finish.value))
// The list identity changes only when a page is replaced, so playback does not refilter every row click.
const playableIds = computed(() => props.songs.filter(item => item.availability !== 'unavailable').map(item => item.id))
let viewport: HTMLElement | null | undefined
let observer: ResizeObserver | undefined
let frame = 0
let previousScroll = 0

function updateRange() {
  if (!area.value || !viewport || !virtual.value) return
  const bounds = viewport.getBoundingClientRect()
  const offset = area.value.getBoundingClientRect().top
  const delta = viewport.scrollTop - previousScroll
  previousScroll = viewport.scrollTop
  // Keep the first trackpad delta covered in either direction. Allow four frames
  // to fetch and decode upcoming covers, capped so a scrollbar jump stays cheap.
  const ahead = Math.min(16, Math.ceil(Math.abs(delta) * 4 / rowHeight))
  const before = Math.max(6, 3 + (delta < 0 ? ahead : 0))
  const after = Math.max(6, 3 + (delta > 0 ? ahead : 0))
  first.value = Math.max(0, Math.min(props.songs.length, Math.floor((bounds.top - offset) / rowHeight) - before))
  last.value = Math.max(first.value, Math.min(props.songs.length, Math.ceil((bounds.bottom - offset) / rowHeight) + after))
}

function onScroll() {
  if (frame) return
  frame = requestAnimationFrame(() => { frame = 0; updateRange() })
}

onMounted(() => {
  viewport = area.value?.closest('main')
  if (!viewport || !area.value) return
  viewport.addEventListener('scroll', onScroll, { passive: true })
  observer = new ResizeObserver(onScroll)
  observer.observe(viewport)
  observer.observe(area.value)
  updateRange()
})
watch(() => props.songs, updateRange, { flush: 'post' })
onBeforeUnmount(() => {
  viewport?.removeEventListener('scroll', onScroll)
  observer?.disconnect()
  cancelAnimationFrame(frame)
})

function time(value: number) {
  return value > 0 ? `${Math.floor(value / 60)}:${String(Math.floor(value % 60)).padStart(2, '0')}` : '—'
}

function playFrom(song: Song) {
  const ids = playableIds.value
  if (ids.length) void store.act({ type: 'play', ids, start: song.id }, song)
}
</script>

<template>
  <div class="track-table glass" role="table" aria-label="曲目" :aria-rowcount="songs.length + 1">
    <div class="track-row track-head" role="row" aria-rowindex="1">
      <span role="columnheader" class="track-number">#</span><span role="columnheader">歌曲</span>
      <span role="columnheader" class="track-album">专辑</span><span role="columnheader" class="track-time">时长</span><span role="columnheader" aria-label="操作"></span>
    </div>
    <div ref="area" role="rowgroup">
      <div v-if="virtual" :style="{ height: start * rowHeight + 'px' }" aria-hidden="true"></div>
      <div v-for="(song, index) in items" :key="song.id + '-' + (start + index)" class="track-row" role="row" :aria-rowindex="start + index + 2" :class="{ selected: (store.pendingSong?.id ?? store.currentSongId) === song.id }">
        <span class="track-number" role="cell">
          <AudioLines v-if="store.playingSongId === song.id" :size="16" />
          <template v-else>{{ String(start + index + 1).padStart(2, '0') }}</template>
        </span>
        <div class="track-title-cell" role="cell">
          <button class="track-title-button" :aria-label="'播放 ' + song.title" :disabled="song.availability === 'unavailable'" @click="playFrom(song)">
            <CoverArt :artwork="song.artwork" :eager="virtual" />
            <span class="track-text"><strong>{{ song.title }}</strong><small>{{ song.artist }}</small></span>
          </button>
          <small v-if="song.availability === 'preview'" class="availability">试听</small>
          <small v-if="song.availability === 'unavailable'" class="availability" title="网易云当前未提供该版本的播放，可搜索同名歌曲的其他版本">当前版本不可播</small>
        </div>
        <span class="track-album" role="cell">{{ song.album }}</span>
        <span class="track-time" role="cell">{{ time(song.duration) }}</span>
        <div class="track-actions" role="cell">
          <button class="icon-button row-play" tabindex="-1" :aria-label="'开始播放 ' + song.title" :disabled="song.availability === 'unavailable'" @click="playFrom(song)"><Play :size="16" /></button>
          <button v-if="store.authenticated" class="icon-button like-button" :aria-pressed="store.liked.has(song.id)" :aria-label="(store.liked.has(song.id) ? '取消喜欢 ' : '喜欢 ') + song.title" @click="likeFeedback($event, store.preferences); store.setLiked(song.id, !store.liked.has(song.id))"><Heart :size="16" :fill="store.liked.has(song.id) ? 'currentColor' : 'none'" /></button>
          <button class="icon-button" :aria-label="'下一首播放 ' + song.title" title="下一首播放" :disabled="song.availability === 'unavailable'" @click="store.act({ type: 'enqueue', ids: [song.id] })"><ListPlus :size="16" /></button>
        </div>
      </div>
      <div v-if="virtual" :style="{ height: (songs.length - finish) * rowHeight + 'px' }" aria-hidden="true"></div>
    </div>
  </div>
</template>
