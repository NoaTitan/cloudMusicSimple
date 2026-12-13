<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { CalendarDays, ChevronDown, CircleUserRound, Compass, Heart, HeartPulse, LibraryBig, LogIn, Menu, PanelLeftClose, PanelLeftOpen, RefreshCw, Search, Settings2, X } from 'lucide-vue-next'
// The interface logo is a small copy; the full size icon stays in the installer and the tray.
import appIcon from '../assets/brand-logo.png'
import PlayerBar from './PlayerBar.vue'
import SidebarPlaylists from './SidebarPlaylists.vue'
import TitleBar from './TitleBar.vue'
import type { DesktopWindowState } from './desktop-window'
import { useOverlayGlass } from './overlay-glass'
import { useNativeGlass } from './native-glass'
import { coverBackdrop } from './artwork-url'
import { afterFirstFrame, mark, markFirstFrame } from './startup-trace'
import { useMusic } from './store'
import { accountTextSurfaces, applySurfaceTones, clearSurfaceTones, loadToneImage, mutationAffectsTones, type ToneImage } from './background-tone'

const store = useMusic()
const usesCustomTitleBar = window.desktopWindow?.usesCustomTitleBar === true
const macWindow = window.desktopWindow?.usesCustomTitleBar === false ? window.desktopWindow : undefined
const desktopState = shallowRef<DesktopWindowState>()
const macWindowState = computed(() => macWindow ? desktopState.value : undefined)
let unsubscribeWindowState: (() => void) | undefined
const route = useRoute()
const router = useRouter()
const search = ref('')
const searchInput = ref<HTMLInputElement>()
const searchComposing = ref(false)
let imeKey = false
const accountOpen = ref(false)
const navOpen = ref(false)
const accountButton = ref<HTMLButtonElement>()
const accountPanel = ref<HTMLElement>()
const backgroundInput = ref<HTMLInputElement>()
const shell = ref<HTMLElement>()
// Only Windows and the browser fade CSS blur. The Mac shell uses AppKit or
// its solid fallback from the first frame, including after a tray restore.
const booting = ref(!macWindow)
// The blur fades in right after that first paint; the class lives only as long as the fade.
const glassFade = ref(false)
let glassFadeTimer: number | undefined
// Slightly longer than the .2s fade in style.css, so the animation is never cut short.
const glassFadeMs = 250
const veil = computed(() => Math.min(80, Math.max(0, store.preferences.backgroundVeil)) / 100)
const label = computed(() => store.session.profile?.name ?? '网易云账号')
const heartLabel = computed(() => store.playback.heart ? '心动模式 on' : '心动模式')
const immersive = computed(() => route.name === 'now-playing')
const shellStyle = computed(() => {
  const cover = store.pendingSong ?? store.playback.song
  // Blur the downscaled CDN variant; the now-playing art element keeps the full-resolution URL.
  const backdrop = immersive.value && cover?.artwork?.url ? coverBackdrop(cover.artwork.url) : ''
  return {
    '--window-radius': macWindowState.value ? `${macWindowState.value.windowCornerRadius}px` : undefined,
    '--app-background': immersive.value ? 'none' : store.background ? `url("${store.background}") center / cover no-repeat` : 'none',
    '--app-veil': immersive.value ? 'none' : store.background && veil.value > 0 ? `linear-gradient(rgba(255, 255, 255, ${veil.value}), rgba(255, 255, 255, ${veil.value}))` : 'none',
    '--cover-image': backdrop ? `url("${backdrop}")` : 'none',
  }
})
const clock = ref(Date.now())
const qrSeconds = computed(() => Math.max(0, Math.ceil(((store.session.authorization?.expiresAt ?? 0) - clock.value) / 1000)))
const qrImage = computed(() => qrSeconds.value > 0 && !store.accountBusy ? store.session.authorization?.image : undefined)
const qrTime = computed(() => `${Math.floor(qrSeconds.value / 60)}:${String(qrSeconds.value % 60).padStart(2, '0')}`)
const documentVisible = ref(false)
// On macOS a hidden window can still report document.visibilityState === 'visible'.
const playbackVisible = computed(() => documentVisible.value && desktopState.value?.visible !== false)
const advanceClock = computed(() => store.playback.playing && Boolean(store.playback.song) && !store.playback.buffering && !store.pendingSong)
let qrTicker: number | undefined
let playbackTicker: number | undefined
let progressTicker: number | undefined
let sessionTicker: number | undefined

