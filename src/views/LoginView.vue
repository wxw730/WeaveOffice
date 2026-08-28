<script setup lang="ts">
import { computed, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import AppErrorAlert from '../components/AppErrorAlert.vue'
import { login, register } from '../features/auth'
import {
  toErrorPresentation,
  type ErrorPresentation,
} from '../lib/api-client'

const route = useRoute()
const router = useRouter()
const mode = ref<'login' | 'register'>('login')
const displayName = ref('')
const email = ref('local@weaveoffice.dev')
const password = ref('')
const submitting = ref(false)
const errorPresentation = ref<ErrorPresentation | null>(null)
const title = computed(() => (mode.value === 'login' ? '登录' : '创建账号'))

const switchMode = (): void => {
  mode.value = mode.value === 'login' ? 'register' : 'login'
  errorPresentation.value = null
}

const submit = async (): Promise<void> => {
  if (submitting.value) {
    return
  }

  submitting.value = true
  errorPresentation.value = null

  try {
    if (mode.value === 'login') {
      await login(email.value, password.value)
    } else {
      await register(displayName.value, email.value, password.value)
    }

    const redirect = route.query.redirect
    await router.replace(typeof redirect === 'string' ? redirect : '/')
  } catch (error) {
    errorPresentation.value = toErrorPresentation(error, {
      title: mode.value === 'login' ? '登录失败' : '注册失败',
      message: '暂时无法完成请求，请稍后重试。',
    })
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <main class="login-page">
    <form class="login-card" @submit.prevent="submit">
      <p class="login-card__eyebrow">WeaveOffice</p>
      <h1>{{ title }}</h1>
      <p class="login-card__summary">
        登录后才能进入受保护的实时协作文档。
      </p>

      <label v-if="mode === 'register'">
        显示名称
        <input v-model.trim="displayName" required maxlength="120" autocomplete="name" />
      </label>
      <label>
        邮箱
        <input v-model.trim="email" required maxlength="320" type="email" autocomplete="email" />
      </label>
      <label>
        密码
        <input
          v-model="password"
          required
          minlength="8"
          maxlength="128"
          type="password"
          :autocomplete="mode === 'login' ? 'current-password' : 'new-password'"
        />
      </label>

      <AppErrorAlert
        v-if="errorPresentation"
        :presentation="errorPresentation"
      />
      <button class="login-card__submit" type="submit" :disabled="submitting">
        {{ submitting ? '处理中…' : title }}
      </button>
      <button class="login-card__switch" type="button" @click="switchMode">
        {{ mode === 'login' ? '没有账号？创建一个' : '已有账号？返回登录' }}
      </button>

      <p class="login-card__hint">
        本地开发账号：local@weaveoffice.dev
      </p>
    </form>
  </main>
</template>

<style scoped>
.login-page {
  display: grid;
  min-height: 100vh;
  place-items: center;
  padding: 1.5rem;
  background:
    radial-gradient(circle at top left, rgb(34 197 94 / 12%), transparent 32rem),
    #f4f7fb;
}

.login-card {
  display: grid;
  width: min(100%, 26rem);
  gap: 1rem;
  padding: 2rem;
  border: 1px solid #dbe5ef;
  border-radius: 1.25rem;
  background: #fff;
  box-shadow: 0 1.5rem 4rem rgb(34 66 99 / 12%);
}

.login-card__eyebrow,
.login-card__summary,
.login-card__hint,
.login-card h1 {
  margin: 0;
}

.login-card__eyebrow {
  color: #17735b;
  font-size: 0.78rem;
  font-weight: 800;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}

.login-card__summary,
.login-card__hint {
  color: #64748b;
  line-height: 1.6;
}

.login-card label {
  display: grid;
  gap: 0.45rem;
  color: #334155;
  font-size: 0.9rem;
  font-weight: 700;
}

.login-card input {
  min-height: 2.75rem;
  padding: 0 0.8rem;
  border: 1px solid #cbd5e1;
  border-radius: 0.7rem;
  color: #0f172a;
  background: #fff;
  outline: none;
}

.login-card input:focus {
  border-color: #17735b;
  box-shadow: 0 0 0 3px rgb(23 115 91 / 12%);
}

.login-card button {
  min-height: 2.75rem;
  border-radius: 0.7rem;
  cursor: pointer;
}

.login-card__submit {
  border: 0;
  color: #fff;
  background: #17735b;
  font-weight: 800;
}

.login-card__submit:disabled {
  cursor: wait;
  opacity: 0.65;
}

.login-card__switch {
  border: 0;
  color: #2563eb;
  background: transparent;
}

.login-card__hint {
  font-size: 0.8rem;
  text-align: center;
}
</style>
