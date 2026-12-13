<script setup lang="ts">
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useRoute } from 'vue-router'
import { Bookmark, BookmarkCheck, Disc3, Heart, ListMusic, LoaderCircle, Play, RotateCcw, Search } from 'lucide-vue-next'
import CoverArt from './CoverArt.vue'
import TrackList from './TrackList.vue'
import { ApiError } from './api'
import { mark, markPageSettled } from './startup-trace'
import { useMusic } from './store'
import type { PlaylistDetail, TrackList as Tracks } from '../shared/music'

const route = useRoute()
const store = useMusic()
// The shell owns the account panel and can reuse a QR code from any music page.
const emit = defineEmits<{ requestLogin: [] }>()
const page = computed(() => String(route.name))
const query = computed(() => typeof route.query.q === 'string' ? route.query.q.trim().slice(0, 100) : '')
const target = computed(() => {
  if (page.value === 'search') return query.value ? `search?q=${encodeURIComponent(query.value)}` : ''
  if (page.value === 'playlist') return `playlists/${encodeURIComponent(String(route.params.id))}`
  return page.value === 'daily' || page.value === 'favorites' ? page.value : ''
})
const empty: Tracks = { songs: [], incomplete: false }
const data = shallowRef<Tracks | PlaylistDetail>()
const result = computed(() => data.value ?? empty)
const playlist = computed(() => data.value && 'playlist' in data.value ? data.value.playlist : undefined)
const loading = ref(false)
const failure = ref('')
const heading = computed(() => ({ daily: '今日推荐', favorites: '我喜欢的音乐', playlist: playlist.value?.title ?? '收藏歌单', search: '歌曲搜索' })[page.value] ?? '')
const canPlay = computed(() => result.value.songs.some(song => song.availability !== 'unavailable'))
const count = computed(() => result.value.total ?? result.value.songs.length)
const playlistSubscribed = computed(() => playlist.value ? store.isPlaylistSubscribed(playlist.value.id, playlist.value.subscribed) : false)
const playlistPending = computed(() => playlist.value ? store.pendingPlaylistIds.has(playlist.value.id) : false)
let request = 0

async function load(force = false) {
  const id = ++request
  const endpoint = target.value
  failure.value = ''
  loading.value = false
  if (!store.authenticated || !endpoint) {
    data.value = undefined
    // Deliberately no settle here: on a cold start this runs before the session check returns,
    // and the placeholder only becomes final once that check reports a non-ready status.
    return
  }
  const cached = store.readPage(endpoint)
  data.value = cached?.data
  if (cached?.fresh && !force) return
  loading.value = true
  try {
    const loaded = await store.loadPage(endpoint, force)
    if (id !== request) return
    data.value = loaded
    mark('page-loaded')
    // The opening page is on screen, so it no longer competes with the player preload.
    markPageSettled()
  } catch (error) {
    if (id !== request) return
    if (error instanceof ApiError && error.code === 'AUTH') store.expire()
    else failure.value = error instanceof Error ? error.message : '曲目加载失败'
    // A failed page still counts as settled: the retry notice is what the user sees.
    markPageSettled()
  } finally {
    if (id === request) loading.value = false
  }
}

watch(() => route.fullPath, () => { document.getElementById('main')?.scrollTo(0, 0) })
watch([target, () => store.authenticated, () => store.likesRevision], () => void load(), { immediate: true })
onBeforeUnmount(() => { request++ })

function playAll() {
  const songs = result.value.songs.filter(song => song.availability !== 'unavailable')
  if (songs.length) void store.act({ type: 'play-all', ids: songs.map(song => song.id) }, songs[0])
}

function togglePlaylistSubscription() {
  const item = playlist.value
  if (item) void store.setPlaylistSubscribed(item.id, !playlistSubscribed.value, item)
}
</script>

