import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { createRouter, createWebHashHistory } from 'vue-router'
import App from './App.vue'
import DiscoverPlaylistsPage from './DiscoverPlaylistsPage.vue'
import MusicPage from './MusicPage.vue'
import NowPlayingPage from './NowPlayingPage.vue'
import { prefersReducedMotion } from '../shared/music'
import { useMusic } from './store'
import './style.css'

const pinia = createPinia()
const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { path: '/', redirect: '/daily' },
    { path: '/daily', name: 'daily', component: MusicPage },
    { path: '/discover', name: 'discover', component: DiscoverPlaylistsPage },
    { path: '/favorites', name: 'favorites', component: MusicPage },
    { path: '/search', name: 'search', component: MusicPage },
    { path: '/playlist/:id', name: 'playlist', component: MusicPage },
    { path: '/now-playing', name: 'now-playing', component: NowPlayingPage },
    { path: '/:pathMatch(.*)*', redirect: '/daily' },
  ],
})

const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
router.beforeResolve((to, from) => {
  const switchesPlaybackPage = (to.name === 'now-playing') !== (from.name === 'now-playing')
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
