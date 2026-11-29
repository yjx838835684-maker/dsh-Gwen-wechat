# dsh-Gwen-wechat · Gwen 定制的微信助手

把 DeepSeek Harness 完整接入微信：**扫码绑定 → 收发消息 → 多工作区会话 → 会话切换 → 提醒 → 主动推送 → 每条回复带用量页脚**，全部打包成一个插件。

> 本包派生自 [`@xmanrui/dsh-im`](https://github.com/xmanrui/dsh-im) 5.10.0 的 IM 宿主（MIT）。在此基础上做了三件事：**只保留微信渠道**、修掉连续消息合并把「文字 + 图片」拆成两轮的问题、新增提醒命令 / 主动推送 / 用量页脚等能力。原版与原作者信息见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。

## 一、微信接入

- **扫码绑定**：设置 → **Gwen机器人** → 新建微信机器人，扫码即接入
- **完整对话**：私聊收发文本、图片、文件；消息按会话绑定到 DSH Session
- **斜杠命令**：`/help`、`/status`、`/new`、`/compact`、`/clear`、`/sessionlist`、`/workspace`、`/workspacelist`、`/stop`、`/batch` … `/send` 等
- **多工作区**：机器人可在不同工作区之间切换，会话在桌面端可见
- **会话双向同步**：微信里聊的内容与电脑端是同一个 Session
- **主动投递 API**：`POST /api/dsh-gwen-wechat/delivery/messages`（body：`{ botId, targetId, text }`）
- **只保留微信**：飞书 / 企业微信 / 钉钉 / QQ / Telegram / WhatsApp / Slack / Discord / Matrix / 邮件的接入**已移除**（宿主不再注册这些渠道，前端也不再显示它们的标签）

## 二、连续消息合并

以前第一条消息一到就立刻开跑，后面几条变成排队/纠偏。现在连发的多条纯文字会先攒进静默窗口，静默后合并成一条 prompt 提交，**只起一次任务**。

- **文字 + 图片不再拆两轮**：攒着文字时如果紧跟着发来图片/文件，会把待提交的文字并进这条附件消息、**一次性提交**，而不是先把文字单独提交出去
- `/` 开头的命令、裸关键词（如「切换」）不参与合并，并会先把已攒内容提交出去
- `/stop`、`/cancel` 会丢弃尚未提交的内容
- 合并期间微信显示「对方正在输入…」，不额外刷屏

## 三、会话切换

```
切换                  → 列出所有工作区里未归档的会话（最近活跃在前）
/switch               → 同上
/switch 3             → 直接切到第 3 个
/switch session-xxx   → 按 Session ID 绑定
/switch 取消          → 放弃
新会话 / /new         → 开新会话（清掉绑定）
```

- 按 **Session ID** 绑定，**跨工作区也能切**
- 已归档会话、子代理会话不列出；当前会话带「（当前）」
- 列表有效期默认 10 分钟，回复数字即切
- 「切换」「新会话」这类词仅在**整条消息就是关键词**时当命令

## 四、提醒命令

```
/提醒 30分钟后 喝水
/提醒 2小时后 看邮件
/提醒 明天9点 交水电费
/提醒 明天 9:30 交费
/提醒 21:00 吃药
/提醒 列表
/提醒 取消 2
```

- 不带斜杠的「提醒 …」同样可用（仅当整条消息以「提醒」开头且后面能解析出时间；`提醒我一下那个 bug` 仍是普通提问）
- 到点由插件**主动推送**，不依赖模型在线
- **按到点时间精确排程**（不是固定间隔轮询），新建/取消提醒会立即重排
- 存在 `~/.dsh/integrations/dsh-weixin/reminders.json`，重启后依然有效；重启期间错过的提醒会在启动后补发

## 五、工具与页脚

### `wechat_send`

主动给微信推一条文本（定时任务跑完、后台任务完成、你不在电脑前时喊你）：

```json
{ "content": "构建完成，可以看了" }
```

### `wechat_usage` + 用量页脚

在**微信会话**里，每条回复的最后一行带一行用量：

```
¥0.123 · 上下文 8.4% · 完全权限 · 标准模式
```

- `¥0.123`：本会话累计消耗，按 DeepSeek 官方 CNY 峰谷价折算（缓存命中 0.02/0.04、未命中 1/2、输出 4/8 元每百万 token；高峰 = 北京时间工作日 9–12、14–18）
- `上下文 8.4%`：已用上下文 ÷ 模型窗口
- `完全权限`：权限档位（`danger-full-access` / `workspace-write` / `read-only` / `auto`）
- `标准模式`：智能体预设（`standard` / `ptc` / `minimal` / `cordis`）

返回值保证是**无损 JSON**：窗口大小还没落盘时直接省略 `contextPct`、页脚显示 `上下文 -%`，不会把 `NaN` 塞进工具结果（DSH 会因此拒收整条结果，报 `value is not lossless JSON`，页脚反而丢失；v1.0.1 已修）。

Web 界面里的会话不会带这一行。页脚数据取自 DSH 的会话投影缓存，不是估算。

### `dsh_restart`

一句话让插件重启 DSH（关掉再自动打开，约 40 秒恢复），不用跑到电脑前。

- 用 Windows **计划任务**执行：重启程序不在 DSH 的进程 Job 里，不会被「关应用」一起杀掉
- 重启前后各发一条微信通知（正在重启 / 已重启完成）
- 失败自动重试一次，仍失败会微信告警

### 渠道注册表登记

把微信登记进 `globalThis.__dshChannelNotify.weixin`，装了 [`dsh-memory-evolve`](https://github.com/yjx838835684-maker/dsh-memory-evolve) 时，它的 `de_channel_send` / `de_notify` 可直接发微信。

## 六、微信回复风格

插件会向**绑定在微信上的会话**注入一条写作指令（其它会话不注入）：

- 默认 8 行内讲完：先结论、最多 5 条要点，不写流程流水账与客套话
- **该长就长**：需要完整命令、多步操作步骤或方案对比时写全；判断标准是「用户照这条能不能直接做完」，不是行数
- 绝不省略：结论本身、数字/金额/时间/路径/命令/错误码、需要用户确认的选项、失败与风险提示

## 七、出站文本整形
发送前对 markdown 做轻量降级：标题变【标题】、去掉加粗/斜体/行内代码标记、代码块去围栏并缩进、链接保留为「文字（url）」。**markdown 表格原样保留**（微信客户端可正常渲染）。

`~/.dsh/integrations/dsh-weixin/behavior.json` 里加 `"plainText": false` 可以关闭。

## 八、参数（`~/.dsh/integrations/dsh-weixin/behavior.json`）

| 字段 | 默认 | 含义 |
| --- | --- | --- |
| `mergeWindowMs` | 3000 | 静默窗口毫秒；`0` 关闭合并 |
| `mergeMaxWaitMs` | 20000 | 一次连续输入最多攒多久 |
| `switchPickerLimit` | 10 | 切换列表最多显示多少个（3–20） |
| `switchPickerTtlMs` | 600000 | 列表「回复数字」有效期 |
| `plainText` | true | 是否对出站文本做整形 |

改完在「设置 → Gwen机器人 → 重新连接」点一下即可生效，不需要重启整个应用。

## 九、限制

- **主动推送只支持文本**：`wechat_send` 与 `de_channel_send` 发图片/文件需要 iLink 的 CDN 分片上传 + AES-ECB 加密，尚未实现。**对话内回传文件/图片是通的**（让模型把文件交出来，宿主会投递到这条微信会话）。
- 主动发送依赖微信下发的 `context_token`；长时间不收发消息后可能失效，让机器人收到一条新消息即可恢复。
- 页脚数据来自本机会话投影缓存，刚开的会话在第一次落盘前显示 `¥- · 上下文 -%`（页脚照常贴出，不会整行丢失）。

## 更新日志

### 1.0.1

- **修**：`wechat_usage` 在会话刚开、投影里 `contextWindow` 还是 `0` 时把 `contextPct` 算成 `NaN`，返回值不是无损 JSON，被 DSH 安检整条拒收（`tool "wechat_usage" returned invalid output: value is not lossless JSON`），回复末尾的用量页脚缺失。现在未知值用 `null` / 省略字段表示，页脚显示 `上下文 -%`。
- **修**：`computeFooter` 的 `cost` / `contextPct` 不再可能返回 `NaN`；工具层只透传 `Number.isFinite` 的数值字段，并对计算异常做回退（`¥- · 上下文 -% · 权限未知 · 模式未知`）。
- **加**：`_usage-lossless-test.mjs` 回归测试（正常 / 窗口=0 / 无 contextPressure / 投影缺失 / JSON 损坏 / 路径注入 / 无 exec 共 7 个场景，附带与 DSH 同款的无损 JSON 断言）。

## 安装

```sh
dsh plugin --profile <你的 profile> add github:yjx838835684-maker/dsh-Gwen-wechat
```

重启 DSH 生效。

> ⚠️ **不要与原版 `@xmanrui/dsh-im` 同时安装**——两者都会连同一个微信机器人，重复回复。迁移时先 `dsh plugin remove @xmanrui/dsh-im`。

## 卸载

```sh
dsh plugin --profile <你的 profile> remove dsh-Gwen-wechat
```

## 致谢与许可

- 上游：[`@xmanrui/dsh-im`](https://github.com/xmanrui/dsh-im)（MIT），本包的 IM 宿主与微信通道代码来自该项目的 5.10.0 版本
- 本包：MIT，见 [LICENSE](./LICENSE)；第三方组件声明见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)
