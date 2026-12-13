<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { Bookmark, BookmarkCheck, Compass, Disc3, ListMusic, LoaderCircle, RotateCcw } from 'lucide-vue-next'
import CoverArt from './CoverArt.vue'
import { ApiError } from './api'
import { useMusic } from './store'
import type { Playlist, PlaylistRecommendations } from '../shared/music'

const store = useMusic()
const emit = defineEmits<{ requestLogin: [] }>()
const data = shallowRef<PlaylistRecommendations>()
const loading = ref(false)
const failure = ref('')
let request = 0

const sections = computed(() => {
  const value = data.value
  if (!value) return []
  return [
    { key: 'daily', title: '每日推荐歌单', items: value.daily },
    { key: 'personalized', title: '为你推荐', items: value.personalized },
    { key: 'highQuality', title: '精品歌单', items: value.highQuality },
  ].filter(section => section.items.length)
})

async function load(force = false) {
  const id = ++request
  failure.value = ''
  if (!store.authenticated) {
    data.value = undefined
    loading.value = false
    return
  }
  const cached = store.readDiscoverPlaylists()
  data.value = cached?.data
  if (cached?.fresh && !force) return
  loading.value = true
  try {
    const loaded = await store.loadDiscoverPlaylists(force)
    // Ignore a slower response after logout or a newer refresh.
    if (id === request) data.value = loaded
  } catch (error) {
    if (id !== request) return
    if (error instanceof ApiError && error.code === 'AUTH') store.expire()
    else failure.value = error instanceof Error ? error.message : '推荐歌单加载失败'
  } finally {
    if (id === request) loading.value = false
  }
}

function togglePlaylistSubscription(item: Playlist) {
  void store.setPlaylistSubscribed(item.id, !store.isPlaylistSubscribed(item.id, item.subscribed), item)
}

watch(() => store.authenticated, () => { void load() }, { immediate: true })
onMounted(() => { document.getElementById('main')?.scrollTo(0, 0) })
onBeforeUnmount(() => { request++ })
</script>

<template>
  <section class="discover-page">
    <div class="page-intro subpage-intro">
      <div class="page-symbol glass"><Compass :size="25" /></div>
      <div>
        <h1>发现歌单</h1>
        <p>根据你的口味和网易云精选发现歌单</p>
      </div>
      <div class="section-actions discover-actions">
        <small v-if="loading && data" role="status">正在刷新…</small>
        <button v-if="store.authenticated" class="icon-button refresh-button glass" aria-label="刷新推荐歌单" :disabled="loading" @click="load(true)"><RotateCcw :size="17" /></button>
      </div>
    </div>
    <div v-if="store.playlistError" class="notice" role="alert">{{ store.playlistError }}</div>

    <div v-if="store.needsAuthorization" class="empty-state glass">
      <Disc3 :size="25" /><strong>等待网易云授权</strong>
      <span>登录后获取为你推荐的歌单</span>
      <button class="secondary-button" type="button" @click="emit('requestLogin')">扫码登录</button>
    </div>
    <div v-else-if="loading && !data" class="empty-state glass" role="status">
      <span class="spinner"></span><span>正在加载推荐歌单…</span>
    </div>
    <div v-else-if="failure && !data" class="empty-state glass" role="alert">
      <strong>{{ failure }}</strong>
      <button class="secondary-button" type="button" @click="load(true)">重试</button>
    </div>
    <template v-else>
      <div v-if="failure" class="notice" role="status">刷新失败，正在显示上次加载的内容{{ failure }}</div>
      <section v-for="section in sections" :key="section.key" class="playlist-section" :aria-label="section.title">
        <div class="section-header">
          <div class="section-title">{{ section.title }} <small>{{ section.items.length }} 个</small></div>
        </div>
        <div class="playlist-grid">
          <div v-for="item in section.items" :key="item.id" class="playlist-card">
            <RouterLink :to="{ name: 'playlist', params: { id: item.id } }" class="playlist-card-link" :aria-label="item.title" :title="item.title">
              <CoverArt :artwork="item.artwork" />
              <strong>{{ item.title }}</strong>
              <small v-if="item.count !== undefined">{{ item.count }} 首</small>
            </RouterLink>
            <button
              class="icon-button playlist-card-action"
              type="button"
              :disabled="store.pendingPlaylistIds.has(item.id)"
              :aria-pressed="store.isPlaylistSubscribed(item.id, item.subscribed)"
              :aria-label="store.isPlaylistSubscribed(item.id, item.subscribed) ? '取消收藏 ' + item.title : '收藏 ' + item.title"
              :title="store.isPlaylistSubscribed(item.id, item.subscribed) ? '取消收藏' : '收藏歌单'"
              @click="togglePlaylistSubscription(item)"
            >
              <LoaderCircle v-if="store.pendingPlaylistIds.has(item.id)" :size="17" class="player-spinner" />
              <BookmarkCheck v-else-if="store.isPlaylistSubscribed(item.id, item.subscribed)" :size="17" />
              <Bookmark v-else :size="17" />
            </button>
          </div>
        </div>
      </section>
      <div v-if="!sections.length" class="empty-state glass">
        <ListMusic :size="24" /><strong>暂无推荐歌单</strong><span>稍后刷新试试</span>
      </div>
    </template>
  </section>
</template>
