<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useRoute, useRouter } from 'vue-router'

import { getAuthenticationMode, hostLogin, login, register, type AuthenticationMode } from '../features/auth'
import { toErrorPresentation } from '../lib/api-client'
import { useErrorMessage } from '../lib/error-message'
import { isValidUserId } from '../lib/form-validation'

const route = useRoute()
const router = useRouter()
const mode = ref<'login' | 'register'>('login')
const userName = ref('')
const userId = ref('')
const password = ref('')
const submitting = ref(false)
const authenticationMode = ref<AuthenticationMode>('local')
const configurationError = ref(false)
const configurationAbort = new AbortController()
let configurationActive = true
const passwordLoginEnabled = computed(() => authenticationMode.value !== 'host')
const hostLoginEnabled = computed(() => authenticationMode.value !== 'local')
const errorMessage = useErrorMessage()
const title = computed(() => !passwordLoginEnabled.value ? '宿主登录（测试）' : mode.value === 'login' ? '登录' : '创建账号')

onMounted(async () => {
  // A failed mode lookup must not block ordinary login indefinitely.
  const timer = window.setTimeout(() => configurationAbort.abort(), 3000)
  try {
    const configuredMode = await getAuthenticationMode(configurationAbort.signal)
    if (!configurationAbort.signal.aborted) {
      authenticationMode.value = configuredMode
      if (configuredMode === 'host') mode.value = 'login'
    }
  } catch {
    if (configurationActive) configurationError.value = true
  } finally { window.clearTimeout(timer) }
})

onBeforeUnmount(() => {
  configurationActive = false
  configurationAbort.abort()
})

const switchMode = (): void => {
  if (submitting.value || !passwordLoginEnabled.value) return
  mode.value = mode.value === 'login' ? 'register' : 'login'
  errorMessage.close()
}

function validateForm(hostOnly: boolean): boolean {
  const normalizedUserName = userName.value.trim()
  const normalizedUserId = userId.value.trim()

  if (!hostOnly && mode.value === 'register' && !normalizedUserName) {
    errorMessage.show({
      title: '请输入用户名',
      message: '注册账户时需要填写用户名。',
    })
    return false
  }

  if (!normalizedUserId) {
    errorMessage.show({
      title: '请输入工号',
      message: '请输入用于登录的工号。',
    })
    return false
  }

  if (!isValidUserId(normalizedUserId)) {
    errorMessage.show({
      title: '工号格式不正确',
      message: '工号仅支持字母、数字、点、下划线和短横线，最多 36 个字符。',
    })
    return false
  }

  if (hostOnly) return true

  if (!password.value) {
    errorMessage.show({
      title: '请输入密码',
      message: '请输入账户密码。',
    })
    return false
  }

  if (password.value.length < 8) {
    errorMessage.show({
      title: '密码长度不足',
      message: '密码至少需要 8 个字符。',
    })
    return false
  }

  return true
}

const submit = async (hostOnly = false): Promise<void> => {
  if (submitting.value) {
    return
  }
  if (hostOnly && !hostLoginEnabled.value) return

  errorMessage.close()
  if (!validateForm(hostOnly)) return

  submitting.value = true

  try {
    if (hostOnly) {
      await hostLogin(userId.value.trim())
    } else if (mode.value === 'login') {
      await login(userId.value, password.value)
    } else {
      await register(userName.value, userId.value, password.value)
    }

    const redirect = route.query.redirect
    await router.replace(typeof redirect === 'string' ? redirect : '/')
  } catch (error) {
    errorMessage.show(
      toErrorPresentation(error, {
        title: hostOnly ? '宿主登录失败' : mode.value === 'login' ? '登录失败' : '注册失败',
        message: '暂时无法完成请求，请稍后重试。',
      }),
    )
  } finally {
    submitting.value = false
  }
}
</script>

<template>
  <main class="login-page">
    <form class="login-card" novalidate @submit.prevent="submit(!passwordLoginEnabled)">
      <p class="login-card__eyebrow">CebOffice</p>
      <h1>{{ title }}</h1>
      <p v-if="configurationError" class="login-card__notice" role="status">
        无法读取登录方式配置，仍可尝试普通登录。测试宿主登录请确认 API 已更新并重启。
      </p>

      <label v-if="mode === 'register'">
        用户名
        <input v-model.trim="userName" :disabled="submitting" required maxlength="120" autocomplete="name" />
      </label>
      <label>
        工号
        <input v-model.trim="userId" :disabled="submitting" required maxlength="36" autocomplete="username" />
      </label>
      <label v-if="passwordLoginEnabled">
        密码
        <input
          v-model="password"
          :disabled="submitting"
          required
          minlength="8"
          maxlength="128"
          type="password"
          :autocomplete="mode === 'login' ? 'current-password' : 'new-password'"
        />
      </label>

      <button v-if="passwordLoginEnabled" class="login-card__submit" type="submit" :disabled="submitting">
        {{ submitting ? '处理中…' : title }}
      </button>
      <template v-if="mode === 'login' && hostLoginEnabled">
        <button class="login-card__host" data-testid="host-login-button" type="button" :disabled="submitting" @click="submit(true)">
          {{ submitting ? '处理中…' : '宿主登录（测试）' }}
        </button>
        <p class="login-card__notice">仅需填写已有工号，无需密码。此入口信任输入身份，仅用于受控测试。</p>
      </template>
      <button v-if="passwordLoginEnabled" class="login-card__switch" type="button" :disabled="submitting" @click="switchMode">
        {{ mode === 'login' ? '没有账号？创建一个' : '已有账号？返回登录' }}
      </button>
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

.login-card button:disabled {
  cursor: wait;
  opacity: 0.65;
}

.login-card__host {
  border: 1px solid #17735b;
  color: #17735b;
  background: #f0fdf4;
  font-weight: 700;
}

.login-card__notice {
  margin: 0;
  color: #64748b;
  font-size: 0.8rem;
  line-height: 1.6;
}

.login-card__switch {
  border: 0;
  color: #2563eb;
  background: transparent;
}

</style>
