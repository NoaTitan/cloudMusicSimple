import { computed, ref, watch } from 'vue'

/** Hide old lines immediately, but avoid fetching lyrics for every intermediate click. */
export function useLyricSong(pending: () => string | undefined, playing: () => string | undefined) {
  const preview = ref<string>()
  watch(pending, (id, _previous, onCleanup) => {
    preview.value = undefined
    if (!id) return
    // The audio response can arrive first. In that case the committed ID wins without delay.
    const timer = setTimeout(() => { preview.value = id }, 80)
    onCleanup(() => clearTimeout(timer))
  }, { immediate: true, flush: 'sync' })
  return computed(() => pending() ? preview.value : playing())
}