function syncVisibility() {
  documentVisible.value = !document.hidden
}

// mpv advances the queue in the background. Sample immediately when the UI can show it again.
watch([playbackVisible, () => store.authenticated], ([visible, authenticated]) => {
  window.clearInterval(playbackTicker)
  if (store.syncDesktopPlayback(visible && authenticated)) return
  if (!visible || !authenticated) return
  void store.readPlayback()
  playbackTicker = window.setInterval(() => { void store.readPlayback() }, 2200)
})

// Only send the selected ID. The desktop window receives its own authoritative audio clock.
watch(() => store.pendingSong?.id, id => window.desktopPlayback?.setPendingSong?.(id ?? null))

// Both playback surfaces interpolate from the same visible clock.
watch([playbackVisible, advanceClock], ([visible, advancing]) => {
  window.clearInterval(progressTicker)
  if (!visible || !advancing) return
  store.tickPlayback()
  progressTicker = window.setInterval(store.tickPlayback, 250)
})

// Signed-out and hidden windows do not need periodic session work.
watch([playbackVisible, () => store.session.status], ([visible, status]) => {
  window.clearInterval(sessionTicker)
  if (!visible || status === 'signed-out') return
  void store.refreshSession()
  // QR confirmation needs a tight loop; an established session only needs occasional reconciliation.
  sessionTicker = window.setInterval(() => { void store.refreshSession() }, status === 'authorizing' ? 5600 : 15000)
})

function submitSearch() {
  if (searchComposing.value || imeKey) return
  const keyword = search.value.trim()
  void router.push({ name: 'search', query: keyword ? { q: keyword } : {} })
}

function trackSearchKey(event: KeyboardEvent) {
  // macOS can end composition before the Enter key submits the form. Only suppress that keystroke.
  imeKey = searchComposing.value || event.isComposing || event.keyCode === 229
}

function clearSearch() {
  search.value = ''
  if (route.name === 'search') void router.push({ name: 'search' })
  searchInput.value?.focus()
}

function openLogin() {
  accountOpen.value = true
  void nextTick(() => accountPanel.value?.focus({ preventScroll: true }))
  // Check the actual expiry on click, even if the countdown slept while the window was hidden.
  clock.value = Date.now()
  if (!store.authenticated && !store.accountBusy && !qrImage.value) void store.connect()
}

function toggleSidebar() {
  store.setPreference('sidebarCollapsed', !store.preferences.sidebarCollapsed)
}

async function onBackgroundFile(event: Event) {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  input.value = ''
  if (file) await store.uploadBackground(file)
}

function outside(event: PointerEvent) {
  const target = event.target
  if (target instanceof Node && !accountPanel.value?.contains(target) && !accountButton.value?.contains(target)) accountOpen.value = false
}

function onKey(event: KeyboardEvent) {
  if (event.key === 'Escape' && !event.isComposing && event.keyCode !== 229) {
    if (accountOpen.value) accountButton.value?.focus()
    accountOpen.value = false
    navOpen.value = false
  }
}

watch(() => route.fullPath, () => {
  if (route.name === 'search') search.value = typeof route.query.q === 'string' ? route.query.q : ''
  navOpen.value = false
  accountOpen.value = false
}, { immediate: true })
watch([playbackVisible, accountOpen, () => store.session.authorization], ([visible, open, authorization]) => {
  window.clearInterval(qrTicker)
  if (!visible || !open || !authorization) return
  clock.value = Date.now()
  qrTicker = window.setInterval(() => { clock.value = Date.now() }, 1000)
})

