<script setup lang="ts">
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

const props = defineProps<{ text: string; translation?: boolean }>()
const viewport = ref<HTMLElement>()
const primary = ref<HTMLElement>()
const overflowing = ref(false)
const duration = ref(12)
let observer: ResizeObserver | undefined

function measure() {
  const container = viewport.value
  const text = primary.value
  if (!container || !text) return
  const width = text.scrollWidth
  overflowing.value = width > container.clientWidth + 1
  // Keep a steady reading speed while allowing longer lines more time to cross the window.
  duration.value = Math.max(8, Math.min(28, width / 45))
}

function scheduleMeasure() {
  void nextTick(measure)
}

onMounted(() => {
  observer = new ResizeObserver(measure)
  if (viewport.value) observer.observe(viewport.value)
  if (primary.value) observer.observe(primary.value)
  scheduleMeasure()
})

watch(() => props.text, scheduleMeasure)
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <p
    ref="viewport"
    class="desktop-lyric-line"
    :class="[{ translation, overflowing }]"
    :style="{ '--marquee-duration': `${duration}s` }"
  >
    <span class="desktop-lyric-line-track">
      <span ref="primary" class="desktop-lyric-line-text">{{ text }}</span>
      <span v-if="overflowing" class="desktop-lyric-line-text" aria-hidden="true">{{ text }}</span>
    </span>
  </p>
</template>

<style scoped>
.desktop-lyric-line {
  width: 100%;
  margin: 0;
  overflow: hidden;
  color: #fff;
  font-weight: 650;
  line-height: 1.25;
  white-space: nowrap;
  -webkit-text-stroke: 1px #000;
  paint-order: stroke fill;
  text-shadow: 0 2px 4px rgba(0, 0, 0, .9);
}

.desktop-lyric-line.translation {
  margin-top: 2px;
  font-size: .72em;
  font-weight: 500;
  -webkit-text-stroke: .8px #000;
}

.desktop-lyric-line-track {
  display: inline-flex;
  min-width: 100%;
  align-items: center;
  justify-content: center;
}

.desktop-lyric-line-text {
  flex: none;
  padding-inline: .75rem;
}

.desktop-lyric-line.overflowing .desktop-lyric-line-track {
  justify-content: flex-start;
  animation: desktop-lyric-marquee var(--marquee-duration) linear infinite;
  will-change: transform;
}

@keyframes desktop-lyric-marquee {
  from { transform: translateX(0); }
  to { transform: translateX(-50%); }
}
</style>
