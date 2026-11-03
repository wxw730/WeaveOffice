import { createRouter, createWebHistory } from 'vue-router'

import { ensureCurrentUser } from '../features/auth'

const router = createRouter({
  history: createWebHistory(import.meta.env.BASE_URL),
  routes: [
    {
      path: '/',
      name: 'home',
      component: () => import('../views/HomeView.vue'),
    },
    {
      path: '/login',
      name: 'login',
      component: () => import('../views/LoginView.vue'),
    },
    {
      path: '/collaborative-sheet/:documentId',
      name: 'collaborative-sheet',
      component: () => import('../views/CollaborativeSheetDemoView.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/collaborative-document/:documentId',
      name: 'collaborative-document',
      component: () => import('../views/CollaborativeDocumentView.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/document-preview/:collaborationKey/versions/:versionId',
      name: 'document-version-preview',
      component: () => import('../views/DocumentVersionPreviewView.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/share/:shareToken',
      name: 'shared-document',
      component: () => import('../views/SharedDocumentView.vue'),
      meta: { requiresAuth: true },
    },
    {
      path: '/:pathMatch(.*)*',
      redirect: '/',
    },
  ],
})

router.beforeEach(async (to) => {
  if (
    import.meta.env.VITE_DISABLE_AUTH === 'true' ||
    !to.meta.requiresAuth
  ) {
    return true
  }

  try {
    const user = await ensureCurrentUser()

    return user
      ? true
      : { name: 'login', query: { redirect: to.fullPath } }
  } catch {
    return { name: 'login', query: { redirect: to.fullPath } }
  }
})

export default router
