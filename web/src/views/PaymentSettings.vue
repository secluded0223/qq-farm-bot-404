<script setup lang="ts">
import { computed, onMounted, ref } from 'vue'
import api from '@/api'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import BaseSelect from '@/components/ui/BaseSelect.vue'
import BaseSwitch from '@/components/ui/BaseSwitch.vue'
import { useToastStore } from '@/stores/toast'

/**
 * 支付渠道接入（仅平台管理员）。
 *
 * 页面不写死任何字段：后端每个渠道适配器自己声明 fields（label/type/required/secret），
 * 这里照着渲染表单。开源项目换个支付服务商、加一家渠道都不用改前端。
 *
 * 密钥类字段后端只回显后四位（••••1234），提交时原样传回表示「没改」，
 * 所以改别的字段不会把密钥清空。
 */
interface ChannelField {
  key: string
  label: string
  type: 'text' | 'password' | 'url' | 'select'
  required?: boolean
  placeholder?: string
  hint?: string
  secret?: boolean
  options?: { label: string, value: string }[]
}

interface ChannelRow {
  id: string
  label: string
  description: string
  fields: ChannelField[]
  enabled: boolean
  configured: boolean
  brokenFields: string[]
  config: Record<string, string>
  notifyUrl: string
  updatedAt: number | null
}

const toast = useToastStore()

const channels = ref<ChannelRow[]>([])
const ready = ref(false)
const loading = ref(false)
const saving = ref('')
/** 每个渠道一份编辑中的副本，改完点保存才提交。 */
const drafts = ref<Record<string, { enabled: boolean, config: Record<string, string> }>>({})

const notifyPreview = computed(() => channels.value[0]?.notifyUrl || '')

async function loadChannels() {
  loading.value = true
  try {
    const { data } = await api.get('/api/payment/channels')
    if (data?.ok) {
      channels.value = data.data?.channels || []
      ready.value = data.data?.ready === true
      const next: Record<string, { enabled: boolean, config: Record<string, string> }> = {}
      for (const channel of channels.value) {
        const config = { ...channel.config }
        // 下拉字段没存过值时，按第一项预填：后端 assertConfig 本来就取第一项作默认，
        // 这里显示「请选择」会让人以为还没配好。
        for (const field of channel.fields) {
          if (field.type !== 'select' || config[field.key])
            continue
          const fallback = field.options?.[0]?.value
          if (fallback)
            config[field.key] = fallback
        }
        next[channel.id] = { enabled: channel.enabled, config }
      }
      drafts.value = next
    }
  }
  catch {
    channels.value = []
  }
  finally {
    loading.value = false
  }
}

function setField(channelId: string, key: string, value: string) {
  const draft = drafts.value[channelId]
  if (!draft)
    return
  draft.config = { ...draft.config, [key]: value }
}

function setEnabled(channelId: string, value: boolean) {
  const draft = drafts.value[channelId]
  if (!draft)
    return
  draft.enabled = value
}

async function saveChannel(channel: ChannelRow) {
  const draft = drafts.value[channel.id]
  if (!draft)
    return
  saving.value = channel.id
  try {
    const { data } = await api.patch(`/api/payment/channels/${channel.id}`, {
      enabled: draft.enabled,
      config: draft.config,
    })
    if (!data?.ok)
      throw new Error(data?.error || '保存失败')
    toast.success(`${channel.label} 配置已保存`)
    await loadChannels()
  }
  catch (error: any) {
    toast.error(String(error?.response?.data?.error || error?.message || '保存失败'))
  }
  finally {
    saving.value = ''
  }
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    toast.success('已复制回调地址')
  }
  catch {
    toast.warning('复制失败，请手动选中复制')
  }
}

onMounted(loadChannels)
</script>

