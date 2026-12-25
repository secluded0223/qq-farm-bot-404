<script setup lang="ts">
import type { Socket } from 'socket.io-client'
import { useIntervalFn, useNow, useStorage } from '@vueuse/core'
import { io } from 'socket.io-client'
import { computed, onMounted, onUnmounted, ref } from 'vue'
import { useRouter } from 'vue-router'
import api from '@/api'
import { formatWanAmount } from '@/utils/number-format'

/**
 * 站点可视化大屏（仅平台管理员）。
 *
 * 数据来源只有一个聚合接口 `/api/screen/overview`（5 秒一轮），
 * 实时事件流额外挂一条 socket：平台管理员的连接落在 account:all 房间，
 * 后端把每条运行日志同时推一份过来，所以不用为了「看着像实时」去轮询日志。
 *
 * 视觉是固定的深色科技风：大屏是挂在墙上的监看画面，不跟随后台的浅色/深色主题，
 * 换主题时大屏保持同一套发光面板 + 网格底纹，避免浅色底把发光效果冲掉。
 */

interface ScreenAccount {
  id: string
  name: string
  platform: string
  tenantId: string
  tenantName: string
  running: boolean
  connected: boolean
  level: number
  gold: number
  sessionGold: number
  uptime: number
  wsError: any
}

interface PlanSlice {
  key: string
  label: string
  count: number
}

interface ScreenOverview {
  ts: number
  accounts: ScreenAccount[]
  totals: {
    accounts: number
    running: number
    connected: number
    offline: number
    abnormal: number
    activeTenants: number
    tenants: number
    subscribed: number
    expired: number
    disabled: number
    sessionGold: number
  }
  quota: { used: number, limit: number, unlimited: boolean }
  plans: PlanSlice[]
  orders: {
    totalPaid: number
    todayPaid: number
    pending: number
    paidCount: number
  }
  system: {
    rss: number
    heapUsed: number
    heapTotal: number
    uptime: number
    totalMem: number
    freeMem: number
    usedMem: number
    cpuCount: number
    load1: number
    nodeVersion: string
    dbSize: number
    dbWalSize: number
  }
  logs: any[]
}

const router = useRouter()
const tokenRef = useStorage('admin_token', '')

/**
 * 大屏不在后台布局里，没有侧边栏可点，必须自带出口：
 * 右上角两个按钮 + Esc。全屏走浏览器原生 API，退出全屏时只退全屏不回后台，
 * 避免用户按一次 Esc 就被踢出大屏。
 */
const isFullscreen = ref(false)

function syncFullscreen(): void {
  isFullscreen.value = !!document.fullscreenElement
}

async function toggleFullscreen(): Promise<void> {
  try {
    if (document.fullscreenElement)
      await document.exitFullscreen()
    else
      await document.documentElement.requestFullscreen()
  }
  catch {
    // 浏览器不支持或被策略拒绝时静默降级，不影响其它操作。
  }
}

function exitScreen(): void {
  if (document.fullscreenElement) {
    document.exitFullscreen().catch(() => {})
    return
  }
  router.push('/')
}

function onKeydown(event: KeyboardEvent): void {
  if (event.key === 'Escape')
    exitScreen()
}

const data = ref<ScreenOverview | null>(null)
const loading = ref(true)
const failed = ref(false)
const realtime = ref(false)
const liveLogs = ref<any[]>([])

/** 每秒一次就够：默认的 requestAnimationFrame 会每帧 new 一个 Date。 */
const now = useNow({ interval: 1000 })

/** 顶部时钟：2026.12.06 周日 21:33:20，星期用中文短名，和设计稿一致。 */
const WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

const clockText = computed(() => {
  const d = now.value
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}.${pad(d.getMonth() + 1)}.${pad(d.getDate())} ${WEEKDAYS[d.getDay()]} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
})

/** 环形图 / 排行 / 标签统一用这套色板。 */
const PALETTE = ['#22d3ee', '#3b82f6', '#a78bfa', '#34d399', '#fbbf24', '#f87171', '#94a3b8']

const totals = computed(() => data.value?.totals)
const orders = computed(() => data.value?.orders)
const system = computed(() => data.value?.system)

const onlineRate = computed(() => {
  const t = totals.value
  if (!t?.accounts)
    return 0
  return Math.round((t.connected / t.accounts) * 100)
})

const quotaText = computed(() => {
  const quota = data.value?.quota
  if (!quota)
    return '—'
  return quota.unlimited ? `${quota.used} / 不限` : `${quota.used} / ${quota.limit || 0}`
})

const quotaPercent = computed(() => {
  const quota = data.value?.quota
  if (!quota || quota.unlimited || !quota.limit)
    return quota?.unlimited ? 4 : 0
  return Math.min(100, Math.round((quota.used / quota.limit) * 100))
})

const quotaLeft = computed(() => {
  const quota = data.value?.quota
  if (!quota)
    return '—'
  if (quota.unlimited)
    return '当前套餐不限制账号数量'
  return `剩余 ${Math.max(0, (quota.limit || 0) - quota.used)} 个空位`
})

const dbTotal = computed(() => (system.value?.dbSize || 0) + (system.value?.dbWalSize || 0))
const dbPercent = computed(() => Math.min(100, Math.round((dbTotal.value / (50 * 1024 * 1024)) * 100)))
const memPercent = computed(() => Math.min(100, Math.round(((system.value?.rss || 0) / (system.value?.totalMem || 1)) * 100)))
const loadPercent = computed(() => {
  const load = system.value?.load1 || 0
  const cores = system.value?.cpuCount || 1
  return Math.min(100, Math.round((load / cores) * 100))
})

// ---- 套餐分布 ----
/** 环半径 46，周长 2πr ≈ 289.03，和 SVG 里的 r 保持一致。 */
const RING_CIRCUMFERENCE = 2 * Math.PI * 46

const donutSegments = computed(() => {
  const list = (data.value?.plans || []).filter(item => item.count > 0)
  const total = list.reduce((sum, item) => sum + item.count, 0)
  if (!total)
    return []
  let offset = 0
  return list.map((item, index) => {
    const length = (item.count / total) * RING_CIRCUMFERENCE
    const segment = {
      ...item,
      color: PALETTE[index % PALETTE.length],
      dash: `${length} ${RING_CIRCUMFERENCE - length}`,
      offset: -offset,
      percent: (item.count / total) * 100,
    }
    offset += length
    return segment
  })
})

// ---- 账号矩阵 ----
const accountTiles = computed(() => {
  const list = [...(data.value?.accounts || [])]
  list.sort((a, b) => {
    if (a.connected !== b.connected)
      return a.connected ? -1 : 1
    return b.level - a.level
  })
  return list.slice(0, 15)
})

const hiddenAccounts = computed(() => Math.max(0, (totals.value?.accounts || 0) - accountTiles.value.length))

function accountFlag(account: ScreenAccount) {
  if (account.connected)
    return 'on'
  return account.running ? 'warn' : 'off'
}

function accountFlagTitle(account: ScreenAccount) {
  if (account.connected)
    return '已连接游戏服务器'
  return account.running ? '进程在跑但游戏连接断开' : '未启动'
}

const maxLevel = computed(() => {
  const list = data.value?.accounts || []
  return list.reduce((max, item) => Math.max(max, item.level), 0) || 1
})

// ---- 等级排行 ----
const topAccounts = computed(() => [...(data.value?.accounts || [])]
  .sort((a, b) => b.level - a.level)
  .slice(0, 5))

/** 排行固定 5 行：不足的位置补灰条，避免面板下半截空着。 */
const rankRows = computed(() => {
  const rows = topAccounts.value.map((account, index) => ({
    key: account.id,
    no: index + 1,
    name: account.name,
    level: account.level,
    percent: Math.round((account.level / maxLevel.value) * 100),
    empty: false,
  }))
  while (rows.length < 5) {
    rows.push({
      key: `empty-${rows.length}`,
      no: rows.length + 1,
      name: '暂无账号',
      level: 0,
      percent: 0,
      empty: true,
    })
  }
  return rows
})

const avgLevel = computed(() => {
  const list = data.value?.accounts || []
  if (!list.length)
    return 0
  return Math.round(list.reduce((sum, item) => sum + (item.level || 0), 0) / list.length)
})

/**
 * 雷达上的账号节点：按黄金角把节点摊开，保证同一批账号每次渲染位置一致
 * （纯随机的话每 5 秒刷新一次节点就会乱跳），半径按索引分三档错开。
 *
 * 只放 5 个：标签本身有一百多像素宽，节点再多就会在雷达里互相压盖。
 * 半径也不低于 30%，否则节点离圆心太近，标签会把中间的大数字盖住。
 */
