/**
 * 微信 iLink 机器人通道：账号发现 + 文本发送 + 渠道注册表条目。
 *
 * 机器人身份沿用 @xmanrui/dsh-im（若已安装）写入本机的同一份账号数据：
 *   ~/.dsh/integrations/dsh-weixin/config.json                 账号（botId / baseUrl / tokenRef）
 *   ~/.dsh/.credentials.yaml                                   refs.<tokenRef> = Bot Token
 *   ~/.dsh/integrations/dsh-weixin/accounts/<botId>/state.json 最近收件人 + context_token
 *
 * 本模块不依赖 dsh-im 的 cordis 服务，直接按 iLink 协议发消息；没装 dsh-im
 * 或机器人未绑定时，send 会抛出可读的错误而不是静默失败。
 */
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { randomBytes, randomUUID } from 'node:crypto'

export const CHANNEL = 'weixin'
export const REGISTRY_KEY = '__dshChannelNotify'

const ILINK_APP_ID = 'bot'
const ILINK_CLIENT_VERSION = String((2 << 16) | (4 << 8) | 6) // 132102
const PROTOCOL_VERSION = '2.4.6'
const BOT_AGENT = 'DeepSeekHarness/dsh-wechat'

export function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

function readJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

/** 极简 YAML：只解析 .credentials.yaml 的顶层 refs 映射。 */
function readCredentialRefs() {
  const file = join(dshHome(), '.credentials.yaml')
  if (!existsSync(file)) return {}
  const refs = {}
  let inRefs = false
  for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (/^refs:\s*$/.test(raw)) {
      inRefs = true
      continue
    }
    if (/^\S/.test(raw)) {
      inRefs = false
      continue
    }
    if (!inRefs) continue
    const m = /^\s{2}([A-Za-z0-9_]+):\s*(.*)$/.exec(raw)
    if (m) refs[m[1]] = m[2].trim().replace(/^["']|["']$/g, '')
  }
  return refs
}

/** 读取机器人账号；未配置返回 null。 */
export function loadAccount() {
  const file = join(dshHome(), 'integrations', 'dsh-weixin', 'config.json')
  if (!existsSync(file)) return null
  let config
  try {
    config = readJson(file)
  } catch {
    return null
  }
  const account = Array.isArray(config?.accounts) ? config.accounts[0] : null
  if (!account?.botId) return null
  const token = readCredentialRefs()[account.tokenRef]
  if (!token) return null
  return { ...account, token }
}

export function loadState(botId) {
  const dir = join(dshHome(), 'integrations', 'dsh-weixin', 'accounts')
  const own = join(dir, botId, 'state.json')
  if (existsSync(own)) {
    try {
      return readJson(own)
    } catch {
      /* 继续按目录扫描 */
    }
  }
  if (!existsSync(dir)) return {}
  try {
    let newest = null
    for (const entry of readdirSync(dir)) {
      const file = join(dir, entry, 'state.json')
      if (!existsSync(file) || statSync(file).size === 0) continue
      const mtime = statSync(file).mtimeMs
      if (!newest || mtime > newest.mtime) newest = { file, mtime }
    }
    return newest ? readJson(newest.file) : {}
  } catch {
    return {}
  }
}

/** 最近一次收发对应的微信用户（主动发送默认目标）。 */
export function recentRecipient(account, state) {
  const recent = state?.recentOutboundMessages
  if (Array.isArray(recent) && recent.length > 0) {
    const id = recent.at(-1)?.toUserId
    if (typeof id === 'string' && id) return id
  }
  const users = state?.contextTokens?.users
  if (users && typeof users === 'object') {
    const first = Object.keys(users)[0]
    if (first) return first
  }
  return account?.ownerUserId ?? null
}

function contextTokenFor(state, userId) {
  return state?.contextTokens?.users?.[userId]?.token ?? null
}

function authHeaders(token) {
  return {
    'iLink-App-Id': ILINK_APP_ID,
    'iLink-App-ClientVersion': ILINK_CLIENT_VERSION,
    'content-type': 'application/json',
    AuthorizationType: 'ilink_bot_token',
    'X-WECHAT-UIN': Buffer.from(String(randomBytes(4).readUInt32BE(0)), 'utf8').toString('base64'),
    Authorization: `Bearer ${token}`,
  }
}

/**
 * 发一条微信文本（iLink `POST /ilink/bot/sendmessage`）。
 * @param {string} text
 * @param {{ toUserId?: string }} [options]
 * @returns {Promise<{ toUserId: string, clientId: string }>}
 */
export async function sendWeixinText(text, options = {}) {
  const content = String(text ?? '').trim()
  if (!content) throw new Error('微信发送内容为空')
  const account = loadAccount()
  if (!account) throw new Error('微信机器人未配置：缺少 dsh-weixin/config.json 或对应的 Bot Token')
  const state = loadState(account.botId)
  const toUserId = options.toUserId || recentRecipient(account, state)
  if (!toUserId) throw new Error('没有可用的微信发送目标：机器人尚未收到过任何消息')
  const contextToken = contextTokenFor(state, toUserId)
  const baseUrl = String(account.baseUrl || 'https://ilinkai.weixin.qq.com/').replace(/\/?$/, '/')
  const clientId = `dsh-wechat-${randomUUID()}`
  const response = await fetch(new URL('ilink/bot/sendmessage', baseUrl), {
    method: 'POST',
    headers: authHeaders(account.token),
    body: JSON.stringify({
      msg: {
        from_user_id: '',
        to_user_id: toUserId,
        client_id: clientId,
        message_type: 2,
        message_state: 2,
        item_list: [{ type: 1, text_item: { text: content } }],
        ...(contextToken ? { context_token: contextToken } : {}),
      },
      base_info: { channel_version: PROTOCOL_VERSION, bot_agent: BOT_AGENT },
    }),
  })
  const raw = await response.text()
  if (!response.ok) throw new Error(`微信服务返回 HTTP ${response.status}：${raw.slice(0, 200)}`)
  let parsed = null
  try {
    parsed = JSON.parse(raw)
  } catch {
    /* 平台偶尔返回空体或非 JSON，按成功处理 */
  }
  const code = parsed?.ret ?? parsed?.errcode
  if (code !== undefined && code !== 0) {
    const message = parsed?.errmsg ?? parsed?.err_msg ?? ''
    throw new Error(`微信拒绝发送：ret=${code}${message ? ` (${message})` : ''}`)
  }
  return { toUserId, clientId }
}

/** 微信私聊里绑定过的 Session ID 集合（用于判断「当前是不是微信会话」）。 */
export function wechatSessionIds() {
  const account = loadAccount()
  if (!account) return new Set()
  const sessions = loadState(account.botId)?.sessions
  if (!sessions || typeof sessions !== 'object') return new Set()
  return new Set(Object.values(sessions).filter((v) => typeof v === 'string' && v))
}

/** 渠道诊断信息。 */
export function channelStatus() {
  const account = loadAccount()
  if (!account) return { ok: false, reason: 'no-account' }
  const state = loadState(account.botId)
  const toUserId = recentRecipient(account, state)
  return {
    ok: Boolean(toUserId),
    botId: account.botId,
    baseUrl: account.baseUrl,
    recentTarget: toUserId,
    hasContextToken: Boolean(contextTokenFor(state, toUserId)),
  }
}

/**
 * 构造 dsh-memory-evolve 风格的消息渠道条目
 * （entry.send / entry.sendMedia / entry.recentChat / entry.status）。
 * 返回值必须带 ok: true，否则调用方的 sendOne 会判为失败。
 */
export function createChannelEntry() {
  return {
    async send(target, text) {
      const result = await sendWeixinText(text, { toUserId: target?.id || undefined })
      return { ok: true, messageId: result.clientId, target: `p2p:${result.toUserId}` }
    },

    async sendMedia(target, media) {
      if (!media || typeof media !== 'object') throw new Error('微信发送参数无效')
      if (media.kind === 'text' || (media.content && media.kind !== 'image' && media.kind !== 'file')) {
        const result = await sendWeixinText(media.content, { toUserId: target?.id || undefined })
        return { ok: true, messageId: result.clientId, target: `p2p:${result.toUserId}` }
      }
      const kind = media.kind === 'image' ? '图片' : '文件'
      throw new Error(
        `微信渠道暂不支持主动发送${kind}：iLink 需要 CDN 分片上传与 AES-ECB 加密，尚未实现；文本发送可用`,
      )
    },

    recentChat() {
      const account = loadAccount()
      if (!account) return null
      const toUserId = recentRecipient(account, loadState(account.botId))
      return toUserId ? { kind: 'p2p', id: toUserId } : null
    },

    status() {
      return channelStatus()
    },
  }
}

/**
 * 把微信登记进全局渠道注册表（幂等：已有其它实现时让位）。
 * 注册后 de_channel_send / de_notify（dsh-memory-evolve）即可直接发微信。
 * @returns {boolean} 是否发生了登记
 */
export function installChannel(logger = console) {
  const registry = globalThis[REGISTRY_KEY] ?? {}
  globalThis[REGISTRY_KEY] = registry
  if (registry[CHANNEL] && registry[CHANNEL].__dshWechat !== true) {
    logger.info?.('[dsh-wechat] 已有其它 weixin 渠道实现，跳过登记')
    return false
  }
  const entry = createChannelEntry()
  entry.__dshWechat = true
  registry[CHANNEL] = entry
  return true
}

/** 撤销本插件登记的渠道（热卸载用）。 */
export function uninstallChannel() {
  const registry = globalThis[REGISTRY_KEY]
  if (registry?.[CHANNEL]?.__dshWechat === true) delete registry[CHANNEL]
}
