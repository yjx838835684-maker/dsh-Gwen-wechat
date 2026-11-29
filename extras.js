/**
 * dsh-wechat/extras —— 在完整 IM 宿主（lib/index.js）之上叠加的能力：
 *
 *  ① 渠道登记：把微信的主动发送能力登记进全局渠道注册表
 *     `globalThis.__dshChannelNotify.weixin`，让 dsh-memory-evolve 的
 *     de_channel_send / de_notify 也能直接发微信。
 *  ② 工具：`wechat_send`（主动推一条文本）、`wechat_usage`（取当前会话用量页脚）、
 *     `dsh_restart`（一键自重启动，用 Windows 计划任务执行，进程不会随应用被杀）。
 *  ③ 页脚：在微信会话里注入格式要求，回复最后一行追加一行用量：
 *     `¥0.123 · 上下文 8.4% · 完全权限 · 标准模式`。
 *
 * 账号数据与主包共用（~/.dsh/integrations/dsh-weixin/** + .credentials.yaml）。
 */
import { execFile } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  installChannel,
  uninstallChannel,
  channelStatus,
  sendWeixinText,
  wechatSessionIds,
  loadAccount,
  loadState,
  recentRecipient,
} from './lib/weixin.js'
import { computeFooter } from './lib/usage.js'

export const name = 'dsh-wechat-extras'
export const inject = ['tools', 'systemPrompt']

const FOOTER_EXAMPLE = '¥0.123 · 上下文 8.4% · 完全权限 · 标准模式'
/** 没有会话投影时的兜底页脚（也是本工具的最后一道防线）。 */
const FOOTER_UNKNOWN = '¥- · 上下文 -% · 权限未知 · 模式未知'

function sessionIdOf(exec) {
  return exec?.agent?.session?.id ?? exec?.session?.id ?? null
}

function wechatSendTool() {
  return {
    name: 'wechat_send',
    description:
      '主动给你的微信发一条文本（DSH→微信单向推送）。用于定时任务结束、后台任务完成、或你不在电脑前时喊你。' +
      '内容为纯文本；缺省目标=微信机器人最近交互的那个人。发送失败会抛出具体原因（机器人未配置/未连接/平台拒绝）。',
    parameters: {
      type: 'object',
      properties: {
        content: { type: 'string', description: '要发送的文本正文' },
      },
      required: ['content'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean', description: '是否发送成功' },
          toUserId: { type: 'string', description: '接收方微信用户标识' },
          messageId: { type: 'string', description: '本条消息的 client_id' },
        },
        required: ['ok', 'toUserId', 'messageId'],
      },
      render(_args, value) {
        return [{ type: 'text', text: `微信已发送 → ${value?.toUserId ?? ''}` }]
      },
    },
    async execute(args) {
      const result = await sendWeixinText(String(args?.content ?? ''))
      return { ok: true, toUserId: result.toUserId, messageId: result.clientId }
    },
  }
}

function wechatUsageTool() {
  return {
    name: 'wechat_usage',
    description:
      '取当前会话的用量页脚：`¥消耗 · 上下文 N% · 权限模式 · 运行模式`。' +
      '在微信会话里回复用户时，把它返回的 line 原样作为回复的最后一行。',
    parameters: { type: 'object', properties: {}, required: [] },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          line: { type: 'string', description: '整行页脚文本' },
          cost: { type: 'number', description: '本会话累计消耗（人民币元）' },
          contextPct: { type: 'number', description: '上下文占用百分比' },
          permission: { type: 'string', description: '权限模式中文名' },
          preset: { type: 'string', description: '运行模式中文名' },
        },
        required: ['line'],
      },
      render(_args, value) {
        return [{ type: 'text', text: value?.line ?? '暂无用量数据' }]
      },
    },
    execute(args, exec) {
      // 只返回「无损 JSON」：绝不让 NaN / Infinity / undefined 漏出去。
      // DSH 会校验工具返回值，含这类值会让整条结果被拒（"value is not lossless JSON"），
      // 页脚反而丢失；宁可少字段，也不返回脏值。
      let footer = null
      try {
        footer = computeFooter(sessionIdOf(exec))
      } catch (error) {
        console.error('[dsh-wechat] 计算用量页脚失败（回退为未知）：', error?.message ?? error)
      }
      if (!footer) return { line: FOOTER_UNKNOWN }
      const value = {
        line: String(footer.line ?? FOOTER_UNKNOWN),
        permission: String(footer.permission ?? '权限未知'),
        preset: String(footer.preset ?? '模式未知'),
      }
      if (Number.isFinite(footer.cost)) value.cost = Number(footer.cost.toFixed(6))
      if (Number.isFinite(footer.contextPct)) value.contextPct = Number(footer.contextPct.toFixed(1))
      return value
    },
  }
}

