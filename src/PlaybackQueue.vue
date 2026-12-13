<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import type { Song } from '../shared/music'
import CoverArt from './CoverArt.vue'
import { useScrollFollow } from './scroll-follow'

const props = defineProps<{ queue: Song[]; currentIndex: number; reducedMotion: boolean }>()
const emit = defineEmits<{ select: [index: number, track: Song] }>()
const list = ref<HTMLOListElement>()
const { following, browse, onWheel, onTouchStart, onTouchMove, onScrollKey } = useScrollFollow(list)
const rowHeight = 42
const overscan = 3
const first = ref(0)
const last = ref(13)
const visibleTracks = computed(() => props.queue.slice(first.value, last.value))
const trailingRows = computed(() => Math.max(0, props.queue.length - last.value))
let observer: ResizeObserver | undefined
let frame = 0

function updateRange() {
  const element = list.value
  if (!element) return
  const { scrollTop, clientHeight } = element
  const length = props.queue.length
  const start = Math.min(length, Math.max(0, Math.floor(scrollTop / rowHeight) - overscan))
  const end = Math.min(length, Math.ceil((scrollTop + clientHeight) / rowHeight) + overscan)
  // The native queue lives in another document with its own focus and constructors.
  const active = element.ownerDocument.activeElement as HTMLElement | null
  if (active?.matches('button[data-queue-index]') && element.contains(active)) {
    const index = Number(active.dataset.queueIndex)
    // Keep keyboard focus in the queue if scrolling unmounts the focused button.
    if (index < start || index >= end) element.focus({ preventScroll: true })
  }
  first.value = start
  last.value = end
}

function onScroll() {
  if (frame) return
  frame = requestAnimationFrame(() => { frame = 0; updateRange() })
}

function centerCurrent(animate = false) {
  const element = list.value
  if (!element) return
  if (following.value && props.currentIndex >= 0) {
    const top = (props.currentIndex + 0.5) * rowHeight - element.clientHeight / 2
    // Jump across distant ranges so a large selection change does not render each row in between.
    const smooth = animate && !props.reducedMotion && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
      && Math.abs(top - element.scrollTop) <= element.clientHeight
    element.scrollTo({ top: Math.max(0, top), behavior: smooth ? 'smooth' : 'instant' })
  }
  updateRange()
}

async function resumeFollowing() {
  following.value = true
  centerCurrent()
  await nextTick()
  // The return button disappears; keep keyboard focus on the newly rendered current row.
  list.value?.querySelector<HTMLButtonElement>('[aria-current="true"]')?.focus({ preventScroll: true })
}

async function onKey(event: KeyboardEvent) {
  onScrollKey(event)
  const element = list.value
  if (!element || event.key !== 'Tab' || event.altKey || event.ctrlKey || event.metaKey) return
  const step = event.shiftKey ? -1 : 1
  let target: number
  if (event.target === element) {
    target = event.shiftKey
      ? Math.ceil((element.scrollTop + element.clientHeight) / rowHeight) - 1
      : Math.floor(element.scrollTop / rowHeight)
  } else if ((event.target as HTMLElement)?.matches('button[data-queue-index]')) {
    target = Number((event.target as HTMLElement).dataset.queueIndex) + step
  } else return
  if (target < 0 || target >= props.queue.length) return
  const top = target * rowHeight
  // Tabbing within the visible rows keeps following until focus needs to scroll the queue.
  if (top < element.scrollTop || top + rowHeight > element.scrollTop + element.clientHeight) browse(step)
  if (event.target !== element && target >= first.value && target < last.value) return

  // Render the next row before moving focus past a virtual window boundary.
  event.preventDefault()
  element.scrollTop = step > 0 ? Math.max(element.scrollTop, top + rowHeight - element.clientHeight) : Math.min(element.scrollTop, top)
  updateRange()
  await nextTick()
  element.querySelector<HTMLButtonElement>(`[data-queue-index="${target}"]`)?.focus({ preventScroll: true })
}

watch(() => props.queue, updateRange, { flush: 'post' })
watch([() => props.currentIndex, () => props.queue[props.currentIndex]?.id], () => centerCurrent(true), { flush: 'post' })

onMounted(() => {
  centerCurrent()
  // The owner may change as the panel is attached. Recenter after its final cap is known.
  observer = new ResizeObserver(() => centerCurrent())
  if (list.value) observer.observe(list.value)
})

onBeforeUnmount(() => {
  observer?.disconnect()
  cancelAnimationFrame(frame)
})
</script>

<template>
  <button v-if="!following && currentIndex >= 0" type="button" class="return-track" @click="resumeFollowing">定位当前歌曲</button>
  <ol ref="list" tabindex="-1" :style="{ '--queue-row-height': rowHeight + 'px' }" @scroll.passive="onScroll" @keydown="onKey"
    @wheel.passive="onWheel" @touchstart.passive="onTouchStart" @touchmove.passive="onTouchMove">
    <li v-if="first" role="presentation" aria-hidden="true" :style="{ height: first * rowHeight + 'px' }"></li>
    <li v-for="(track, offset) in visibleTracks" :key="track.id + '-' + (first + offset)" :class="{ current: first + offset === currentIndex }"
      :aria-posinset="first + offset + 1" :aria-setsize="queue.length">
      <button class="queue-item" :data-queue-index="first + offset" :aria-label="'播放 ' + track.title" :aria-current="first + offset === currentIndex ? 'true' : undefined"
        @click="emit('select', first + offset, track)">
        <CoverArt :artwork="track.artwork" eager />
        <span><strong>{{ track.title }}</strong><small>{{ track.artist }}</small></span>
        <span v-if="first + offset === currentIndex" class="queue-status">当前</span>
      </button>
    </li>
    <li v-if="trailingRows" role="presentation" aria-hidden="true" :style="{ height: trailingRows * rowHeight + 'px' }"></li>
  </ol>
</template>

<style scoped>
/* Match the title line inside the queue panel's header padding without changing the list height. */
.return-track { position: absolute; inset-inline-end: 13px; top: 13px; display: inline-flex; align-items: center; height: 22px; padding: 0 8px; border: 0; border-radius: var(--radius-icon); background: var(--brand-soft); color: var(--brand-ink, var(--brand)); font-size: 13px; }
.return-track:hover { background: var(--hover); }
</style>