<template>
  <section class="music-page">
    <template v-if="page === 'daily'">
      <div class="hero">
        <div class="hero-art"></div>
        <div class="hero-content">
          <h1>每日推荐</h1>
          <button class="primary-button" :disabled="!canPlay || store.playerBusy" @click="playAll"><Play :size="16" fill="currentColor" />播放全部</button>
        </div>
      </div>
    </template>
    <div v-else class="page-intro subpage-intro" :class="{ 'playlist-intro': page === 'playlist' }">
      <div v-if="page === 'favorites'" class="page-symbol glass"><Heart :size="25" /></div>
      <CoverArt v-if="page === 'playlist'" :artwork="playlist?.artwork" priority />
      <div v-if="page === 'search'" class="page-symbol glass"><Search :size="25" /></div>
      <div class="playlist-intro-copy">
        <h1>{{ heading }}</h1>
        <p v-if="page === 'search' && query">“{{ query }}” 的搜索结果</p>
        <p v-else-if="page === 'playlist' && playlist?.description">{{ playlist.description }}</p>
        <p v-else-if="page === 'favorites'">你的红心收藏</p>
      </div>
      <div v-if="page === 'playlist' && playlist" class="playlist-intro-actions">
        <button class="secondary-button glass" type="button" :disabled="playlistPending" :aria-pressed="playlistSubscribed" @click="togglePlaylistSubscription">
          <LoaderCircle v-if="playlistPending" :size="16" class="player-spinner" />
          <BookmarkCheck v-else-if="playlistSubscribed" :size="16" />
          <Bookmark v-else :size="16" />
          {{ playlistPending ? '处理中…' : playlistSubscribed ? '取消收藏' : '收藏歌单' }}
        </button>
      </div>
    </div>
    <div v-if="page === 'playlist' && store.playlistError" class="notice" role="alert">{{ store.playlistError }}</div>

    <section class="song-section" :class="{ 'daily-tracks': page === 'daily' }" aria-label="曲目列表">
      <div class="section-header">
        <div class="section-title">{{ page === 'daily' ? '今日曲目' : page === 'search' ? '搜索结果' : '歌曲' }} <small v-if="data && store.authenticated">{{ count }} 首</small></div>
        <div class="section-actions">
          <small v-if="loading && data" role="status">正在刷新…</small>
          <button v-if="page !== 'daily' && canPlay" class="secondary-button glass" :disabled="store.playerBusy" @click="playAll"><Play :size="15" />播放全部</button>
          <button v-if="target && store.authenticated" class="icon-button refresh-button glass" :aria-label="page === 'daily' ? '刷新今日曲目' : '刷新曲目'" :disabled="loading" @click="load(true)"><RotateCcw :size="17" /></button>
        </div>
      </div>
      <div v-if="store.needsAuthorization" class="empty-state glass">
        <Disc3 :size="25" /><strong>等待网易云授权</strong>
        <button class="secondary-button" type="button" @click="emit('requestLogin')">扫码登录</button>
      </div>
      <div v-else-if="loading && !data" class="empty-state glass" role="status"><span class="spinner"></span><span>正在加载曲目…</span></div>
      <div v-else-if="failure && !data" class="empty-state glass" role="alert"><strong>{{ failure }}</strong><button class="secondary-button" @click="load(true)">重试</button></div>
      <template v-else>
        <div v-if="failure" class="notice" role="status">刷新失败，正在显示上次加载的内容{{ failure }}</div>
        <div v-if="result.incomplete" class="notice" role="status">当前已加载 {{ result.songs.length }} 首{{ result.total !== undefined ? '，共 ' + result.total + ' 首' : '' }}，网易云返回的列表可能不完整</div>
        <TrackList v-if="result.songs.length" :songs="result.songs" />
        <div v-else class="empty-state glass">
          <Search v-if="page === 'search'" :size="24" /><ListMusic v-else :size="24" />
          <strong>{{ page === 'search' ? (query ? '没有找到匹配的歌曲' : '搜索你想听的歌') : '列表暂时没有曲目' }}</strong>
          <span v-if="page === 'search'">{{ query ? '试试其他歌名或歌手' : '在顶部输入歌名或歌手' }}</span>
        </div>
      </template>
    </section>
  </section>
</template>