const radarNodes = computed(() => accountTiles.value.slice(0, 5).map((account, index) => {
  const angle = index * 2.399963 + 0.5
  const radius = 34 + (index % 3) * 6
  const left = 50 + Math.cos(angle) * radius
  return {
    id: account.id,
    name: account.name,
    level: account.level,
    left,
    top: 50 + Math.sin(angle) * radius,
    // 标签一律朝圆心方向展开，否则靠边的节点会被面板裁掉半截
    side: left > 50 ? 'r' : 'l',
    color: account.connected ? '#34d399' : account.running ? '#fbbf24' : '#f87171',
    state: account.connected ? '在线' : account.running ? '断开' : '离线',
  }
}))

// ---- 实时事件 ----
const feedItems = computed(() => {
  const seen = new Set<string>()
  const merged: any[] = []
  for (const entry of [...liveLogs.value, ...(data.value?.logs || [])]) {
    const ts = Number(entry?.ts) || 0
    const key = String(entry?.logId || `${entry?.accountId || ''}|${ts}|${entry?.msg || ''}`)
    if (seen.has(key))
      continue
    seen.add(key)
    merged.push({ ...entry, ts })
  }
  return merged.sort((a, b) => b.ts - a.ts).slice(0, 40)
})

function logTime(entry: any) {
  const ts = Number(entry?.ts) || 0
  if (!ts)
    return '--:--:--'
  return new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
}

function logTone(entry: any) {
  const text = `${entry?.tag || ''} ${entry?.action || ''} ${entry?.msg || ''}`
  if (/失败|错误|异常|失效|断开|掉线|error|fail/i.test(text))
    return 'err'
  if (/重连|重登|警告|超时|超限|warn/i.test(text))
    return 'warn'
  // ok 要加词边界，否则 token / broken 这类词里的 "ok" 会把日志误判成成功
  if (/收获|支付|成功|完成|领取|偷取|种植|牧场|\bok\b/i.test(text))
    return 'ok'
  return 'info'
}

function logTag(entry: any) {
  const tag = String(entry?.tag || entry?.action || '').trim()
  if (tag)
    return tag.slice(0, 4)
  const tone = logTone(entry)
  return tone === 'err' ? '异常' : tone === 'warn' ? '告警' : tone === 'ok' ? '事件' : '信息'
}

// ---- 格式化 ----
function money(fen: unknown, digits = 2) {
  const yuan = (Number(fen) || 0) / 100
  return `¥${yuan.toLocaleString('zh-CN', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`
}

function gold(value: unknown) {
  return formatWanAmount(value)
}

function bytes(value: unknown) {
  const size = Number(value) || 0
  if (size >= 1024 ** 3)
    return `${(size / 1024 ** 3).toFixed(2)} GB`
  if (size >= 1024 ** 2)
    return `${(size / 1024 ** 2).toFixed(1)} MB`
  if (size >= 1024)
    return `${(size / 1024).toFixed(0)} KB`
  return `${size} B`
}

function duration(seconds: unknown) {
  const total = Math.max(0, Math.round(Number(seconds) || 0))
  const day = Math.floor(total / 86_400)
  const hour = Math.floor((total % 86_400) / 3600)
  const minute = Math.floor((total % 3600) / 60)
  if (day > 0)
    return `${day} 天 ${hour} 小时`
  if (hour > 0)
    return `${hour} 小时 ${minute} 分`
  return `${minute} 分钟`
}

/** 主视觉底部的指标条只放得下一个数字 + 单位，所以单独拆一份短格式。 */
function uptimeParts(seconds: unknown) {
  const total = Math.max(0, Math.round(Number(seconds) || 0))
  if (total >= 86_400)
    return { num: Math.floor(total / 86_400), unit: '天' }
  if (total >= 3600)
    return { num: Math.floor(total / 3600), unit: '小时' }
  return { num: Math.floor(total / 60), unit: '分钟' }
}

/**
 * 昵称里常见 ㅤ(U+3164) / 零宽空格 这类不可见字符（有人专门用它给名字留白），
 * 直接取首字会得到一个空白的头像方块，所以跳过它们再取第一个可见字符。
 */
const INVISIBLE_CHARS = /[\s\u200B-\u200F\u3164\uFFA0]/

function accountInitial(name: string) {
  const visible = Array.from(String(name || '')).find(char => !INVISIBLE_CHARS.test(char))
  return visible || '?'
}

// ---- 数据加载 ----
async function load() {
  try {
    // 大屏自己会在标题栏显示「连接异常 · 重试中」，不能再走全局错误提示：
    // 这个接口每 5 秒拉一次，后端一挂就会每 5 秒弹一个 toast，屏幕上叠满。
    const { data: payload } = await api.get('/api/screen/overview', { skipErrorToast: true } as any)
    if (payload?.ok && payload.data) {
      data.value = payload.data
      failed.value = false
    }
    else {
      failed.value = true
    }
  }
  catch (error: any) {
    failed.value = true
    // skipErrorToast 把拦截器里的 401 处理也一起跳过了，会话过期要自己兜住，
    // 否则大屏会一直停在「连接异常 · 重试中」而不回登录页。
    if (error?.response?.status === 401) {
      tokenRef.value = ''
      window.location.href = '/login'
    }
  }
  finally {
    loading.value = false
  }
}

// 标签页在后台时没必要继续拉数据，切回来立刻补一轮。
useIntervalFn(() => {
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden')
    return
  load()
}, 5000)

function onVisible() {
  if (document.visibilityState === 'visible')
    load()
}

// ---- 实时事件流 ----
let socket: Socket | null = null

function connectRealtime() {
  if (!tokenRef.value || socket)
    return
  socket = io('/', {
    path: '/socket.io',
    transports: ['websocket', 'polling'],
    auth: { token: tokenRef.value, accountId: 'all' },
    reconnectionAttempts: 5,
    reconnectionDelay: 1500,
  })

  socket.on('connect', () => {
    realtime.value = true
    socket?.emit('subscribe', { accountId: 'all' })
  })
  socket.on('disconnect', () => {
    realtime.value = false
  })
  socket.on('connect_error', () => {
    realtime.value = false
  })
  socket.on('log:new', (entry: any) => {
    if (!entry || typeof entry !== 'object')
      return
    liveLogs.value = [entry, ...liveLogs.value].slice(0, 40)
  })
}

function disconnectRealtime() {
  if (!socket)
    return
  socket.off()
  socket.disconnect()
  socket = null
  realtime.value = false
}

onMounted(async () => {
  await load()
  connectRealtime()
  document.addEventListener('visibilitychange', onVisible)
  document.addEventListener('fullscreenchange', syncFullscreen)
  window.addEventListener('keydown', onKeydown)
})

onUnmounted(() => {
  disconnectRealtime()
  document.removeEventListener('visibilitychange', onVisible)
  document.removeEventListener('fullscreenchange', syncFullscreen)
  window.removeEventListener('keydown', onKeydown)
})
</script>

