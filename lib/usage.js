/**
 * 用量页脚：把「本会话花了多少钱 + 上下文用了多少 + 当前权限模式 + 运行模式」
 * 压成一行，附在微信回复的最后。
 *
 * 数据来源是 DSH 自己写盘会话投影缓存：
 *   ~/.dsh/storages/session_projcache/sessions/<sessionId>.json
 * 其中的 tokenUsage / contextPressure / permissions / agentPreset 各行。
 *
 * 计价用 DeepSeek 官方 CNY 峰谷价（元 / 百万 token）：
 *   deepseek-flash  缓存命中 0.02 / 0.04，未命中 1 / 2，输出 4 / 8   [空闲, 高峰]
 *   高峰 = 北京时间周一至周五（非法定节假日）9:00-12:00、14:00-18:00
 */
import { readFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { dshHome } from './weixin.js'

const PRICING = {
  'deepseek-flash': { hit: [0.02, 0.04], miss: [1, 2], out: [4, 8] },
  'deepseek-v4-flash': { hit: [0.02, 0.04], miss: [1, 2], out: [4, 8] },
  'deepseek-v4-pro': { hit: [0.15, 0.3], miss: [4.5, 9], out: [13.5, 27] },
}
const DEFAULT_PRICE = PRICING['deepseek-flash']

const PERMISSION_LABELS = {
  'read-only': '只读',
  'workspace-write': '工作区可写',
  'danger-full-access': '完全权限',
  auto: '自动',
}
const PRESET_LABELS = {
  standard: '标准模式',
  ptc: 'PTC 模式',
  minimal: '极简模式',
  cordis: 'Cordis 模式',
}
const HOLIDAY_VALLEY = new Set([
  '2026-01-01', '2026-01-02', '2026-01-03',
  '2026-02-15', '2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19',
  '2026-02-20', '2026-02-21', '2026-02-22', '2026-02-23',
  '2026-04-04', '2026-04-05', '2026-04-06',
  '2026-05-01', '2026-05-02', '2026-05-03', '2026-05-04', '2026-05-05',
  '2026-06-19', '2026-06-20', '2026-06-21',
  '2026-09-25', '2026-09-26', '2026-09-27',
  '2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04',
  '2026-10-05', '2026-10-06', '2026-10-07',
])

function beijingParts(now = new Date()) {
  const t = new Date(now.getTime() + 8 * 3600 * 1000)
  const y = t.getUTCFullYear()
  const m = String(t.getUTCMonth() + 1).padStart(2, '0')
  const d = String(t.getUTCDate()).padStart(2, '0')
  return { date: `${y}-${m}-${d}`, hour: t.getUTCHours(), weekday: t.getUTCDay() }
}

/** 是否高峰时段（周一至周五、非法定节假日、9-12 / 14-18，北京时间）。 */
export function isPeak(now = new Date()) {
  const { date, hour, weekday } = beijingParts(now)
  if (weekday === 0 || weekday === 6) return false
  if (HOLIDAY_VALLEY.has(date)) return false
  return (hour >= 9 && hour < 12) || (hour >= 14 && hour < 18)
}

function priceFor(model) {
  const m = String(model || '').toLowerCase()
  for (const [key, value] of Object.entries(PRICING)) {
    if (m.includes(key)) return value
  }
  return DEFAULT_PRICE
}

function readProjection(sessionId) {
  if (!sessionId || /[\\/:*?"<>|]/.test(sessionId)) return null
  const file = join(dshHome(), 'storages', 'session_projcache', 'sessions', `${sessionId}.json`)
  if (!existsSync(file)) return null
  try {
    return JSON.parse(readFileSync(file, 'utf8'))?.record?.rows ?? null
  } catch {
    return null
  }
}

function formatCost(cost) {
  if (!Number.isFinite(cost)) return '¥-'
  if (cost >= 1) return `¥${cost.toFixed(2)}`
  if (cost >= 0.01) return `¥${cost.toFixed(3)}`
  return `¥${cost.toFixed(4)}`
}

/**
 * 计算某个会话的用量页脚。
 * 返回值里的 cost / contextPct 用 `null` 表示未知（而不是 NaN），保证下游能安全序列化。
 * @param {string} sessionId
 * @returns {{ line: string, cost: number | null, contextPct: number | null, permission: string, preset: string } | null}
 */
export function computeFooter(sessionId) {
  const rows = readProjection(sessionId)
  if (!rows) return null

  const totals = rows?.tokenUsage?.val?.totals ?? {}
  const model =
    rows?.modelSelection?.val?.lastUsed?.model ?? rows?.modelSelection?.val?.model ?? 'deepseek-flash'
  const price = priceFor(model)
  const idx = isPeak() ? 1 : 0
  const miss = Number(totals.uncachedInputTokens) || 0
  const out = Number(totals.outputTokens) || 0
  const hit = Number(totals.cacheReadTokens) || 0
  const write = Number(totals.cacheWriteTokens) || 0
  const cost = (miss / 1e6) * price.miss[idx] + (out / 1e6) * price.out[idx] +
    (hit / 1e6) * price.hit[idx] + (write / 1e6) * price.miss[idx]

  const pressure = rows?.contextPressure?.val ?? {}
  // 与 DSH 界面同口径：优先用 pressureTokens（含为下一次请求预留的占用），
  // 旧投影没有该字段时退回 surfaceTokens。
  const surface = Number(pressure.pressureTokens) || Number(pressure.surfaceTokens) || 0
  const window = Number(pressure.contextWindow) || 0
  // 注意：contextWindow 缺失/为 0（会话刚开始、投影还没写入窗口大小时）时绝不能返回
  // NaN —— DSH 对工具返回值做「无损 JSON」安检，NaN/Infinity/undefined 会让整条
  // 工具结果被拒（"value is not lossless JSON"），页脚就此丢失。用 null 表示未知。
  const contextPct = window > 0 && Number.isFinite(surface) ? (surface / window) * 100 : null

  const permissionRaw = rows?.permissions?.val?.preset ?? rows?.permissions?.val?.sandbox ?? ''
  const permission = String(PERMISSION_LABELS[permissionRaw] ?? (permissionRaw || '权限未知'))
  const presetRaw = rows?.agentPreset?.val ?? ''
  const preset = String(PRESET_LABELS[presetRaw] ?? (presetRaw ? `${presetRaw} 模式` : '模式未知'))
  const planActive = rows?.plan?.val?.active === true

  const pctText = Number.isFinite(contextPct) ? contextPct.toFixed(1) : '-'
  const line = `${formatCost(cost)} · 上下文 ${pctText}% · ${permission} · ${preset}${planActive ? ' · 计划中' : ''}`
  return {
    line,
    cost: Number.isFinite(cost) ? cost : null,
    contextPct,
    permission,
    preset,
  }
}