const transparencyPreference = window.matchMedia('(prefers-reduced-transparency: reduce)')
const reduceTransparency = ref(transparencyPreference.matches)
const glassSupported = typeof CSS !== 'undefined' && CSS.supports('backdrop-filter', 'blur(1px)')
// The drawer samples the page independently. Opening it must not turn off the
// transport or reset the underlays that are still visible around it.
const nativePlayerEnabled = computed(() => Boolean(macWindowState.value?.glassAvailable) &&
  !store.preferences.performanceMode && !reduceTransparency.value)
// The transport overlays both routes. Only library surfaces need the wallpaper underlay.
const nativeGlassEnabled = computed(() => nativePlayerEnabled.value && !immersive.value)
const { ready: nativeGlassReady, schedule: scheduleGlass, scheduleScroll } = useNativeGlass(shell, nativeGlassEnabled, () => store.background, veil)

const accountAnchor = ref<HTMLElement>()
const accountTarget = useOverlayGlass(computed(() => accountOpen.value && nativeGlassReady.value && nativeGlassEnabled.value), accountAnchor, accountPanel, () => {
  accountOpen.value = false
  void nextTick(() => accountButton.value?.focus())
})
const drawerMode = matchMedia('(max-width: 700px)')
const drawerAnchor = ref<HTMLElement>()
const sidebar = ref<HTMLElement>()
const drawerTarget = useOverlayGlass(computed(() => navOpen.value && nativeGlassEnabled.value),
  drawerAnchor, sidebar, () => { navOpen.value = false }, 'drawer')

function closeDrawer() {
  navOpen.value = false
  scheduleGlass()
}
watch(navOpen, open => {
  if (open) accountOpen.value = false
  scheduleGlass()
}, { flush: 'post' })
watch(accountOpen, open => { if (open) navOpen.value = false })

function syncTransparencyPreference() {
  reduceTransparency.value = transparencyPreference.matches
  scheduleTone()
}
let toneImage: ToneImage | null = null
let toneUrl = ''
let toneRequest: Promise<ToneImage | null> | undefined
let toneScope: 'wallpaper' | 'account' | undefined
let toneFrame = 0
let toneResizeTimer = 0
let toneObserver: MutationObserver | undefined

function scheduleTone() {
  if (toneFrame) return
  toneFrame = requestAnimationFrame(() => { toneFrame = 0; applyTone() })
}

/** Resize storms do not need a tone pass on every frame. */
function scheduleToneResize() {
  window.clearTimeout(toneResizeTimer)
  toneResizeTimer = window.setTimeout(scheduleTone, 120)
}

function tonesNeeded() {
  return !immersive.value && !store.preferences.performanceMode && !reduceTransparency.value && glassSupported
}

function syncToneObserver() {
  if (!shell.value) return
  // Without a wallpaper the observer only tracked account-panel mounts; that path is watched directly.
  if (!tonesNeeded() || !store.background) {
    toneObserver?.disconnect()
    toneObserver = undefined
    return
  }
  if (toneObserver) return
  toneObserver = new MutationObserver(records => {
    if (mutationAffectsTones(records)) {
      scheduleTone()
      if (nativeGlassEnabled.value) scheduleGlass()
    }
  })
  toneObserver.observe(shell.value, { childList: true, subtree: true })
}

function applyTone() {
  const element = shell.value
  if (!element) return
  const enabled = tonesNeeded()
  const url = enabled ? store.background : ''
  if (!enabled && toneScope) {
    clearSurfaceTones(element)
    toneScope = undefined
  }
  if (toneUrl !== url) {
    toneUrl = url
    toneImage = null
    const request = url ? loadToneImage(url) : undefined
    toneRequest = request
    // A slow decode from a previous wallpaper must not overwrite the current sample.
    void request?.then(image => {
      if (request !== toneRequest || !image) return
      toneImage = image
      scheduleTone()
    })
  }
  // The settings labels can overlap the hero even when the default wallpaper is in use.
  const scope = enabled ? toneImage ? 'wallpaper' : accountOpen.value ? 'account' : undefined : undefined
  if (toneScope !== scope) {
    if (toneScope) clearSurfaceTones(element)
    toneScope = scope
  }
  if (scope === 'wallpaper') applySurfaceTones(element, toneImage, veil.value, undefined, accountTarget.value)
  if (scope === 'account') applySurfaceTones(element, null, 0, accountTextSurfaces, accountTarget.value)
}