<template>
  <!-- 大屏脱离后台布局后没有外层容器，这层自己顶满视口并负责溢出滚动 -->
  <div class="sc-page">
    <div class="sc">
      <span class="sc-cn tl" />
      <span class="sc-cn tr" />
      <span class="sc-cn bl" />
      <span class="sc-cn br" />

      <!-- 顶部标题栏 -->
      <header class="sc-top">
        <div class="sc-top-l">
          <div class="sc-top-ico i-carbon-calendar" />
          <span class="sc-top-time">{{ clockText }}</span>
        </div>

        <div class="sc-top-c">
          <span class="sc-wing l"><i /></span>
          <h1>农场智能运营监控中心</h1>
          <span class="sc-wing r"><i /></span>
        </div>

        <div class="sc-top-r">
          <div class="sc-pill" :class="{ 'is-off': !realtime }">
            <b />
            {{ realtime ? '实时推送中' : '轮询模式' }}
          </div>
          <button
            class="sc-act"
            type="button"
            :title="isFullscreen ? '退出全屏' : '进入全屏'"
            @click="toggleFullscreen"
          >
            <div :class="isFullscreen ? 'i-carbon-minimize' : 'i-carbon-maximize'" />
          </button>
          <button class="sc-act" type="button" title="退出监控中心（Esc）" @click="exitScreen">
            <div class="i-carbon-close" />
          </button>
        </div>
      </header>

      <div class="sc-grid">
        <!-- ════════ 左栏 ════════ -->
        <div class="sc-col">
          <!-- 运行概览 -->
          <article class="sc-panel grow-1">
            <div class="sc-panel-in">
              <header class="sc-ph" style="--ac: #22d3ee">
                <span class="sc-ph-bar" />
                <div class="sc-ph-ico i-carbon-dashboard" />
                <h2>运行概览</h2>
                <span class="sc-ph-deco" />
              </header>
              <div class="sc-pb">
                <div class="sc-mini">
                  <div class="sc-mini-c" style="--ac: #22d3ee">
                    <div class="k">
                      在线账号
                    </div>
                    <div class="v">
                      {{ totals?.connected ?? 0 }}<small>/ {{ totals?.accounts ?? 0 }}</small>
                    </div>
                  </div>
                  <div class="sc-mini-c" style="--ac: #34d399">
                    <div class="k">
                      运行进程
                    </div>
                    <div class="v">
                      {{ totals?.running ?? 0 }}<small>个</small>
                    </div>
                  </div>
                  <div class="sc-mini-c" style="--ac: #3b82f6">
                    <div class="k">
                      活跃用户
                    </div>
                    <div class="v">
                      {{ totals?.activeTenants ?? 0 }}<small>/ {{ totals?.tenants ?? 0 }}</small>
                    </div>
                  </div>
                  <div class="sc-mini-c" style="--ac: #f87171">
                    <div class="k">
                      异常账号
                    </div>
                    <div class="v">
                      {{ totals?.abnormal ?? 0 }}<small>个</small>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </article>

          <!-- 账号在线率 -->
          <article class="sc-panel grow-1">
            <div class="sc-panel-in">
              <header class="sc-ph" style="--ac: #34d399">
                <span class="sc-ph-bar" />
                <div class="sc-ph-ico i-carbon-meter" />
                <h2>账号在线率</h2>
                <span class="sc-ph-deco" />
              </header>
              <div class="sc-pb">
                <div class="sc-ring-wrap">
                  <div class="sc-ring">
                    <svg viewBox="0 0 120 120">
                      <circle cx="60" cy="60" r="46" fill="none" stroke="var(--sc-track)" stroke-width="11" />
                      <circle
                        cx="60"
                        cy="60"
                        r="46"
                        fill="none"
                        stroke="url(#scRingGrad)"
                        stroke-width="11"
                        stroke-linecap="round"
                        :stroke-dasharray="`${(RING_CIRCUMFERENCE * onlineRate) / 100} ${RING_CIRCUMFERENCE}`"
                      />
                      <defs>
                        <linearGradient id="scRingGrad" x1="0" y1="0" x2="1" y2="1">
                          <stop offset="0%" stop-color="#22d3ee" />
                          <stop offset="100%" stop-color="#34d399" />
                        </linearGradient>
                      </defs>
                    </svg>
                    <div class="sc-ring-c">
                      <b>{{ onlineRate }}<em>%</em></b>
                      <span>在线率</span>
                    </div>
                  </div>
                  <div class="sc-ring-side">
                    <div class="row">
                      <span>运行中</span><b>{{ totals?.running ?? 0 }}</b>
                    </div>
                    <div class="row">
                      <span>在线</span><b class="g">{{ totals?.connected ?? 0 }}</b>
                    </div>
                    <div class="row">
                      <span>离线</span><b>{{ totals?.offline ?? 0 }}</b>
                    </div>
                    <div class="row">
                      <span>异常</span><b class="w">{{ totals?.abnormal ?? 0 }}</b>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </article>

          <!-- 配额使用 -->
          <article class="sc-panel grow-1">
            <div class="sc-panel-in">
              <header class="sc-ph" style="--ac: #3b82f6">
                <span class="sc-ph-bar" />
                <div class="sc-ph-ico i-carbon-chart-line" />
                <h2>配额使用</h2>
                <span class="sc-ph-deco" />
              </header>
              <div class="sc-pb">
                <div class="sc-bar-row">
                  <div class="sc-bar-hd">
                    <span>账号配额</span><b>{{ quotaText }}</b>
                  </div>
                  <div class="sc-bar-tr">
                    <i :style="{ width: `${quotaPercent}%` }" />
                  </div>
                  <div class="sc-bar-nt">
                    {{ quotaLeft }}
                  </div>
                </div>
                <div class="sc-bar-row">
                  <div class="sc-bar-hd">
                    <span>数据库</span><b>{{ bytes(dbTotal) }}</b>
                  </div>
                  <div class="sc-bar-tr">
                    <i class="is-purple" :style="{ width: `${Math.max(3, dbPercent)}%` }" />
                  </div>
                  <div class="sc-bar-nt">
                    SQLite · WAL 模式
                  </div>
                </div>
              </div>
            </div>
          </article>

          <!-- 账号列表 -->
          <article class="sc-panel grow-15">
            <div class="sc-panel-in">
              <header class="sc-ph" style="--ac: #a78bfa">
                <span class="sc-ph-bar" />
                <div class="sc-ph-ico i-carbon-user-multiple" />
                <h2>账号列表</h2>
                <span class="sc-ph-meta">{{ totals?.accounts ?? 0 }} 个</span>
              </header>
              <div class="sc-pb top">
                <div v-if="accountTiles.length" class="sc-acc-list">
                  <div v-for="account in accountTiles" :key="account.id" class="sc-acc-row">
                    <div class="sc-av">
                      {{ accountInitial(account.name) }}
                    </div>
                    <div class="sc-acc-main">
                      <div class="sc-acc-nm" :title="`${account.name}${account.tenantName ? ` · ${account.tenantName}` : ''}`">
                        {{ account.name }}
                      </div>
                      <div class="sc-acc-sub">
                        <span>金币 <b>{{ gold(account.gold) }}</b></span>
                        <span>本次 <b>+{{ gold(account.sessionGold) }}</b></span>
                      </div>
                    </div>
                    <div class="sc-acc-lv">
                      Lv.{{ account.level || '—' }}
                    </div>
                    <span class="sc-dot" :class="accountFlag(account)" :title="accountFlagTitle(account)" />
                  </div>
                  <div v-if="hiddenAccounts" class="sc-acc-more">
                    还有 {{ hiddenAccounts }} 个账号 · 在「用户」页查看
                  </div>
                </div>
                <p v-else class="sc-empty">
                  {{ loading ? '加载中…' : '还没有绑定任何游戏账号' }}
                </p>
                <!-- 账号少时列表下方会空一截，用一行汇总把面板高度收住 -->
                <div v-if="accountTiles.length" class="sc-acc-ft">
                  <span>本次产出 <b>+{{ gold(totals?.sessionGold) }}</b></span>
                  <span>在线率 <b>{{ onlineRate }}%</b></span>
                </div>
              </div>
            </div>
          </article>
        </div>

        <!-- ════════ 中栏 ════════ -->
        <div class="sc-col">
          <!-- 全局态势 -->
          <article class="sc-panel is-grow">
            <div class="sc-panel-in">
              <header class="sc-ph" style="--ac: #22d3ee">
                <span class="sc-ph-bar" />
                <div class="sc-ph-ico i-carbon-radar" />
                <h2>全局态势</h2>
                <span class="sc-ph-meta">{{ failed ? '连接异常 · 重试中' : 'LIVE · 每 5 秒刷新' }}</span>
              </header>
              <div class="sc-pb sc-hero">
                <div class="sc-rail l" />
                <div class="sc-rail r" />
                <div class="sc-hud sc-hud-tl">
                  TENANTS {{ String(totals?.tenants ?? 0).padStart(2, '0') }}
                </div>
                <div class="sc-hud sc-hud-tr">
                  ACCOUNTS {{ String(totals?.accounts ?? 0).padStart(2, '0') }}
                </div>
                <div class="sc-hud sc-hud-bl">
                  UPTIME {{ uptimeParts(system?.uptime).num }}{{ uptimeParts(system?.uptime).unit }}
                </div>
                <div class="sc-hud sc-hud-br">
                  LOAD {{ (system?.load1 ?? 0).toFixed(2) }}
                </div>

                <div class="sc-hero-in">
                  <div class="sc-scan" />
                  <div class="sc-radar">
                    <div class="sc-sweep" />
                    <svg viewBox="0 0 400 400">
                      <circle cx="200" cy="200" r="190" fill="none" stroke="rgba(34,211,238,.1)" stroke-width="8" stroke-dasharray="1 9" />
                      <circle cx="200" cy="200" r="176" fill="none" stroke="rgba(34,211,238,.16)" stroke-width="1" />
                      <circle cx="200" cy="200" r="130" fill="none" stroke="rgba(34,211,238,.13)" stroke-width="1" />
                      <circle cx="200" cy="200" r="84" fill="none" stroke="rgba(34,211,238,.1)" stroke-width="1" />
                      <circle cx="200" cy="200" r="38" fill="none" stroke="rgba(34,211,238,.08)" stroke-width="1" />
                      <line x1="200" y1="24" x2="200" y2="376" stroke="rgba(34,211,238,.1)" stroke-width="1" />
                      <line x1="24" y1="200" x2="376" y2="200" stroke="rgba(34,211,238,.1)" stroke-width="1" />
                      <line x1="76" y1="76" x2="324" y2="324" stroke="rgba(34,211,238,.06)" stroke-width="1" />
                      <line x1="324" y1="76" x2="76" y2="324" stroke="rgba(34,211,238,.06)" stroke-width="1" />
                      <circle cx="200" cy="200" r="176" fill="none" stroke="rgba(34,211,238,.35)" stroke-width="1.5" stroke-dasharray="3 7" />
                      <path d="M200 24 L212 12 L200 4 L188 12 Z" fill="rgba(34,211,238,.5)" />
                    </svg>

                    <div class="sc-hero-title">
                      <div class="n">
                        {{ totals?.connected ?? 0 }}
                      </div>
                      <div class="l">
                        ACCOUNTS ONLINE
                      </div>
                    </div>

                    <div
                      v-for="node in radarNodes"
                      :key="node.id"
                      class="sc-node"
                      :class="`is-${node.side}`"
                      :style="{ 'left': `${node.left}%`, 'top': `${node.top}%`, '--nc': node.color }"
                    >
                      <i />
                      <span :title="`${node.name} Lv.${node.level || '—'} · ${node.state}`">
                        <b>{{ node.name }}</b>
                        <em>Lv.{{ node.level || '—' }} · {{ node.state }}</em>
                      </span>
                    </div>
                  </div>
                </div>

                <div class="sc-hero-stats">
                  <div class="st">
                    <div class="k">
                      在线账号
                    </div>
                    <div class="v">
                      {{ totals?.connected ?? 0 }}<small>/ {{ totals?.accounts ?? 0 }}</small>
                    </div>
                  </div>
                  <div class="st">
                    <div class="k">
                      本次产出
                    </div>
                    <div class="v">
                      {{ gold(totals?.sessionGold) }}
                    </div>
                  </div>
                  <div class="st">
                    <div class="k">
                      在线率
                    </div>
                    <div class="v">
                      {{ onlineRate }}<small>%</small>
                    </div>
                  </div>
                  <div class="st">
                    <div class="k">
                      运行时长
                    </div>
                    <div class="v">
                      {{ uptimeParts(system?.uptime).num }}<small>{{ uptimeParts(system?.uptime).unit }}</small>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </article>

          <!-- 实时事件流 -->
          <article class="sc-panel is-feed">
            <div class="sc-panel-in">
              <header class="sc-ph" style="--ac: #06b6d4">
                <span class="sc-ph-bar" />
                <div class="sc-ph-ico i-carbon-activity" />
                <h2>实时事件流</h2>
                <span class="sc-ph-meta">{{ realtime ? '推送中' : '轮询中' }} · {{ feedItems.length }} 条</span>
              </header>
              <div class="sc-pb top is-tight">
                <div v-if="feedItems.length" class="sc-feed">
                  <div v-for="(entry, index) in feedItems" :key="`${entry.ts}-${index}`" class="sc-fi">
                    <span class="tm">{{ logTime(entry) }}</span>
                    <span class="tg" :class="`t-${logTone(entry)}`">{{ logTag(entry) }}</span>
                    <span class="tx" :title="String(entry.msg || '')">
                      <b v-if="entry.accountName">{{ entry.accountName }}</b>
                      {{ entry.msg || entry.action || '—' }}
                    </span>
                  </div>
                </div>
                <p v-else class="sc-empty">
                  {{ loading ? '加载中…' : '暂无运行日志' }}
                </p>
              </div>
            </div>
          </article>
        </div>

        <!-- ════════ 右栏 ════════ -->
        <div class="sc-col">
          <!-- 收入概览 -->
          <article class="sc-panel grow-1">
            <div class="sc-panel-in">
              <header class="sc-ph" style="--ac: #22d3ee">
                <span class="sc-ph-bar" />
                <div class="sc-ph-ico i-carbon-currency-yen" />
                <h2>收入概览</h2>
                <span class="sc-ph-deco" />
              </header>
              <div class="sc-pb">
                <div class="sc-rev">
                  <div class="sc-rev-row">
                    <span class="k">今日收入</span><span class="v">{{ money(orders?.todayPaid) }}</span>
                  </div>
                  <div class="sc-rev-sep" />
                  <div class="sc-rev-row">
                    <span class="k">累计收入</span><span class="v">{{ money(orders?.totalPaid) }}</span>
                  </div>
                  <div class="sc-rev-sep" />
                  <div class="sc-rev-row">
                    <span class="k">待支付</span>
                    <span class="v">{{ orders?.pending ?? 0 }}<small>笔</small></span>
                  </div>
                </div>
              </div>
            </div>
          </article>

          <!-- 套餐分布 -->
          <article class="sc-panel grow-1">
            <div class="sc-panel-in">
              <header class="sc-ph" style="--ac: #3b82f6">
                <span class="sc-ph-bar" />
                <div class="sc-ph-ico i-carbon-chart-donut" />
                <h2>套餐分布</h2>
                <span class="sc-ph-deco" />
              </header>
              <div class="sc-pb">
                <div v-if="donutSegments.length" class="sc-ring-wrap">
                  <div class="sc-ring">
                    <svg viewBox="0 0 120 120">
                      <circle cx="60" cy="60" r="46" fill="none" stroke="var(--sc-track)" stroke-width="11" />
                      <circle
                        v-for="segment in donutSegments"
                        :key="segment.key"
                        cx="60"
                        cy="60"
                        r="46"
                        fill="none"
                        :stroke="segment.color"
                        stroke-width="11"
                        :stroke-dasharray="segment.dash"
                        :stroke-dashoffset="segment.offset"
                      />
                    </svg>
                    <div class="sc-ring-c">
                      <b>{{ totals?.tenants ?? 0 }}</b>
                      <span>总用户</span>
                    </div>
                  </div>
                  <div class="sc-ring-side">
                    <div v-for="segment in donutSegments" :key="segment.key" class="row">
                      <span><i class="sc-lg-dot" :style="{ background: segment.color }" />{{ segment.label }}</span>
                      <b>{{ segment.count }}</b>
                    </div>
                  </div>
                </div>
                <p v-else class="sc-empty">
                  {{ loading ? '加载中…' : '暂无用户数据' }}
                </p>
              </div>
            </div>
          </article>

          <!-- 账号等级排行 -->
          <article class="sc-panel grow-1">
            <div class="sc-panel-in">
              <header class="sc-ph" style="--ac: #fbbf24">
                <span class="sc-ph-bar" />
                <div class="sc-ph-ico i-carbon-trophy" />
                <h2>账号等级排行</h2>
                <span class="sc-ph-meta">TOP 5</span>
              </header>
              <div class="sc-pb">
                <div class="sc-rank">
                  <div v-for="row in rankRows" :key="row.key" class="sc-rk" :class="{ dim: row.empty }">
                    <span class="no">{{ row.no }}</span>
                    <span class="nm" :title="row.name">{{ row.name }}</span>
                    <span class="br"><i :style="{ width: `${row.percent}%` }" /></span>
                    <span class="vl">{{ row.empty ? '—' : row.level }}</span>
                  </div>
                  <div class="sc-rank-ft">
                    <span>平均等级 <b>{{ avgLevel }}</b></span>
                    <span>最高 <b>{{ maxLevel }}</b></span>
                  </div>
                </div>
              </div>
            </div>
          </article>

          <!-- 系统资源 -->
          <article class="sc-panel grow-15">
            <div class="sc-panel-in">
              <header class="sc-ph" style="--ac: #a78bfa">
                <span class="sc-ph-bar" />
                <div class="sc-ph-ico i-carbon-server-time" />
                <h2>系统资源</h2>
                <span class="sc-ph-meta">运行 {{ duration(system?.uptime) }}</span>
              </header>
              <div class="sc-pb">
                <div class="sc-bar-row">
                  <div class="sc-bar-hd">
                    <span>进程内存</span><b>{{ bytes(system?.rss) }}</b>
                  </div>
                  <div class="sc-bar-tr">
                    <i :style="{ width: `${Math.max(3, memPercent)}%` }" />
                  </div>
                  <div class="sc-bar-nt">
                    宿主 {{ bytes(system?.usedMem) }} / {{ bytes(system?.totalMem) }} · {{ system?.cpuCount ?? 0 }} 核
                  </div>
                </div>
                <div class="sc-bar-row">
                  <div class="sc-bar-hd">
                    <span>账号配额</span><b>{{ quotaText }}</b>
                  </div>
                  <div class="sc-bar-tr">
                    <i class="is-green" :style="{ width: `${Math.max(3, quotaPercent)}%` }" />
                  </div>
                  <div class="sc-bar-nt">
                    {{ quotaLeft }}
                  </div>
                </div>
                <div class="sc-bar-row">
                  <div class="sc-bar-hd">
                    <span>系统负载</span><b>{{ (system?.load1 ?? 0).toFixed(2) }}</b>
                  </div>
                  <div class="sc-bar-tr">
                    <i class="is-warn" :style="{ width: `${Math.max(3, loadPercent)}%` }" />
                  </div>
                  <div class="sc-bar-nt">
                    {{ system?.cpuCount ?? 0 }} 核 · 单核均值 {{ loadPercent }}%
                  </div>
                </div>
              </div>
            </div>
          </article>
        </div>
      </div>

      <div class="sc-glow-line" />
    </div>
  </div>
