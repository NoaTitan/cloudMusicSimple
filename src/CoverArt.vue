<script setup lang="ts">
import { computed, shallowRef, watch } from 'vue'
import { Music2 } from 'lucide-vue-next'
import type { Artwork } from '../shared/music'
import { coverThumbnail } from './artwork-url'
import PlayingArtwork from './PlayingArtwork.vue'

const props = defineProps<{ artwork?: Artwork; priority?: boolean; eager?: boolean; animate?: boolean }>()
const original = computed(() => props.artwork?.url)
const thumbnail = computed(() => original.value ? coverThumbnail(original.value) : undefined)
const failed = shallowRef<string[]>([])
const source = computed(() => [thumbnail.value, original.value].find(url => url && !failed.value.includes(url)))

// A list row can be reused for a new cover, which gets its own fallback attempts.
watch(original, () => { failed.value = [] }, { flush: 'sync' })

function onError(event: Event) {
  const image = event.currentTarget as HTMLImageElement
  const url = source.value
  if (url && image.getAttribute('src') === url) failed.value = [...failed.value, url]
}
</script>

<template>
  <span class="cover-art" aria-hidden="true">
    <!-- Only the playing cover needs a transition. Decode virtual overscan immediately. -->
    <PlayingArtwork v-if="source && animate" :src="source" alt="" @error="onError" />
    <img v-else-if="source" :key="source" :src="source" alt="" :loading="priority || eager ? 'eager' : 'lazy'"
      :fetchpriority="priority ? 'high' : 'auto'" decoding="async" @error="onError" />
    <Music2 v-else :size="19" :stroke-width="1.6" />
  </span>
</template>