function updateScrolledBackdrop() {
  if (nativeGlassEnabled.value) scheduleScroll()
  // Only an open panel above the daily hero needs to recheck tones while scrolling.
  if (accountOpen.value && route.name === 'daily') scheduleTone()
}

function updateResizedSidebar(event: TransitionEvent) {
  // Sample the settled sidebar under a wallpaper before its labels finish fading in.
  if (event.propertyName === 'width' && store.background) scheduleTone()
}

watch([() => store.background, () => store.preferences.backgroundVeil, () => store.preferences.performanceMode, () => store.preferences.sidebarCollapsed], scheduleTone)
watch([() => store.background, () => store.preferences.performanceMode, immersive], syncToneObserver)
watch([accountOpen, accountTarget, () => store.session.status, qrImage], scheduleTone)
watch(() => route.fullPath, () => { scheduleTone(); scheduleGlass() }, { flush: 'post' })
watch(macWindowState, scheduleGlass, { flush: 'post' })

onMounted(() => {
  if (macWindow) drawerMode.addEventListener('change', closeDrawer)
  if (window.desktopWindow) {
    // A show event can arrive before the initial state request completes.
    unsubscribeWindowState = window.desktopWindow.onStateChanged(state => { desktopState.value = state })
    void window.desktopWindow.getState().then(state => { desktopState.value ??= state })
  }
  void store.loadPreferences()
  void store.loadBackground()
  syncToneObserver()
  window.addEventListener('resize', scheduleToneResize)
  transparencyPreference.addEventListener('change', syncTransparencyPreference)
  scheduleTone()
  void store.refreshSession()
  document.addEventListener('visibilitychange', syncVisibility)
  syncVisibility()
  document.addEventListener('pointerdown', outside)
  document.addEventListener('keydown', onKey)
  // Two frames put the boot class removal after the frame the window actually shows.
  afterFirstFrame(() => {
    if (booting.value) {
      booting.value = false
      glassFade.value = true
      glassFadeTimer = window.setTimeout(() => { glassFade.value = false }, glassFadeMs)
    }
    mark('first-frame')
    // The shell has painted; only the opening content still has to settle for the idle signal.
    markFirstFrame()
  })
})
onBeforeUnmount(() => {
  store.disconnectDesktopPlayback()
  window.clearTimeout(glassFadeTimer)
  unsubscribeWindowState?.()
  drawerMode.removeEventListener('change', closeDrawer)
  toneObserver?.disconnect()
  toneRequest = undefined
  window.removeEventListener('resize', scheduleToneResize)
  window.clearTimeout(toneResizeTimer)
  transparencyPreference.removeEventListener('change', syncTransparencyPreference)
  cancelAnimationFrame(toneFrame)
  window.clearInterval(playbackTicker)
  window.clearInterval(progressTicker)
  window.clearInterval(sessionTicker)
  window.clearInterval(qrTicker)
  document.removeEventListener('visibilitychange', syncVisibility)
  document.removeEventListener('pointerdown', outside)
  document.removeEventListener('keydown', onKey)
})
</script>

