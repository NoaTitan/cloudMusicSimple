<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import CoverArt from './CoverArt.vue'
import type { Playlist } from '../shared/music'

const props = defineProps<{ playlists: Playlist[] }>()
const route = useRoute()
const area = ref<HTMLElement>()
const rowHeight = 42
const overscan = 6
const first = ref(0)
const last = ref(0)
const focusedIndex = ref<number>()
let scrollParent: HTMLElement | null | undefined
let observer: ResizeObserver | undefined
let frame = 0

const activeId = computed(() => route.name === 'playlist' && typeof route.params.id === 'string' ? route.params.id : '')
const visible = computed(() => {
  const end = Math.max(first.value, last.value)
  return props.playlists.slice(first.value, end).map((playlist, offset) => ({ playlist, index: first.value + offset }))
})
const rendered = computed(() => {
  const rows = [...visible.value]
  const focused = focusedIndex.value
  // Keep the focused link mounted even when the user scrolls it out of the visible window.
  if (focused !== undefined && props.playlists[focused] && (focused < first.value || focused >= last.value)) {
    rows.push({ playlist: props.playlists[focused], index: focused })
  }
  return rows.sort((left, right) => left.index - right.index)
})

function updateRange() {
  const element = area.value
  const parent = scrollParent
  if (!element || !parent) return
  const bounds = parent.getBoundingClientRect()
  const offset = element.getBoundingClientRect().top
  first.value = Math.max(0, Math.min(props.playlists.length, Math.floor((bounds.top - offset) / rowHeight) - overscan))
  last.value = Math.max(first.value, Math.min(props.playlists.length, Math.ceil((bounds.bottom - offset) / rowHeight) + overscan))
}

function scheduleUpdate() {
  if (frame) return
  frame = requestAnimationFrame(() => { frame = 0; updateRange() })
}

function syncVisibility() {
  // Background windows pause animation frames; refresh the mounted range as soon as they return.
  if (!document.hidden) scheduleUpdate()
}

function onFocusOut(event: FocusEvent) {
  const next = event.relatedTarget
  if (!(next instanceof Node) || !area.value?.contains(next)) focusedIndex.value = undefined
}

async function onKey(event: KeyboardEvent) {
  if (event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return
  const target = event.target
  const parent = scrollParent
  if (!(target instanceof HTMLAnchorElement) || !parent) return
  const index = Number(target.dataset.playlistIndex)
  const next = index + (event.shiftKey ? -1 : 1)
  if (!Number.isInteger(index) || next < 0 || next >= props.playlists.length) return
  const top = next * rowHeight
  if (top >= parent.scrollTop && top + rowHeight <= parent.scrollTop + parent.clientHeight) return
  // Render the next virtual row before moving focus beyond the mounted window.
  event.preventDefault()
  parent.scrollTop = event.shiftKey ? Math.min(parent.scrollTop, top) : Math.max(parent.scrollTop, top + rowHeight - parent.clientHeight)
  updateRange()
  await nextTick()
  area.value?.querySelector<HTMLAnchorElement>(`[data-playlist-index="${next}"]`)?.focus({ preventScroll: true })
}

function ensureActiveVisible() {
  const index = props.playlists.findIndex(item => item.id === activeId.value)
  const parent = scrollParent
  if (index < 0 || !parent) return
  const top = index * rowHeight
  if (top >= parent.scrollTop && top + rowHeight <= parent.scrollTop + parent.clientHeight) return
  parent.scrollTop = Math.max(0, top - (parent.clientHeight - rowHeight) / 2)
  updateRange()
}

watch(() => props.playlists, () => {
  first.value = 0
  last.value = Math.min(props.playlists.length, 20)
  void nextTick(() => { updateRange(); ensureActiveVisible() })
}, { flush: 'post' })
watch(activeId, () => { void nextTick(ensureActiveVisible) })

onMounted(() => {
  scrollParent = area.value?.closest('.sidebar-playlists') ?? null
  if (!scrollParent || !area.value) return
  scrollParent.addEventListener('scroll', scheduleUpdate, { passive: true })
  document.addEventListener('visibilitychange', syncVisibility)
  observer = new ResizeObserver(scheduleUpdate)
  observer.observe(scrollParent)
  observer.observe(area.value)
  updateRange()
  ensureActiveVisible()
})

onBeforeUnmount(() => {
  scrollParent?.removeEventListener('scroll', scheduleUpdate)
  document.removeEventListener('visibilitychange', syncVisibility)
  observer?.disconnect()
  cancelAnimationFrame(frame)
})
</script>

<template>
  <div ref="area" class="sidebar-playlist-virtual" :style="{ height: playlists.length * rowHeight + 'px' }" @keydown="onKey">
    <RouterLink
      v-for="row in rendered"
      :key="row.playlist.id"
      :to="{ name: 'playlist', params: { id: row.playlist.id } }"
      class="nav-link playlist-link sidebar-playlist-row"
      :class="{ 'sidebar-playlist-focused': row.index === focusedIndex }"
      :style="{ top: row.index * rowHeight + 'px' }"
      :aria-label="row.playlist.title"
      :title="row.playlist.title"
      :data-playlist-index="row.index"
      @focusin="focusedIndex = row.index"
      @focusout="onFocusOut"
    >
      <CoverArt :artwork="row.playlist.artwork" /><span class="nav-text">{{ row.playlist.title }}</span>
    </RouterLink>
  </div>
</template>

<style scoped>
.sidebar-playlist-virtual { position: relative; width: 100%; }
.sidebar-playlist-row { position: absolute; left: 0; right: 0; box-sizing: border-box; }
</style>
