import { createRouter, createWebHashHistory } from 'vue-router';
import type { RouteRecordRaw } from 'vue-router';
import { ApiError, api } from '@/src/api/client';
import { store } from '@/src/composables/useStore';
import { authenticateTelegramWebApp } from '@/src/composables/useTelegramWebApp';
import { registerPrefetchRoutes } from '@/src/router/prefetch';
import type { SectionId } from '@/src/navigation';

declare module 'vue-router' {
  interface RouteMeta {
    title?: string;
    layout?: 'deck' | 'auth';
    section?: SectionId;
    public?: boolean;
  }
}

const routes: RouteRecordRaw[] = [
  {
    path: '/',
    name: 'dashboard',
    component: () => import('@/src/views/DashboardView.vue'),
    meta: { title: 'Cockpit', section: 'regie' },
  },
  {
    path: '/deck',
    name: 'deck',
    component: () => import('@/src/views/StreamDeckView.vue'),
    meta: { title: 'Stream-Deck', layout: 'deck', section: 'regie' },
  },
  {
    path: '/discovery',
    name: 'discovery',
    component: () => import('@/src/views/DiscoveryView.vue'),
    meta: { title: 'Discovery', section: 'regie' },
  },
  {
    path: '/streamers',
    name: 'streamers',
    component: () => import('@/src/views/StreamersView.vue'),
    meta: { title: 'Quellen', section: 'programm' },
  },
  {
    path: '/media',
    name: 'media',
    component: () => import('@/src/views/MediaLibraryView.vue'),
    meta: { title: 'Mediathek', section: 'programm' },
  },
  {
    path: '/playlists',
    redirect: { path: '/media', query: { view: 'playlists' } },
  },
  {
    path: '/soundboard',
    redirect: { path: '/media', query: { view: 'soundboard' } },
  },
  {
    path: '/media-alerts',
    redirect: { path: '/media', query: { view: 'alerts' } },
  },
  {
    path: '/schedules',
    name: 'schedules',
    component: () => import('@/src/views/ProgramView.vue'),
    meta: { title: 'Programm & Automation', section: 'programm' },
  },
  {
    path: '/automations',
    redirect: { path: '/schedules', query: { view: 'automations' } },
  },
  {
    path: '/youtube',
    name: 'youtube',
    component: () => import('@/src/views/YouTubeView.vue'),
    meta: { title: 'YouTube & Auto-Live', section: 'studio' },
  },
  {
    path: '/chatbot',
    name: 'chatbot',
    component: () => import('@/src/views/ChatbotView.vue'),
    meta: { title: 'Chatbot', section: 'studio' },
  },
  {
    path: '/overlays',
    name: 'overlays',
    component: () => import('@/src/views/OverlaysView.vue'),
    meta: { title: 'Overlays & Szenen', section: 'studio' },
  },
  {
    path: '/studio/overlays',
    redirect: '/overlays',
  },
  {
    path: '/screens',
    name: 'screens',
    component: () => import('@/src/views/ScreensAudioView.vue'),
    meta: { title: 'Screens & Audio', section: 'studio' },
  },
  {
    path: '/settings',
    name: 'settings',
    component: () => import('@/src/views/SettingsView.vue'),
    meta: { title: 'Einstellungen', section: 'system' },
  },
  {
    path: '/output',
    name: 'output',
    component: () => import('@/src/views/OutputView.vue'),
    meta: { title: 'Ausgabe & Recording', section: 'system' },
  },
  {
    path: '/logs',
    name: 'logs',
    component: () => import('@/src/views/SystemHealthView.vue'),
    meta: { title: 'Logs & Diagnose', section: 'system' },
  },
  {
    path: '/diagnostics',
    redirect: { path: '/logs', query: { view: 'diagnostics' } },
  },
  {
    path: '/login',
    name: 'login',
    component: () => import('@/src/views/LoginView.vue'),
    meta: { title: 'Anmelden', layout: 'auth', public: true },
  },
  {
    path: '/:pathMatch(.*)*',
    redirect: '/',
  },
];

const router = createRouter({
  history: createWebHashHistory(),
  routes,
  scrollBehavior: () => ({ top: 0 }),
});

// Warm-up imports for the primary destinations (#88).
registerPrefetchRoutes(routes);

router.beforeEach(async (to) => {
  if (to.name === 'login') {
    if (store.authenticated) return { path: '/' };
    if (store.authChecked) return true;
    try {
      const me = await api.auth.me();
      store.authenticated = me.authenticated;
      store.authRequired = me.auth_required;
      store.authChecked = true;
      if (me.authenticated) return { path: '/' };
    } catch {
      store.authChecked = true;
    }
    return true;
  }

  if (store.authenticated) return true;

  try {
    const me = await api.auth.me();
    store.authenticated = me.authenticated;
    store.authRequired = me.auth_required;
    store.authChecked = true;
    return true;
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      const authed = await authenticateTelegramWebApp();
      if (authed) {
        try {
          const me = await api.auth.me();
          store.authenticated = me.authenticated;
          store.authRequired = me.auth_required;
          store.authChecked = true;
          return true;
        } catch {
          /* fall through to login */
        }
      }
      store.authChecked = true;
      store.authenticated = false;
      return { name: 'login', query: { redirect: to.fullPath } };
    }
    store.authChecked = true;
    store.authenticated = false;
    // Backend unreachable: render the shell with an offline state instead of a hard redirect.
    return true;
  }
});

router.afterEach((to) => {
  const title = typeof to.meta.title === 'string' ? to.meta.title : '';
  document.title = title ? `${title} · RELAY` : 'RELAY · Restreamer Dashboard';
});

export default router;