<template>
  <div ref="shell" class="app-shell" :class="{ booting, 'glass-fade': glassFade, 'native-glass': nativeGlassReady && nativeGlassEnabled, 'performance-mode': store.preferences.performanceMode, 'desktop-shell': usesCustomTitleBar, 'mac-shell': macWindow, 'native-full-screen': macWindowState?.fullScreen, 'now-playing-route': immersive, 'sidebar-collapsed': store.preferences.sidebarCollapsed }" :data-ink="immersive ? (store.preferences.performanceMode ? 'dark' : 'light') : undefined" :style="shellStyle">
    <div v-if="nativeGlassReady && nativeGlassEnabled" class="glass-wallpaper" aria-hidden="true"></div>
    <TitleBar v-if="usesCustomTitleBar" />
    <div v-if="navOpen && !immersive" class="nav-scrim" @click="navOpen = false"></div>
    <div v-if="navOpen && nativeGlassEnabled" ref="drawerAnchor" class="sidebar nav-open drawer-anchor" aria-hidden="true"></div>
    <Teleport :to="drawerTarget || 'body'" :disabled="!drawerTarget">
    <aside v-if="!immersive" id="app-sidebar" ref="sidebar" class="sidebar glass" :class="{ 'nav-open': navOpen }" @transitionend.self="updateResizedSidebar">
      <div class="brand">
        <button class="brand-toggle" type="button" :aria-label="store.preferences.sidebarCollapsed ? '展开侧边栏' : '收起侧边栏'" :aria-expanded="!store.preferences.sidebarCollapsed" aria-controls="app-sidebar" @click="toggleSidebar">
          <span class="brand-mark">
            <img class="brand-logo" :src="appIcon" alt="" />
            <PanelLeftClose class="brand-action brand-action-collapse" :size="22" />
            <PanelLeftOpen class="brand-action brand-action-expand" :size="22" />
          </span>
        </button>
        <span class="brand-text">CloudMusic</span>
      </div>
      <nav aria-label="音乐导航">
        <span class="nav-label">音乐</span>
        <RouterLink class="nav-link" to="/daily" aria-label="每日推荐" title="每日推荐"><CalendarDays :size="19" /><span class="nav-text">每日推荐</span></RouterLink>
        <button class="nav-link" :class="{ 'heart-active': store.playback.heart }" type="button" :aria-label="heartLabel" :title="heartLabel" :aria-pressed="store.playback.heart" @click="store.startHeart()"><HeartPulse :size="19" /><span class="nav-text">{{ heartLabel }}</span></button>
        <RouterLink class="nav-link" to="/discover" aria-label="发现歌单" title="发现歌单"><Compass :size="19" /><span class="nav-text">发现歌单</span></RouterLink>
        <RouterLink class="nav-link" to="/favorites" aria-label="我喜欢的音乐" title="我喜欢的音乐"><Heart :size="19" /><span class="nav-text">我喜欢的音乐</span></RouterLink>

        <span class="nav-label playlist-label">歌单</span>
        <div class="sidebar-playlists">
          <SidebarPlaylists :playlists="store.playlists" />
          <template v-if="store.libraryError">
            <span class="nav-empty" role="status">{{ store.libraryError }}</span>
            <button class="nav-link" aria-label="重试加载收藏歌单" title="重试加载" @click="store.loadPlaylists"><RefreshCw :size="19" /><span class="nav-text">重试加载</span></button>
          </template>
          <span v-else-if="!store.playlists.length" class="nav-empty">{{ store.needsAuthorization ? '登录后同步' : '暂无收藏' }}</span>
        </div>
      </nav>
    </aside>
    </Teleport>

    <!-- Separate layout instances so route changes do not inherit the sidebar's left transition. -->
    <div :key="immersive ? 'now-playing' : 'library'" class="main-shell">
      <header v-if="!immersive" class="topbar">
        <button class="icon-button mobile-menu" :aria-expanded="navOpen" aria-label="打开音乐导航" @click="navOpen = !navOpen"><Menu :size="22" /></button>
        <form class="search-form glass" role="search" @submit.prevent="submitSearch" @keydown="trackSearchKey" @pointerdown="imeKey = false">
          <input ref="searchInput" v-model="search" aria-label="搜索歌曲" placeholder="搜索歌曲、歌手或专辑" maxlength="100"
            @compositionstart="searchComposing = true" @compositionend="searchComposing = false" />
          <button v-if="search" class="icon-button search-clear" type="button" aria-label="清空搜索" @click="clearSearch"><X :size="14" /></button>
          <button class="search-submit" type="submit" aria-label="提交搜索" title="搜索"><Search :size="18" /></button>
        </form>
        <button ref="accountButton" class="account-button glass" :aria-expanded="accountOpen" aria-label="账号与设置" @click="accountOpen = !accountOpen">
          <span class="avatar"><img v-if="store.session.profile?.avatar" :src="store.session.profile.avatar" alt="" /><CircleUserRound v-else :size="18" /></span>
          <span>{{ label }}</span><ChevronDown :size="14" />
        </button>
        <div v-if="accountOpen" ref="accountAnchor" class="account-panel account-anchor" aria-hidden="true"></div>
        <Teleport :to="accountTarget || 'body'" :disabled="!accountTarget">
        <Transition name="panel-down">
        <div v-if="accountOpen" ref="accountPanel" class="account-panel glass" role="region" aria-label="账号与设置" tabindex="-1">
          <div class="account-title"><Settings2 :size="18" /><strong>账号与设置</strong></div>
          <p class="account-status" role="status">{{ store.session.status === 'ready' ? '已连接网易云音乐' : store.accountBusy ? '正在生成二维码…' : qrImage ? '请用手机网易云音乐 App 扫描下方二维码' : store.session.status === 'authorizing' || store.session.status === 'expired' ? '授权已过期，请重新生成二维码' : '扫码连接你的网易云账号' }}</p>
          <div v-if="qrImage" class="account-qr">
            <img :src="qrImage" alt="网易云音乐登录二维码" width="184" height="184" />
            <small>请在 {{ qrTime }} 内扫码</small>
          </div>
          <button v-if="store.session.status !== 'ready'" class="secondary-button qr-action" :disabled="store.accountBusy" @click="store.connect">
            <RefreshCw v-if="store.session.authorization || store.session.status === 'expired'" :size="16" /><LogIn v-else :size="16" />
            {{ store.accountBusy ? '正在生成…' : store.session.authorization || store.session.status === 'expired' ? '换一张二维码' : '网易云扫码授权' }}
          </button>
          <button v-else class="secondary-button" :disabled="store.accountBusy" @click="store.disconnect">退出登录</button>
          <p v-if="store.accountError" class="account-error" role="alert">{{ store.accountError }}</p>
          <label class="setting performance-setting">
            <span><span id="performance-label">性能模式</span><small id="performance-description">关闭毛玻璃、背景模糊与动态效果</small></span>
            <input type="checkbox" role="switch" aria-labelledby="performance-label" aria-describedby="performance-description"
              :checked="store.preferences.performanceMode" @change="store.setPreference('performanceMode', ($event.target as HTMLInputElement).checked)" />
          </label>
          <div class="setting background-setting">
            <span>自定义背景</span>
            <span class="background-actions">
              <button class="secondary-button" type="button" :disabled="store.backgroundBusy" @click="backgroundInput?.click()">{{ store.backgroundBusy ? '处理中…' : '选择图片' }}</button>
              <button v-if="store.background" class="secondary-button" type="button" :disabled="store.backgroundBusy" @click="store.clearBackground">恢复默认</button>
            </span>
            <input ref="backgroundInput" class="visually-hidden" type="file" aria-label="选择背景图片" accept="image/png,image/jpeg,image/webp,image/gif" @change="onBackgroundFile" />
          </div>
          <label v-if="store.background" class="setting"><span>背景遮罩</span><input type="range" min="0" max="80" step="5" :value="store.preferences.backgroundVeil" :style="{ '--range-ratio': String(store.preferences.backgroundVeil / 80) }" @input="store.setPreference('backgroundVeil', Number(($event.target as HTMLInputElement).value))" /></label>
          <p v-if="store.backgroundError" class="account-error" role="alert">{{ store.backgroundError }}</p>
        </div>
        </Transition>
        </Teleport>
      </header>
      <main id="main" tabindex="0" @scroll.passive="updateScrolledBackdrop"><RouterView @request-login="openLogin" /></main>
    </div>
    <PlayerBar :native-player="nativePlayerEnabled" :detail="Boolean(macWindow) && immersive" @player-interaction="accountOpen = false; navOpen = false" />
  </div>
</template>
