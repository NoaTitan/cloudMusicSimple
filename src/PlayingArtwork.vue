<script setup lang="ts">
import { onBeforeUnmount, ref, watch } from 'vue'
import { Music2 } from 'lucide-vue-next'

const props = defineProps<{ src: string; alt: string; large?: boolean }>()
const emit = defineEmits<{ error: [event: Event] }>()
const loaded = ref(false)
const outgoing = ref<string>()
let timer = 0

// Keep the decoded node by key. Recreating an outgoing <img> in the native
// player document would fetch even a no-store cover a second time.
watch(() => props.src, (_, previous) => {
  window.clearTimeout(timer)
  outgoing.value = loaded.value ? previous : undefined
  loaded.value = false
  if (outgoing.value) timer = window.setTimeout(() => { outgoing.value = undefined }, 160)
})
onBeforeUnmount(() => window.clearTimeout(timer))
</script>

<template>
  <!-- A slow request never leaves the artwork blank or keeps a stale cover indefinitely. -->
  <Music2 v-if="!loaded" class="pending-artwork" :size="large ? 64 : 19" aria-hidden="true" />
  <img v-for="(url, index) in outgoing ? [src, outgoing] : [src]" :key="url"
    :class="{ 'outgoing-cover': index > 0 }" :src="url" :alt="index ? '' : alt"
    fetchpriority="high" decoding="async"
    @load="url === src && (loaded = true)" @error="url === src && emit('error', $event)" />
</template>
