import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { createRouter, createWebHashHistory } from 'vue-router'
import App from './App.vue'
import { prefersReducedMotion } from '../shared/music'
import { observePerformance, mark } from './startup-trace'
import { useMusic } from './store'
import './style.css'

mark('app-created')
// Observers are installed before mounting so the first paint and any startup long task are recorded.
observePerformance()

const pinia = createPinia()
const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: '/daily' },
    // Route pages load on demand, so the first frame only parses what it shows.
    { path: '/daily', name: 'daily', component: () => import('./MusicPage.vue') },
    { path: '/discover', name: 'discover', component: () => import('./DiscoverPlaylistsPage.vue') },
    { path: '/favorites', name: 'favorites', component: () => import('./MusicPage.vue') },
    { path: '/search', name: 'search', component: () => import('./MusicPage.vue') },
    { path: '/playlist/:id', name: 'playlist', component: () => import('./MusicPage.vue') },
    { path: '/now-playing', name: 'now-playing', component: () => import('./NowPlayingPage.vue') },
    { path: '/:pathMatch(.*)*', redirect: '/daily' },
  ],
})

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
router.beforeResolve((to, from) => {
  const switchesPlaybackPage = (to.name === 'now-playing') !== (from.name === 'now-playing')
  // A root snapshot misses the album thumbnail in the Mac player's separate NSPanel.
  if (switchesPlaybackPage && window.desktopWindow?.usesCustomTitleBar === false) return
  if (!from.name || !switchesPlaybackPage || document.hidden || typeof document.startViewTransition !== 'function') return
  if (prefersReducedMotion(useMusic(pinia).preferences, reducedMotion.matches)) return

  // Let Vue Router commit the new layout after the browser captures the old one.
  return new Promise<void>(resolve => {
    try {
      const transition = document.startViewTransition(resolve)
      // A racing navigation can skip the animation and still run its update callback.
      void transition.ready.catch(() => undefined)
    } catch {
      resolve()
    }
  })
})

createApp(App).use(pinia).use(router).mount('#app')
mark('app-mounted')