</template>

<style scoped>
/* ══════════════════════════════════════════════════════════
   舞台：大屏不在后台布局里，这层替代 layout 容器，负责底色与溢出
   ══════════════════════════════════════════════════════════ */
.sc-page {
  position: relative;
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: auto;
  padding: 12px;
  color: #e8f6ff;
  background:
    radial-gradient(1100px 620px at 10% -14%, rgba(34, 211, 238, 0.16), transparent 58%),
    radial-gradient(900px 540px at 92% -10%, rgba(59, 130, 246, 0.15), transparent 60%),
    radial-gradient(800px 520px at 50% 120%, rgba(14, 116, 144, 0.18), transparent 60%),
    linear-gradient(180deg, #06101f 0%, #040a15 60%, #02060d 100%);
  font-family:
    'DIN Alternate',
    'Bahnschrift',
    'HarmonyOS Sans SC',
    system-ui,
    -apple-system,
    'PingFang SC',
    'Microsoft YaHei',
    sans-serif;
}

/* 网格底纹：fixed 让它不随内容滚动，中间淡出避免干扰读数 */
.sc-page::before {
  content: '';
  position: fixed;
  inset: 0;
  background-image:
    linear-gradient(rgba(56, 152, 224, 0.06) 1px, transparent 1px),
    linear-gradient(90deg, rgba(56, 152, 224, 0.06) 1px, transparent 1px);
  background-size: 48px 48px;
  -webkit-mask-image: radial-gradient(circle at 50% 42%, #000 0%, transparent 80%);
  mask-image: radial-gradient(circle at 50% 42%, #000 0%, transparent 80%);
  pointer-events: none;
  z-index: 0;
}

/* ══════════════════════════════════════════════════════════
   外框
   ══════════════════════════════════════════════════════════ */
.sc {
  --sc-c1: #22d3ee;
  --sc-c2: #3b82f6;
  --sc-ok: #34d399;
  --sc-warn: #fbbf24;
  --sc-bad: #f87171;
  --sc-purple: #a78bfa;
  --sc-t1: #e8f6ff;
  --sc-t2: #8fb2cf;
  --sc-t3: #56748f;
  --sc-line: rgba(56, 152, 224, 0.2);
  --sc-track: rgba(56, 152, 224, 0.15);
  --sc-panel-a: rgba(10, 30, 54, 0.96);
  --sc-panel-b: rgba(5, 16, 31, 0.99);
  --sc-cut: 12px;

  position: relative;
  z-index: 1;
  flex: 1 1 auto;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 10px 12px 12px;
  border: 1px solid rgba(34, 211, 238, 0.22);
  box-shadow:
    inset 0 0 60px rgba(34, 211, 238, 0.06),
    0 0 40px rgba(34, 211, 238, 0.07);
  font-feature-settings: 'tnum';
}

/* 四角角标 */
.sc-cn {
  position: absolute;
  width: 18px;
  height: 18px;
  border: 2px solid var(--sc-c1);
  opacity: 0.85;
  pointer-events: none;
}

.sc-cn.tl {
  top: -1px;
  left: -1px;
  border-right: 0;
  border-bottom: 0;
}
.sc-cn.tr {
  top: -1px;
  right: -1px;
  border-left: 0;
  border-bottom: 0;
}
.sc-cn.bl {
  bottom: -1px;
  left: -1px;
  border-right: 0;
  border-top: 0;
}
.sc-cn.br {
  bottom: -1px;
  right: -1px;
  border-left: 0;
  border-top: 0;
}

.sc-glow-line {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 1px;
  background: linear-gradient(90deg, transparent, rgba(34, 211, 238, 0.5), transparent);
}

/* ══════════════════════════════════════════════════════════
   顶部标题栏
   ══════════════════════════════════════════════════════════ */
.sc-top {
  position: relative;
  flex: none;
  height: 56px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 0 4px 0 6px;
}

.sc-top::after {
  content: '';
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0;
  height: 1px;
  background: linear-gradient(90deg, transparent, rgba(34, 211, 238, 0.55), transparent);
}

.sc-top-l,
.sc-top-r {
  display: flex;
  align-items: center;
  gap: 10px;
  flex: none;
  min-width: 300px;
  font-size: 12.5px;
  color: var(--sc-t2);
}

.sc-top-r {
  justify-content: flex-end;
  gap: 8px;
}

.sc-top-ico {
  width: 16px;
  height: 16px;
  color: var(--sc-c1);
}

.sc-top-time {
  font-size: 15px;
  color: var(--sc-t1);
  letter-spacing: 0.06em;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.sc-top-c {
  position: relative;
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 18px;
}

.sc-top-c h1 {
  margin: 0;
  font-size: 28px;
  font-weight: 700;
  letter-spacing: 0.2em;
  white-space: nowrap;
  background: linear-gradient(180deg, #ffffff 15%, #6fd0ec 92%);
  -webkit-background-clip: text;
  background-clip: text;
  color: transparent;
  filter: drop-shadow(0 0 18px rgba(34, 211, 238, 0.45));
}

.sc-wing {
  position: relative;
  width: 150px;
  height: 26px;
  flex: none;
}

.sc-wing::before {
  content: '';
  position: absolute;
  top: 12px;
  left: 0;
  width: 118px;
  height: 1px;
  background: linear-gradient(90deg, transparent, rgba(34, 211, 238, 0.7));
}

.sc-wing::after {
  content: '';
  position: absolute;
  top: 12px;
  right: 0;
  width: 24px;
  height: 1px;
  background: linear-gradient(90deg, rgba(34, 211, 238, 0.7), transparent);
}

.sc-wing i {
  position: absolute;
  top: 7px;
  right: 32px;
  width: 10px;
  height: 10px;
  border-top: 1.5px solid var(--sc-c1);
  border-right: 1.5px solid var(--sc-c1);
  transform: rotate(45deg);
}

.sc-wing.r {
  transform: scaleX(-1);
}

.sc-pill {
  display: inline-flex;
  align-items: center;
  gap: 7px;
  padding: 5px 12px;
  font-size: 11.5px;
  letter-spacing: 0.1em;
  color: var(--sc-ok);
  background: rgba(52, 211, 153, 0.1);
  border: 1px solid rgba(52, 211, 153, 0.32);
  white-space: nowrap;
}

.sc-pill b {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: var(--sc-ok);
  box-shadow: 0 0 9px var(--sc-ok);
  animation: sc-pulse 1.9s ease-in-out infinite;
}

.sc-pill.is-off {
  color: var(--sc-warn);
  background: rgba(251, 191, 36, 0.1);
  border-color: rgba(251, 191, 36, 0.32);
}

.sc-pill.is-off b {
  background: var(--sc-warn);
  box-shadow: 0 0 9px var(--sc-warn);
  animation: none;
}

@keyframes sc-pulse {
  0%,
  100% {
    opacity: 1;
  }
  50% {
    opacity: 0.3;
  }
}

.sc-act {
  width: 28px;
  height: 28px;
  display: grid;
  place-items: center;
  font-size: 14px;
  color: var(--sc-t2);
  background: rgba(34, 211, 238, 0.06);
  border: 1px solid rgba(34, 211, 238, 0.22);
  cursor: pointer;
  transition:
    color 0.15s,
    background 0.15s,
    border-color 0.15s;
}

.sc-act:hover {
  color: #d8f6ff;
  background: rgba(34, 211, 238, 0.16);
  border-color: rgba(34, 211, 238, 0.5);
}

/* ══════════════════════════════════════════════════════════
   三栏
   ══════════════════════════════════════════════════════════ */
.sc-grid {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 296px minmax(0, 1fr) 312px;
  gap: 10px;
}

.sc-col {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-height: 0;
  min-width: 0;
}

/* ══════════════════════════════════════════════════════════
   面板：1px 渐变描边 + 双层切角
   ══════════════════════════════════════════════════════════ */
.sc-panel {
  position: relative;
  padding: 1px;
  display: flex;
  min-height: 0;
  background: linear-gradient(150deg, rgba(34, 211, 238, 0.5), rgba(34, 211, 238, 0.08) 40%, rgba(59, 130, 246, 0.4));
  clip-path: polygon(
    var(--sc-cut) 0,
    100% 0,
    100% calc(100% - var(--sc-cut)),
    calc(100% - var(--sc-cut)) 100%,
    0 100%,
    0 var(--sc-cut)
  );
  filter: drop-shadow(0 0 8px rgba(34, 211, 238, 0.12));
}

.sc-panel.is-grow {
  flex: 1 1 auto;
}

/* 左栏三块固定内容的面板也吃掉一部分富余高度（只放大、不收缩），
   否则 1080p 下富余全堆给「账号列表」，底下会空出一大块。 */
.sc-panel.grow-1 {
  flex: 1 0 auto;
}

.sc-panel.grow-15 {
  flex: 1.5 1 auto;
}

.sc-panel.is-feed {
  flex: none;
  height: 186px;
}

.sc-panel-in {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
  background: linear-gradient(180deg, var(--sc-panel-a), var(--sc-panel-b));
  clip-path: polygon(11px 0, 100% 0, 100% calc(100% - 11px), calc(100% - 11px) 100%, 0 100%, 0 11px);
}

.sc-ph {
  flex: none;
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px 7px;
  border-bottom: 1px solid var(--sc-line);
}

.sc-ph-bar {
  width: 3px;
  height: 12px;
  flex: none;
  background: var(--ac, var(--sc-c1));
  box-shadow: 0 0 8px var(--ac, var(--sc-c1));
}

.sc-ph-ico {
  width: 13px;
  height: 13px;
  flex: none;
  color: var(--ac, var(--sc-c1));
}

.sc-ph h2 {
  flex: 1;
  min-width: 0;
  margin: 0;
  font-size: 12.5px;
  font-weight: 600;
  letter-spacing: 0.1em;
  color: #d9efff;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sc-ph-deco {
  width: 20px;
  height: 7px;
  flex: none;
  background: repeating-linear-gradient(115deg, rgba(34, 211, 238, 0.5) 0 2px, transparent 2px 5px);
}

.sc-ph-meta {
  flex: none;
  font-size: 10px;
  color: var(--sc-t3);
  letter-spacing: 0.05em;
  white-space: nowrap;
}

.sc-pb {
  flex: 1;
  min-height: 0;
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  justify-content: center;
}

.sc-pb.top {
  justify-content: flex-start;
}
.sc-pb.is-tight {
  padding: 6px 12px;
}

.sc-empty {
  margin: 0;
  padding: 10px 0;
  font-size: 11.5px;
  color: var(--sc-t3);
  text-align: center;
}

/* ── 左：概览 2×2 ─────────────────────────────── */
.sc-mini {
  flex: 1;
  min-height: 0;
  display: grid;
  grid-template-columns: 1fr 1fr;
  grid-auto-rows: 1fr;
  gap: 8px;
}

.sc-mini-c {
  position: relative;
  display: flex;
  flex-direction: column;
  justify-content: center;
  padding: 9px 10px;
  background: linear-gradient(160deg, rgba(20, 54, 92, 0.5), rgba(7, 20, 38, 0.6));
  border: 1px solid rgba(56, 152, 224, 0.22);
}

.sc-mini-c::before {
  content: '';
  position: absolute;
  left: 0;
  top: 0;
  bottom: 0;
  width: 2px;
  background: var(--ac, var(--sc-c1));
  box-shadow: 0 0 9px var(--ac, var(--sc-c1));
}

.sc-mini-c .k {
  font-size: 10.5px;
  color: var(--sc-t2);
  letter-spacing: 0.06em;
  white-space: nowrap;
}

.sc-mini-c .v {
  margin-top: 5px;
  font-size: 22px;
  font-weight: 700;
  line-height: 1;
  color: #eef9ff;
  text-shadow: 0 0 14px rgba(34, 211, 238, 0.35);
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.sc-mini-c .v small {
  margin-left: 3px;
  font-size: 11px;
  font-weight: 500;
  color: var(--sc-t3);
  text-shadow: none;
}

/* ── 环形 ─────────────────────────────────────── */
.sc-ring-wrap {
  display: flex;
  align-items: center;
  gap: 14px;
}

.sc-ring {
  position: relative;
  width: 104px;
  height: 104px;
  flex: none;
}

.sc-ring svg {
  display: block;
  width: 100%;
  height: 100%;
  transform: rotate(-90deg);
  filter: drop-shadow(0 0 7px rgba(34, 211, 238, 0.45));
}

.sc-ring-c {
  position: absolute;
  inset: 0;
  display: grid;
  place-content: center;
  text-align: center;
}

.sc-ring-c b {
  font-size: 21px;
  font-weight: 700;
  color: #eef9ff;
  line-height: 1;
  text-shadow: 0 0 14px rgba(34, 211, 238, 0.5);
  font-variant-numeric: tabular-nums;
}

.sc-ring-c b em {
  font-size: 11px;
  font-style: normal;
  font-weight: 600;
}

.sc-ring-c span {
  margin-top: 3px;
  font-size: 9px;
  letter-spacing: 0.12em;
  color: var(--sc-t3);
}

.sc-ring-side {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.sc-ring-side .row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 6px;
  font-size: 11px;
  color: var(--sc-t2);
}

.sc-ring-side .row > span {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sc-ring-side .row b {
  color: #dcefff;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.sc-ring-side .row b.g {
  color: var(--sc-ok);
}
.sc-ring-side .row b.w {
  color: var(--sc-warn);
}

.sc-lg-dot {
  width: 6px;
  height: 6px;
  flex: none;
  border-radius: 1px;
}

/* ── 进度条 ───────────────────────────────────── */
.sc-bar-row + .sc-bar-row {
  margin-top: 10px;
}

.sc-bar-hd {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  font-size: 11px;
  color: var(--sc-t2);
}

.sc-bar-hd b {
  color: #dcefff;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.sc-bar-tr {
  height: 5px;
  margin-top: 6px;
  background: rgba(56, 152, 224, 0.14);
  overflow: hidden;
}

.sc-bar-tr i {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, var(--sc-c2), var(--sc-c1));
  box-shadow: 0 0 9px rgba(34, 211, 238, 0.6);
}

.sc-bar-tr i.is-purple {
  background: linear-gradient(90deg, var(--sc-purple), var(--sc-c1));
  box-shadow: 0 0 9px rgba(167, 139, 250, 0.55);
}

.sc-bar-tr i.is-green {
  background: linear-gradient(90deg, var(--sc-ok), var(--sc-c1));
  box-shadow: 0 0 9px rgba(52, 211, 153, 0.5);
}

.sc-bar-tr i.is-warn {
  background: linear-gradient(90deg, var(--sc-warn), var(--sc-bad));
  box-shadow: 0 0 9px rgba(251, 191, 36, 0.5);
}

.sc-bar-nt {
  margin-top: 4px;
  font-size: 9.5px;
  color: var(--sc-t3);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

/* ── 账号列表 ─────────────────────────────────── */
.sc-acc-list {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow-y: auto;
  scrollbar-width: thin;
  scrollbar-color: rgba(34, 211, 238, 0.35) transparent;
  /* 账号多时列表会在面板底边切出半行，用渐隐让截断看起来是刻意的 */
  -webkit-mask-image: linear-gradient(180deg, #000 90%, transparent 100%);
  mask-image: linear-gradient(180deg, #000 90%, transparent 100%);
}

.sc-acc-list::-webkit-scrollbar {
  width: 4px;
}
.sc-acc-list::-webkit-scrollbar-thumb {
  background: rgba(34, 211, 238, 0.3);
}
.sc-acc-list::-webkit-scrollbar-track {
  background: transparent;
}

.sc-acc-row {
  display: flex;
  align-items: center;
  gap: 8px;
  /* 账号少的时候让行自己撑开，避免面板下半截空一大块 */
  flex: 1 1 auto;
  padding: 8px 0;
  border-bottom: 1px dashed rgba(56, 152, 224, 0.14);
}

.sc-acc-row:last-child {
  border-bottom: 0;
}

.sc-av {
  width: 26px;
  height: 26px;
  flex: none;
  display: grid;
  place-items: center;
  font-size: 11px;
  font-weight: 700;
  color: #bdf0ff;
  background: linear-gradient(135deg, rgba(34, 211, 238, 0.26), rgba(59, 130, 246, 0.2));
  border: 1px solid rgba(34, 211, 238, 0.38);
}

.sc-acc-main {
  flex: 1;
  min-width: 0;
}

.sc-acc-nm {
  font-size: 11.5px;
  color: #dcefff;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.sc-acc-sub {
  margin-top: 3px;
  display: flex;
  gap: 8px;
  font-size: 9.5px;
  color: var(--sc-t3);
  white-space: nowrap;
  overflow: hidden;
}

.sc-acc-sub b {
  color: #9fe3ff;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.sc-acc-lv {
  flex: none;
  font-size: 10px;
  color: var(--sc-t3);
  font-variant-numeric: tabular-nums;
}

.sc-dot {
  width: 6px;
  height: 6px;
  flex: none;
  border-radius: 50%;
  background: var(--sc-ok);
  box-shadow: 0 0 7px var(--sc-ok);
}

.sc-dot.warn {
  background: var(--sc-warn);
  box-shadow: 0 0 7px var(--sc-warn);
}

.sc-dot.off {
  background: #64748b;
  box-shadow: none;
}

.sc-acc-more {
  padding: 8px 0 2px;
  font-size: 10px;
  color: var(--sc-t3);
  text-align: center;
}

.sc-acc-ft {
  flex: none;
  margin-top: 8px;
  padding-top: 7px;
  display: flex;
  justify-content: space-between;
  gap: 8px;
  border-top: 1px dashed rgba(56, 152, 224, 0.16);
  font-size: 10px;
  color: var(--sc-t3);
  white-space: nowrap;
}

.sc-acc-ft b {
  color: #dcefff;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

/* ── 中央主视觉 ───────────────────────────────── */
.sc-hero {
  position: relative;
  overflow: hidden;
  padding: 0;
}

.sc-hero-in {
  position: absolute;
  inset: 0;
  display: grid;
  place-items: center;
}

.sc-radar {
  position: relative;
  height: min(78%, 560px);
  aspect-ratio: 1;
  width: auto;
  max-width: 100%;
  margin-bottom: 26px;
}

.sc-radar svg {
  display: block;
  width: 100%;
  height: 100%;
}

.sc-sweep {
  position: absolute;
  inset: 6%;
  border-radius: 50%;
  background: conic-gradient(
    from 0deg,
    rgba(34, 211, 238, 0.3) 0deg,
    rgba(34, 211, 238, 0.13) 16deg,
    rgba(34, 211, 238, 0.04) 30deg,
    rgba(34, 211, 238, 0) 42deg,
    transparent 360deg
  );
  animation: sc-spin 5.5s linear infinite;
  mix-blend-mode: screen;
  pointer-events: none;
}

@keyframes sc-spin {
  to {
    transform: rotate(360deg);
  }
}

.sc-scan {
  position: absolute;
  left: 0;
  right: 0;
  height: 1px;
  background: linear-gradient(90deg, transparent, rgba(34, 211, 238, 0.55), transparent);
  animation: sc-scan 7s linear infinite;
  pointer-events: none;
}

@keyframes sc-scan {
  0% {
    top: 4%;
    opacity: 0;
  }
  10% {
    opacity: 0.8;
  }
  90% {
    opacity: 0.8;
  }
  100% {
    top: 96%;
    opacity: 0;
  }
}

/* 节点本体只占 8×8，正好落在算出来的坐标上；
   标签用绝对定位挂在点的左/右侧，朝圆心展开，靠边的节点才不会溢出面板。 */
.sc-node {
  position: absolute;
  width: 8px;
  height: 8px;
  transform: translate(-50%, -50%);
  font-size: 10.5px;
  color: #bfe6ff;
}

.sc-node i {
  position: absolute;
  inset: 0;
  border-radius: 50%;
  background: var(--nc, var(--sc-c1));
  box-shadow: 0 0 10px var(--nc, var(--sc-c1));
}

.sc-node i::after {
  content: '';
  position: absolute;
  inset: -5px;
  border-radius: 50%;
  border: 1px solid var(--nc, var(--sc-c1));
  opacity: 0.5;
  animation: sc-ripple 2.4s ease-out infinite;
}

@keyframes sc-ripple {
  0% {
    transform: scale(0.6);
    opacity: 0.7;
  }
  100% {
    transform: scale(1.7);
    opacity: 0;
  }
}

.sc-node span {
  position: absolute;
  top: 50%;
  display: flex;
  align-items: baseline;
  gap: 4px;
  max-width: 148px;
  padding: 3px 8px;
  transform: translateY(-50%);
  background: rgba(5, 18, 34, 0.82);
  border: 1px solid rgba(34, 211, 238, 0.24);
  letter-spacing: 0.02em;
  white-space: nowrap;
}

/* 昵称可以省略，等级和状态必须一直看得见 */
.sc-node span b {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
}

.sc-node span em {
  flex: none;
  font-style: normal;
  color: #7fa8c6;
}

/* 点在左半 → 标签往右；点在右半 → 标签往左 */
.sc-node.is-l span {
  left: 15px;
}
.sc-node.is-r span {
  right: 15px;
}

.sc-node b {
  font-weight: 600;
  color: #eaf8ff;
}

.sc-hud {
  position: absolute;
  font-size: 10px;
  letter-spacing: 0.14em;
  color: rgba(34, 211, 238, 0.55);
  white-space: nowrap;
}

/* 四角留 14px 以上：面板内层在四角有 11px 切角，贴太近会被切掉 */
.sc-hud-tl {
  top: 14px;
  left: 18px;
}
.sc-hud-tr {
  top: 14px;
  right: 18px;
}
.sc-hud-bl {
  bottom: 14px;
  left: 18px;
}
.sc-hud-br {
  bottom: 14px;
  right: 18px;
}

.sc-hero-title {
  position: absolute;
  left: 0;
  right: 0;
  top: 50%;
  transform: translateY(-50%);
  text-align: center;
  pointer-events: none;
  /* 节点标签朝圆心展开，压到中心时数字要浮在上面 */
  z-index: 1;
}

.sc-hero-title .n {
  font-size: 42px;
  font-weight: 700;
  line-height: 1;
  color: #f2fbff;
  text-shadow: 0 0 26px rgba(34, 211, 238, 0.55);
  font-variant-numeric: tabular-nums;
}

.sc-hero-title .l {
  margin-top: 6px;
  font-size: 10px;
  letter-spacing: 0.3em;
  color: var(--sc-t3);
}

/* 两侧刻度导轨，把宽屏留白收进 HUD */
.sc-rail {
  position: absolute;
  top: 12%;
  bottom: 18%;
  width: 7px;
  background-image: repeating-linear-gradient(180deg, rgba(34, 211, 238, 0.45) 0 1px, transparent 1px 12px);
  opacity: 0.5;
}

.sc-rail.l {
  left: 14px;
  border-left: 1px solid rgba(34, 211, 238, 0.18);
}

.sc-rail.r {
  right: 14px;
  border-right: 1px solid rgba(34, 211, 238, 0.18);
  background-position: right top;
}

/* 主视觉底部横向指标条 */
.sc-hero-stats {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 16px;
  display: flex;
  justify-content: center;
}

.sc-hero-stats .st {
  padding: 0 26px;
  text-align: center;
  border-right: 1px solid rgba(34, 211, 238, 0.14);
}

.sc-hero-stats .st:last-child {
  border-right: 0;
}

.sc-hero-stats .k {
  font-size: 9.5px;
  letter-spacing: 0.16em;
  color: var(--sc-t3);
  white-space: nowrap;
}

.sc-hero-stats .v {
  margin-top: 4px;
  font-size: 17px;
  font-weight: 700;
  color: #eaf8ff;
  font-variant-numeric: tabular-nums;
  text-shadow: 0 0 12px rgba(34, 211, 238, 0.35);
  white-space: nowrap;
}

.sc-hero-stats .v small {
  margin-left: 2px;
  font-size: 10px;
  font-weight: 500;
  color: var(--sc-t3);
  text-shadow: none;
}

/* ── 事件流 ───────────────────────────────────── */
.sc-feed {
  flex: 1;
  min-height: 0;
  overflow: hidden;
  display: flex;
  flex-direction: column;
  -webkit-mask-image: linear-gradient(180deg, #000 86%, transparent 100%);
  mask-image: linear-gradient(180deg, #000 86%, transparent 100%);
}

.sc-fi {
  display: flex;
  align-items: baseline;
  gap: 8px;
  padding: 5px 2px;
  border-bottom: 1px dashed rgba(56, 152, 224, 0.12);
  font-size: 11px;
}

.sc-fi:last-child {
  border-bottom: 0;
}

.sc-fi .tm {
  flex: none;
  font-size: 10px;
  color: var(--sc-t3);
  font-variant-numeric: tabular-nums;
}

.sc-fi .tg {
  flex: none;
  padding: 1px 5px;
  font-size: 9px;
  color: var(--sc-c1);
  background: rgba(34, 211, 238, 0.11);
  border: 1px solid rgba(34, 211, 238, 0.24);
}

.sc-fi .tg.t-warn {
  color: var(--sc-warn);
  background: rgba(251, 191, 36, 0.11);
  border-color: rgba(251, 191, 36, 0.26);
}

.sc-fi .tg.t-err {
  color: var(--sc-bad);
  background: rgba(248, 113, 113, 0.11);
  border-color: rgba(248, 113, 113, 0.26);
}

.sc-fi .tg.t-ok {
  color: var(--sc-ok);
  background: rgba(52, 211, 153, 0.11);
  border-color: rgba(52, 211, 153, 0.26);
}

.sc-fi .tx {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--sc-t2);
}

.sc-fi .tx b {
  color: #d5ecff;
  font-weight: 500;
}

/* ── 右栏：收入 ───────────────────────────────── */
.sc-rev {
  display: flex;
  flex-direction: column;
  gap: 9px;
}

.sc-rev-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
}

.sc-rev-row .k {
  font-size: 11px;
  color: var(--sc-t2);
  letter-spacing: 0.05em;
  white-space: nowrap;
}

.sc-rev-row .v {
  font-size: 20px;
  font-weight: 700;
  color: #eef9ff;
  font-variant-numeric: tabular-nums;
  text-shadow: 0 0 14px rgba(34, 211, 238, 0.32);
  white-space: nowrap;
}

.sc-rev-row .v small {
  margin-left: 3px;
  font-size: 11px;
  font-weight: 500;
  color: var(--sc-t3);
  text-shadow: none;
}

.sc-rev-sep {
  height: 1px;
  background: linear-gradient(90deg, transparent, var(--sc-line), transparent);
}

/* ── 排行 ─────────────────────────────────────── */
.sc-rank {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 13px;
  height: 100%;
}

.sc-rk {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 11px;
}

.sc-rk .no {
  width: 16px;
  height: 16px;
  flex: none;
  display: grid;
  place-items: center;
  font-size: 9px;
  font-weight: 700;
  color: var(--sc-c1);
  background: rgba(34, 211, 238, 0.13);
  border: 1px solid rgba(34, 211, 238, 0.28);
}

.sc-rk:nth-child(1) .no {
  color: var(--sc-warn);
  background: rgba(251, 191, 36, 0.14);
  border-color: rgba(251, 191, 36, 0.32);
}

.sc-rk .nm {
  width: 86px;
  flex: none;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--sc-t2);
}

.sc-rk .br {
  flex: 1;
  min-width: 0;
  height: 5px;
  background: rgba(56, 152, 224, 0.13);
  overflow: hidden;
}

.sc-rk .br i {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, rgba(59, 130, 246, 0.9), var(--sc-c1));
  box-shadow: 0 0 8px rgba(34, 211, 238, 0.55);
}

.sc-rk .vl {
  width: 30px;
  flex: none;
  text-align: right;
  color: #dcefff;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

.sc-rk.dim {
  opacity: 0.38;
}

.sc-rk.dim .no {
  color: var(--sc-t3);
  background: rgba(56, 152, 224, 0.08);
  border-color: rgba(56, 152, 224, 0.18);
}

.sc-rank-ft {
  padding-top: 10px;
  display: flex;
  justify-content: space-between;
  gap: 10px;
  border-top: 1px dashed rgba(56, 152, 224, 0.16);
  font-size: 10px;
  color: var(--sc-t3);
  white-space: nowrap;
}

.sc-rank-ft b {
  color: #dcefff;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}

/* ══════════════════════════════════════════════════════════
   紧凑模式：矮屏 / 窄屏。1366×768、1280×720 都落在这里。
   ══════════════════════════════════════════════════════════ */
@media (max-height: 870px), (max-width: 1180px) {
  .sc-page {
    padding: 8px;
  }
  .sc {
    padding: 8px 10px 10px;
    gap: 8px;
  }
  .sc-top {
    height: 46px;
  }
  .sc-top-c h1 {
    font-size: 22px;
    letter-spacing: 0.16em;
  }
  .sc-wing {
    width: 110px;
  }
  .sc-wing::before {
    width: 84px;
  }
  .sc-top-l,
  .sc-top-r {
    min-width: 240px;
    font-size: 11.5px;
  }
  .sc-top-time {
    font-size: 13px;
  }
  .sc-pill {
    padding: 4px 9px;
    font-size: 10.5px;
  }
  .sc-act {
    width: 24px;
    height: 24px;
    font-size: 12px;
  }

  .sc-grid {
    gap: 8px;
    grid-template-columns: 258px minmax(0, 1fr) 276px;
  }
  .sc-col {
    gap: 8px;
  }

  .sc-ph {
    padding: 6px 10px 5px;
    gap: 7px;
  }
  .sc-ph h2 {
    font-size: 11.5px;
    letter-spacing: 0.08em;
  }
  .sc-ph-ico {
    width: 12px;
    height: 12px;
  }
  .sc-pb {
    padding: 7px 10px;
  }
  .sc-pb.is-tight {
    padding: 4px 10px;
  }

  .sc-mini {
    gap: 6px;
  }
  .sc-mini-c {
    padding: 7px 8px;
  }
  .sc-mini-c .k {
    font-size: 9.5px;
  }
  .sc-mini-c .v {
    font-size: 18px;
    margin-top: 4px;
  }
  .sc-mini-c .v small {
    font-size: 10px;
  }

  .sc-ring {
    width: 84px;
    height: 84px;
  }
  .sc-ring-c b {
    font-size: 17px;
  }
  .sc-ring-c span {
    font-size: 8px;
  }
  .sc-ring-wrap {
    gap: 10px;
  }
  .sc-ring-side {
    gap: 6px;
  }
  .sc-ring-side .row {
    font-size: 10px;
  }

  .sc-bar-row + .sc-bar-row {
    margin-top: 6px;
  }
  .sc-bar-hd {
    font-size: 10px;
  }
  .sc-bar-nt {
    font-size: 9px;
    margin-top: 3px;
  }

  .sc-acc-row {
    padding: 6px 0;
    gap: 7px;
  }
  .sc-av {
    width: 22px;
    height: 22px;
    font-size: 10px;
  }
  .sc-acc-nm {
    font-size: 10.5px;
  }
  .sc-acc-sub {
    font-size: 9px;
    margin-top: 2px;
    gap: 6px;
  }
  .sc-acc-lv {
    font-size: 9px;
  }
  .sc-acc-ft {
    margin-top: 6px;
    padding-top: 5px;
    font-size: 9px;
  }

  .sc-radar {
    height: min(74%, 440px);
    margin-bottom: 22px;
  }
  .sc-hero-title .n {
    font-size: 34px;
  }
  .sc-hero-title .l {
    font-size: 9px;
  }
  .sc-hero-stats {
    bottom: 12px;
  }
  .sc-hero-stats .st {
    padding: 0 18px;
  }
  .sc-hero-stats .v {
    font-size: 15px;
  }
  .sc-node {
    font-size: 9.5px;
  }
  .sc-node span {
    max-width: 112px;
  }
  .sc-hud {
    font-size: 9px;
  }

  .sc-panel.is-feed {
    height: 152px;
  }
  .sc-fi {
    padding: 4px 2px;
    font-size: 10.5px;
  }

  .sc-rev {
    gap: 7px;
  }
  .sc-rev-row .v {
    font-size: 17px;
  }
  .sc-rev-row .k {
    font-size: 10px;
  }

  .sc-rank {
    gap: 7px;
  }
  .sc-rk {
    font-size: 10.5px;
  }
  .sc-rk .nm {
    width: 74px;
  }
  .sc-rank-ft {
    padding-top: 6px;
    font-size: 9.5px;
  }
}

/* 720p 这一档最紧，右栏四块要再让出 10px 才塞得下 */
@media (max-height: 760px) {
  .sc-ph {
    padding: 5px 10px 4px;
  }
  .sc-pb {
    padding: 6px 10px;
  }
  .sc-pb.is-tight {
    padding: 4px 10px;
  }
  .sc-bar-row + .sc-bar-row {
    margin-top: 5px;
  }
  .sc-rank {
    gap: 6px;
  }
  .sc-rank-ft {
    padding-top: 5px;
  }
  .sc-rev {
    gap: 6px;
  }
  .sc-mini-c .v {
    font-size: 17px;
  }
  .sc-hero-stats .v {
    font-size: 14px;
  }
  .sc-node {
    font-size: 9px;
    max-width: 150px;
  }
}

/* 再矮一档（768p 笔记本去掉浏览器工具栏后大约就是这个高度）：
   进度条下面的小字注释放不下，先让位给主体数据 */
@media (max-height: 730px) {
  .sc-bar-nt {
    display: none;
  }
  .sc-bar-hd {
    font-size: 10.5px;
  }
  .sc-bar-row + .sc-bar-row {
    margin-top: 9px;
  }
}

/* 再窄一档：三栏开始挤压，收窄固定列 */
@media (max-width: 1180px) {
  .sc-grid {
    grid-template-columns: 240px minmax(0, 1fr) 256px;
  }
  .sc-top-c h1 {
    font-size: 20px;
    letter-spacing: 0.12em;
  }
  .sc-wing {
    width: 70px;
  }
  .sc-wing::before {
    width: 52px;
  }
  .sc-rk .nm {
    width: 64px;
  }
}

/* 极窄屏：退回单列 + 页面滚动，大屏本来就是横向设备，这里只保证不炸 */
@media (max-width: 980px) {
  .sc {
    flex: 0 0 auto;
    height: auto;
  }

  .sc-grid {
    grid-template-columns: 1fr;
  }

  .sc-panel.is-feed {
    height: 200px;
  }
  .sc-radar {
    height: 320px;
  }
  .sc-hero {
    min-height: 360px;
  }
  .sc-top-l,
  .sc-top-r {
    min-width: 0;
  }
  .sc-wing {
    display: none;
  }
  .sc-top-c h1 {
    font-size: 18px;
    letter-spacing: 0.06em;
  }
  .sc-top-time {
    font-size: 11.5px;
  }
}

@media (max-width: 720px) {
  .sc-top {
    height: auto;
    flex-wrap: wrap;
    gap: 6px;
    padding-bottom: 6px;
  }
  .sc-top-l,
  .sc-top-r {
    width: 100%;
    justify-content: space-between;
    min-width: 0;
  }
  .sc-top-c {
    order: -1;
    width: 100%;
  }
  .sc-top-c h1 {
    font-size: 16px;
  }
  .sc-hero {
    min-height: 300px;
  }
  .sc-radar {
    height: 260px;
  }
  .sc-node {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .sc-sweep,
  .sc-scan,
  .sc-node i::after,
  .sc-pill b {
    animation: none !important;
  }
}
</style>
