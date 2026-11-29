/**
 * dsh-wechat/extras —— 在完整 IM 宿主（lib/index.js）之上叠加的三件事：
 *
 *  ① 渠道登记：把微信的主动发送能力登记进全局渠道注册表
 *     `globalThis.__dshChannelNotify.weixin`，让 dsh-memory-evolve 的
 *     de_channel_send / de_notify 也能直接发微信。
 *  ② 工具：`wechat_send`（主动推一条文本）、`wechat_usage`（取当前会话用量页脚）。
 *  ③ 页脚：在微信会话里注入格式要求，回复最后一行追加一行用量：
 *     `¥0.123 · 上下文 8.4% · 完全权限 · 标准模式`。
 *
 * 账号数据与主包共用（~/.dsh/integrations/dsh-weixin/** + .credentials.yaml）。
 */
import { installChannel, uninstallChannel, channelStatus, sendWeixinText, wechatSessionIds } from './lib/weixin.js'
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