/* ───────────────────────── 一键自重启动 ───────────────────────── */

const RESTART_TASK = 'DSH-Restart'
const DEFAULT_APP_PATH = 'C:\\Deepseek\\DeepSeek Harness.exe'

function runCommand(command, argv, timeout = 30_000) {
  return new Promise((resolve) => {
    execFile(command, argv, { windowsHide: true, timeout }, (error, stdout, stderr) => {
      resolve({ ok: !error, stdout: String(stdout ?? ''), stderr: String(stderr ?? error?.message ?? '') })
    })
  })
}

/** PS 单引号字符串转义 */
function psQuote(value) {
  return String(value ?? '').replace(/'/g, "''")
}

/**
 * 生成重启脚本（Windows PowerShell）。
 * 关键点：脚本由计划任务拉起，不在 DSH 的 Job 里，所以杀掉应用不会连它一起杀。
 */
export function buildRestartScript({
  appPath = DEFAULT_APP_PATH,
  baseUrl,
  token,
  toUserId,
  contextToken,
  delaySeconds = 5,
} = {}) {
  return [
    '# 由 dsh-Gwen-wechat 生成：关闭并重新启动 DSH，前后各发一条微信通知。',
    "$ErrorActionPreference = 'SilentlyContinue'",
    `$app = '${psQuote(appPath)}'`,
    `$toUser = '${psQuote(toUserId)}'`,
    `$token = '${psQuote(token)}'`,
    `$baseUrl = '${psQuote(baseUrl)}'`,
    `$ctxToken = '${psQuote(contextToken)}'`,
    `$delay = ${Math.max(0, Number(delaySeconds) || 0)}`,
    '',
    'function Send-WeChat([string]$text) {',
    '  $body = @{',
    "    msg = @{ from_user_id = ''; to_user_id = $toUser; client_id = ('dsh-restart-' + [guid]::NewGuid().ToString()); message_type = 2; message_state = 2; item_list = @(@{ type = 1; text_item = @{ text = $text } }); context_token = $ctxToken }",
    "    base_info = @{ channel_version = '2.4.6'; bot_agent = 'dsh-restart' }",
    '  } | ConvertTo-Json -Depth 8 -Compress',
    '  $payload = [Text.Encoding]::UTF8.GetBytes($body)',
    '  $headers = @{',
    "    'iLink-App-Id' = 'bot'",
    "    'iLink-App-ClientVersion' = '132102'",
    "    AuthorizationType = 'ilink_bot_token'",
    "    'X-WECHAT-UIN' = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes((Get-Random -Minimum 1000 -Maximum 9999).ToString()))",
    "    Authorization = ('Bearer ' + $token)",
    '  }',
    "  Invoke-RestMethod -Uri ($baseUrl + 'ilink/bot/sendmessage') -Method POST -Headers $headers -ContentType 'application/json; charset=utf-8' -Body $payload | Out-Null",
    '}',
    '',
    'function Finish([string]$text) {',
    '  Send-WeChat $text',
    "  schtasks /delete /tn 'DSH-Restart' /f | Out-Null",
    '  exit 0',
    '}',
    '',
    'Start-Sleep -Seconds $delay',
    "Send-WeChat '正在重启 DSH，约 40 秒后恢复…'",
    "Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue | Stop-Process -Force",
    'Start-Sleep -Seconds 2',
    'Start-Process -FilePath $app',
    'for ($i = 0; $i -lt 30; $i++) {',
    '  Start-Sleep -Seconds 2',
    "  if (Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue) { Finish 'DSH 已重启完成' }",
    '}',
    'Start-Process -FilePath $app',
    'for ($i = 0; $i -lt 15; $i++) {',
    '  Start-Sleep -Seconds 2',
    "  if (Get-Process -Name 'DeepSeek Harness' -ErrorAction SilentlyContinue) { Finish 'DSH 已重启完成（重试后）' }",
    '}',
    "Send-WeChat 'DSH 重启失败，请手动打开应用'",
  ].join('\r\n')
}

/**
 * 排一次重启：写临时 PS 脚本 + 建一次性计划任务（下一分钟触发）。
 * @returns {Promise<{ scheduledAt: string, file: string, taskName: string }>}
 */
export async function scheduleRestart({ delaySeconds = 5, appPath = DEFAULT_APP_PATH } = {}) {
  if (process.platform !== 'win32') throw new Error('自重启动目前只支持 Windows')
  const account = loadAccount()
  if (!account) throw new Error('微信机器人未配置，重启后无法通知你')
  const state = loadState(account.botId)
  const toUserId = recentRecipient(account, state)
  const contextToken = state?.contextTokens?.users?.[toUserId]?.token ?? ''

  const script = buildRestartScript({
    appPath,
    baseUrl: account.baseUrl,
    token: account.token,
    toUserId,
    contextToken,
    delaySeconds,
  })
  const file = join(tmpdir(), `dsh-restart-${Date.now()}.ps1`)
  // PowerShell 5.1 需要 BOM 才能把中文按 UTF-8 读对
  await writeFile(file, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(script, 'utf8')]))

  // 触发时间先放到 24 小时后（防止任务残留被误触发），真正执行靠 /run 立即启动：
  // 由计划任务服务拉起，进程不在 DSH 的 Job 里，杀应用杀不到它。
  const later = new Date(Date.now() + 24 * 3600 * 1000)
  const hhmm = `${String(later.getHours()).padStart(2, '0')}:${String(later.getMinutes()).padStart(2, '0')}`
  const action = `powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "${file}"`

  await runCommand('schtasks', ['/delete', '/tn', RESTART_TASK, '/f'])
  const created = await runCommand('schtasks', ['/create', '/tn', RESTART_TASK, '/tr', action, '/sc', 'once', '/st', hhmm, '/f'])
  if (!created.ok) throw new Error(`创建计划任务失败：${created.stderr || created.stdout}`)
  const ran = await runCommand('schtasks', ['/run', '/tn', RESTART_TASK])
  if (!ran.ok) throw new Error(`启动计划任务失败：${ran.stderr || ran.stdout}`)
  return { scheduledAt: '立即', file, taskName: RESTART_TASK }
}