<template>
  <div class="space-y-4">
    <div class="flex flex-col gap-3 border border-gray-200 rounded-lg bg-white p-4 shadow sm:flex-row sm:items-center sm:justify-between dark:border-gray-700 dark:bg-gray-800">
      <div>
        <h2 class="text-lg text-gray-900 font-bold dark:text-gray-100">
          支付渠道
        </h2>
        <p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
          配好渠道并启用后，用户在购买页选套餐即可直接付款，回调验签通过后自动开通。配置存于 data/payment-channels.json，密钥加密保存。
        </p>
      </div>
      <div class="flex items-center gap-2">
        <span
          class="rounded px-2 py-1 text-xs ring-1" :class="ready
            ? 'bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900/60'
            : 'bg-amber-50 text-amber-700 ring-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:ring-amber-900/60'"
        >
          {{ ready ? '收款已就绪' : '尚未接入收款' }}
        </span>
        <BaseButton variant="secondary" size="sm" :loading="loading" @click="loadChannels">
          <div class="i-carbon-renew mr-1.5" />
          刷新
        </BaseButton>
      </div>
    </div>

    <div
      v-if="notifyPreview"
      class="rounded-lg bg-gray-50 px-3 py-2 text-xs text-gray-600 dark:bg-gray-800/60 dark:text-gray-400"
    >
      <div class="flex flex-col gap-1 sm:flex-row sm:items-center">
        <span class="shrink-0 font-medium">异步回调地址（填到支付服务商后台）</span>
        <code class="break-all text-[11px] font-mono">{{ notifyPreview }}</code>
        <button type="button" class="shrink-0 text-[var(--theme-primary)] hover:underline" @click="copyText(notifyPreview)">
          复制
        </button>
      </div>
      <p class="mt-1 opacity-80">
        地址按当前访问域名自动生成，换域名/端口不用改配置；请确保该地址公网可达（反向代理要放行 /api/pay/notify）。
      </p>
    </div>

    <div
      v-for="channel in channels"
      :key="channel.id"
      class="border border-gray-200 rounded-lg bg-white shadow dark:border-gray-700 dark:bg-gray-800"
    >
      <div class="flex flex-col gap-2 border-b border-gray-100 px-4 py-3 sm:flex-row sm:items-center sm:justify-between dark:border-gray-700/60">
        <div>
          <div class="flex items-center gap-2">
            <h3 class="text-sm text-gray-900 font-bold dark:text-gray-100">
              {{ channel.label }}
            </h3>
            <span
              class="rounded px-1.5 py-0.5 text-[10px] font-medium ring-1" :class="channel.configured
                ? 'bg-emerald-50 text-emerald-700 ring-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:ring-emerald-900/60'
                : 'bg-gray-100 text-gray-600 ring-gray-200 dark:bg-gray-700/60 dark:text-gray-300 dark:ring-gray-600'"
            >
              {{ channel.configured ? '已配置' : '未配置' }}
            </span>
          </div>
          <p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
            {{ channel.description }}
          </p>
        </div>
        <BaseSwitch
          :model-value="drafts[channel.id]?.enabled === true"
          label="启用"
          :disabled="saving === channel.id"
          @update:model-value="setEnabled(channel.id, $event === true)"
        />
      </div>

      <div class="px-4 py-4 space-y-3">
        <p
          v-if="channel.brokenFields.length"
          class="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-700 ring-1 ring-red-200 dark:bg-red-950/40 dark:text-red-300 dark:ring-red-900/60"
        >
          有 {{ channel.brokenFields.length }} 个密钥字段无法解密（换机器或删除了 runtime 主密钥），请重新填写后再启用。
        </p>

        <div class="grid gap-3 md:grid-cols-2">
          <div v-for="field in channel.fields" :key="field.key">
            <label class="mb-1 block text-sm text-gray-700 font-medium dark:text-gray-300">
              {{ field.label }}
              <span v-if="field.required" class="text-red-500">*</span>
            </label>
            <BaseSelect
              v-if="field.type === 'select'"
              :model-value="drafts[channel.id]?.config?.[field.key] ?? ''"
              :options="field.options || []"
              :placeholder="field.placeholder || '请选择'"
              :disabled="saving === channel.id"
              @change="setField(channel.id, field.key, String($event))"
            />
            <BaseInput
              v-else
              :model-value="drafts[channel.id]?.config?.[field.key] ?? ''"
              :type="field.type === 'password' ? 'password' : 'text'"
              :placeholder="field.placeholder"
              :disabled="saving === channel.id"
              @update:model-value="setField(channel.id, field.key, String($event ?? ''))"
            />
            <p v-if="field.hint" class="mt-1 text-xs text-gray-500 dark:text-gray-400">
              {{ field.hint }}
            </p>
          </div>
        </div>

        <div class="flex items-center justify-between">
          <span class="text-xs text-gray-400 dark:text-gray-500">
            {{ channel.updatedAt ? `上次更新 ${new Date(channel.updatedAt).toLocaleString('zh-CN')}` : '尚未保存过' }}
          </span>
          <BaseButton
            variant="primary"
            size="sm"
            :loading="saving === channel.id"
            :disabled="!!saving"
            @click="saveChannel(channel)"
          >
            保存配置
          </BaseButton>
        </div>
      </div>
    </div>

    <p v-if="!loading && !channels.length" class="text-center text-sm text-gray-500 dark:text-gray-400">
      暂无可用支付渠道
    </p>
  </div>
</template>
