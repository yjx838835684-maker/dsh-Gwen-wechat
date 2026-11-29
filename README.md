# dsh-Gwen-wechat · Gwen 定制的微信助手

把 DeepSeek Harness 完整接入微信：**扫码绑定 → 收发消息 → 多工作区会话 → 会话切换 → 主动推送 → 每条回复带用量页脚**，全部打包成一个插件。

> 本包派生自 [`@xmanrui/dsh-im`](https://github.com/xmanrui/dsh-im) 5.10.0 的完整 IM 宿主（MIT），保留其全部渠道与微信通道能力，并在其上做了**连续消息合并**、**会话切换**等体验改进，以及**主动推送**与**用量页脚**两项新增。原版与原作者信息见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。

## 一、原有能力（继承自 dsh-im）

- **微信机器人扫码绑定**：设置 → IM 机器人 → 新建微信机器人，扫码即接入；支持多个机器人并存。
- **完整对话**：私聊/群聊收发文本，图片、文件、引用回复；消息按会话绑定到 DSH Session。
- **斜杠命令**：`/help`、`/status`、`/new`、`/compact`、`/clear`、`/sessionlist`、`/workspace`、`/workspacelist`、`/stop`、`/batch` … `/send` 等。
- **多工作区**：一个机器人可在不同工作区之间切换，会话在桌面端可见。
- **主动投递**：`POST /api/dsh-im/delivery/messages`（同 Host 插件亦可 `ctx.dshIm.send()`），把消息主动推到指定目标。
- **会话双向同步**：微信里聊的内容与电脑端 Session 是同一个会话。
- 同一宿主还带飞书 / 企业微信 / 钉钉 / QQ / Telegram / WhatsApp / Slack / Discord / Matrix / 邮件等渠道（本包一并保留，未做删减）。

## 二、本地改良

### 1. 连续消息自动合并

以前第一条消息一到就立刻开跑，后面几条变成排队/纠偏。现在同一次任务里连发的多条**纯文字**会先攒进静默窗口，静默后合并成一条 prompt 提交，**只起一次任务**。

- 只合并纯文字；图片、文件、引用回复、`/` 开头的命令、裸关键词（如「切换」）不合并，并会先提交已攒内容
- `/stop`、`/cancel` 会丢弃尚未提交的内容
- 合并期间微信显示「对方正在输入…」，不额外刷屏

### 2. 微信里切换会话

```
切换                  → 列出所有工作区里未归档的会话（最近活跃在前）
/switch               → 同上
/switch 3             → 直接切到第 3 个
/switch session-xxx   → 按 Session ID 绑定
/switch 取消          → 放弃
新会话 / /new         → 开新会话（清掉绑定）
```

- 按 **Session ID** 绑定，所以**跨工作区也能切**
- 已归档会话、子代理会话不列出；当前会话带「（当前）」
- 列表有效期默认 10 分钟，回复数字即切
- 「切换」「新会话」这类词仅在**整条消息就是关键词**时当命令

### 3. 参数（`~/.dsh/integrations/dsh-weixin/behavior.json`）

| 字段 | 默认 | 含义 |
| --- | --- | --- |
| `mergeWindowMs` | 3000 | 静默窗口毫秒；`0` 关闭合并 |
| `mergeMaxWaitMs` | 20000 | 一次连续输入最多攒多久 |
| `switchPickerLimit` | 10 | 切换列表最多显示多少个（3–20） |
| `switchPickerTtlMs` | 600000 | 列表「回复数字」有效期 |

改完在「设置 → IM 机器人 → 微信机器人 → 重新连接」点一下即可生效，不需要重启整个应用。

## 三、本包新增

### 1. `wechat_send` 工具

主动给微信推一条文本（定时任务跑完、后台任务完成、你不在电脑前时喊你）：

```json
{ "content": "构建完成，可以看了" }
```

### 2. `wechat_usage` 工具 + 微信回复用量页脚

在**微信会话**里，每条回复的最后一行自动带一行用量：

```
¥0.123 · 上下文 8.4% · 完全权限 · 标准模式
```

- `¥0.123`：本会话累计消耗，按 DeepSeek 官方 CNY 峰谷价折算（缓存命中 0.02/0.04、未命中 1/2、输出 4/8 元每百万 token；高峰 = 北京时间工作日 9–12、14–18）
- `上下文 8.4%`：已用上下文 ÷ 模型窗口
- `完全权限`：权限档位（`danger-full-access` / `workspace-write` / `read-only` / `auto`）
- `标准模式`：智能体预设（`standard` / `ptc` / `minimal` / `cordis`）

Web 界面里的会话不会带这一行。页脚数据取自 DSH 自己的会话投影缓存，不是估算。

### 3. 渠道注册表登记

把微信登记进 `globalThis.__dshChannelNotify.weixin`，装了 [`dsh-memory-evolve`](https://github.com/yjx838835684-maker/dsh-memory-evolve) 时，它的 `de_channel_send` / `de_notify` 可直接发微信。

## 安装

```sh
dsh plugin --profile <你的 profile> add github:yjx838835684-maker/dsh-Gwen-wechat
```

重启 DSH 生效。

> ⚠️ **不要与原版 `@xmanrui/dsh-im` 同时安装**——两者都会连同一个微信机器人，重复回复。迁移时先 `dsh plugin remove @xmanrui/dsh-im`。

## Gwen 定制补充

### 出站文本整形

发送前对 markdown 做轻量降级：标题变【标题】、去掉加粗/斜体/行内代码标记、代码块去围栏并缩进、链接保留为「文字（url）」。**markdown 表格原样保留**（微信客户端可正常渲染）。

`~/.dsh/integrations/dsh-weixin/behavior.json` 里加 `"plainText": false` 可以关闭。

### 提醒命令

```
/提醒 30分钟后 喝水
/提醒 2小时后 看邮件
/提醒 明天9点 交水电费
/提醒 明天 9:30 交费
/提醒 21:00 吃药
/提醒 列表
/提醒 取消 2
```

不带斜杠的「提醒 …」同样可用（仅当整条消息以「提醒」开头且后面能解析出时间）。到点由插件主动推送微信；提醒存在 `~/.dsh/integrations/dsh-weixin/reminders.json`，重启后依然有效，错过的提醒会在启动后补发。

## 卸载

```sh
dsh plugin --profile <你的 profile> remove dsh-Gwen-wechat
```

## 致谢与许可

- 上游：[`@xmanrui/dsh-im`](https://github.com/xmanrui/dsh-im)（MIT），本包的 IM 宿主与微信通道代码来自该项目的 5.10.0 版本
- 本包：MIT，见 [LICENSE](./LICENSE)；第三方组件声明见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)