function restartTool() {
  return {
    name: 'dsh_restart',
    description:
      '重启 DSH 应用（关闭后自动重新打开，约 40 秒恢复）。用 Windows 计划任务执行，不受“子进程随应用被杀”影响；' +
      '重启前后各给用户微信发一条通知。**只在用户明确要求重启时使用**。',
    parameters: {
      type: 'object',
      properties: {
        delaySeconds: { type: 'integer', minimum: 0, maximum: 120, description: '延迟秒数，默认 5（留时间让当前回复发出去）' },
      },
      required: [],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          scheduledAt: { type: 'string', description: '计划触发时间 HH:mm' },
          taskName: { type: 'string' },
        },
        required: ['ok', 'scheduledAt', 'taskName'],
      },
      render(_args, value) {
        return [{ type: 'text', text: `已触发：${value?.scheduledAt ?? '?'} 重启 DSH（任务 ${value?.taskName ?? ''}）` }]
      },
    },
    async execute(args) {
      const info = await scheduleRestart({ delaySeconds: Number(args?.delaySeconds ?? 5) })
      return { ok: true, scheduledAt: info.scheduledAt, taskName: info.taskName }
    },
  }
}

/** 只有绑定在微信私聊上的会话才注入页脚指令，其它会话返回空串。 */
function footerInstructionText(context) {
  const sessionId = context?.agent?.session?.id ?? null
  if (!sessionId) return ''
  const bound = wechatSessionIds()
  if (bound.size === 0 || !bound.has(sessionId)) return ''
  return [
    '这是微信会话（用户在手机屏幕上看你的回复）。',
    '',
    '【写短，但别硬短】',
    '- 默认 8 行以内讲完：先结论，再给最多 5 条要点。',
    '- 不写过程流水账（"我先…然后…"）、不写客套话、不复述用户的话。',
    '- 表格最多 4 行 3 列；代码块只留关键几行，其余写「细节在电脑上看」。',
    '- **该长就长**：需要给完整命令/代码、多步操作步骤、方案对比、或用户照着要做完一件事时，写全写清楚，不要为了压行数把操作步骤砍掉。判断标准是「用户照这条能不能直接做完」，不是行数。',
    '',
    '【不许省略】写短不等于漏信息，以下必须保留：',
    '- 结论/答案本身；',
    '- 关键数字、金额、时间、文件路径、命令、错误码；',
    '- 需要用户做的选择或确认（明确列出）；',
    '- 失败、风险、限制的提示。',
    '',
    '【硬性格式】每次回复的最后一行必须原样追加 `wechat_usage` 工具返回的 line，形如：',
    FOOTER_EXAMPLE,
    '规则：',
    '1. 本轮结束前调用一次 `wechat_usage`，用它的最新返回值；不要自己估算金额或百分比。',
    '2. 该行不在代码块里、不加粗、不解释、后面不跟别的内容。',
    '3. 如果 `wechat_usage` 返回 `¥- · 上下文 -% ...`，说明当前会话还没有投影数据，照样原样贴。',
  ].join('\n')
}

export function apply(ctx) {
  try {
    const installed = installChannel(console)
    console.info(`[dsh-wechat] ${installed ? '已登记' : '跳过'} weixin 渠道：${JSON.stringify(channelStatus())}`)
    ctx.on?.('dispose', () => {
      try {
        uninstallChannel()
      } catch {
        /* 卸载期忽略 */
      }
    })
  } catch (error) {
    console.error('[dsh-wechat] 渠道登记失败（不影响其它功能）：', error?.message ?? error)
  }

  try {
    ctx.effect(() => ctx.tools.register(wechatSendTool()), 'dsh-wechat: wechat_send')
    ctx.effect(() => ctx.tools.register(wechatUsageTool()), 'dsh-wechat: wechat_usage')
    ctx.effect(() => ctx.tools.register(restartTool()), 'dsh-wechat: dsh_restart')
  } catch (error) {
    console.error('[dsh-wechat] 工具注册失败：', error?.message ?? error)
  }

  try {
    ctx.effect(
      () =>
        ctx.systemPrompt.context({
          name: 'dsh-wechat:usage-footer',
          order: 810,
          text: footerInstructionText,
        }),
      'dsh-wechat: usage footer instruction',
    )
  } catch (error) {
    if (error instanceof Error && error.message.includes('already registered')) {
      console.warn('[dsh-wechat] usage-footer 已注册，跳过（幂等保护）')
    } else {
      console.error('[dsh-wechat] 页脚指令注册失败：', error?.message ?? error)
    }
  }
}

export default { name, apply }
