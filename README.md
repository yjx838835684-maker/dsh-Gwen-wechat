# dsh-Gwen-wechat · 微信里的 DSH

把 DeepSeek Harness 接进微信：**扫码绑定 → 手机收发消息（文本/图片/文件）→ 与电脑端共用同一个会话**，并额外带提醒推送、一条命令重启、每条回复带用量页脚。

派生自 [`@xmanrui/dsh-im`](https://github.com/xmanrui/dsh-im) 5.10.0 的 IM 宿主（MIT），在此基础上**只保留微信渠道**并做了若干修复与增强，见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)。

## 功能一览

- **扫码绑定**：设置 → **Gwen机器人** → 新建微信机器人，扫码即接入
- **完整对话**：私聊收发文本、图片、文件；微信会话与电脑端是同一个 DSH Session
- **连续消息合并**：连发几条纯文字只起一次任务；「文字 + 图片」不会拆成两轮
- **跨工作区切换**：按 Session ID 绑定，不同工作区的会话都能切
- **定时提醒**：`/提醒 明天9点 交水电费`，到点插件自己推送，不靠模型在线
- **主动推送**：工具 `wechat_send`，定时任务/后台任务跑完喊你
- **用量页脚**：每条微信回复末尾一行 `¥消耗 · 上下文% · 权限 · 运行模式`
- **一句话重启**：工具 `dsh_restart`，手机上就能让 DSH 重启（计划任务执行，约 40 秒回来）
- **出站整形**：标题/加粗/代码块自动降级成微信好看的样式，表格原样保留
- **只留微信**：飞书 / 企微 / 钉钉 / QQ / Telegram / Slack / Discord / Matrix / 邮件渠道已全部移除

## 安装

```sh
dsh plugin --profile <你的 profile> add https://github.com/yjx838835684-maker/dsh-Gwen-wechat/releases/latest/download/dsh-gwen-wechat-1.1.2.tgz
```

装完重启 DSH，进「设置 → Gwen机器人 → 重新连接」。

> ⚠️ **不要与原版 `@xmanrui/dsh-im` 同时安装**——两个插件会连同一个微信机器人，消息重复回复。先 `dsh plugin remove @xmanrui/dsh-im`。

卸载：`dsh plugin --profile <你的 profile> remove dsh-gwen-wechat`

## 命令

斜杠命令（`/help` 看全部）：

| 命令 | 作用 |
| --- | --- |
| `/help` `/status` `/version` | 帮助 / 连接状态 / 插件版本 |
| `/new` | 开新会话（清掉当前绑定） |
| `/sessionlist` `/workspacelist` `/workspace` | 列会话 / 列工作区 / 切工作区 |
| `/switch` | 列出未归档会话，回数字即切 |
| `/compact` | 压缩当前会话上下文 |
| `/models` `/presetlist` `/permissionlist` | 列模型 / 列预设 / 列权限档位 |
| `/watchlist` | 查看关注列表 |
| `/提醒 30分钟后 喝水` `/提醒 列表` `/提醒 取消 2` | 建 / 查 / 取消提醒 |
| `/stop` | 停止当前任务 |
| `/batch` `/send` `/cancel` | 批量输入（最多 10 条）/ 提交 / 取消 |

**裸关键词**（整条消息只有这几个字时才当命令，日常提问不受影响）：
`切换`、`新会话`、`压缩`、`压缩上下文`、`提醒 …`

## 连续消息合并

以前第一条消息一到就开始跑，后面几条变成纠偏。现在：

- 连发的纯文字先攒进 3 秒静默窗口，静默后合成一条 prompt 提交，**只起一次任务**（最长攒 20 秒）
- 攒文字时紧跟着发来图片/文件，会把文字并进附件、**一次性提交**，不再拆两轮
- `/` 命令和裸关键词不参与合并，并会先把已攒内容交出去
- `/stop`、`/cancel` 丢弃未提交内容
- 合并期间微信显示「对方正在输入…」

## 会话切换

```
切换                  → 列出所有工作区未归档会话（最近活跃在前）
/switch 3             → 切到第 3 个
/switch session-xxx   → 按 Session ID 绑定
新会话 / /new         → 开新会话
```

已归档会话与子代理会话不列出；列表有效期 10 分钟，回复数字即切。

## 提醒

```
/提醒 30分钟后 喝水
/提醒 明天9点 交水电费
/提醒 21:00 吃药
/提醒 列表
/提醒 取消 2
```

- 不带斜杠的「提醒 …」同样可用（以「提醒」开头且能解析出时间；`提醒我一下那个 bug` 仍是普通提问）
- 按到点时间**精确排程**，新建/取消立即重排
- 存 `~/.dsh/integrations/dsh-weixin/reminders.json`，重启后仍在；错过的提醒会在启动后补发

## 工具

### `wechat_send`
主动给微信推一条文本：`{ "content": "构建完成，可以看了" }`
（定时任务结束、后台任务完成、你不在电脑前时用）

### `wechat_usage`
返回本会话的页脚数据：`line` / `cost` / `contextPct` / `permission` / `preset`。

### `dsh_restart`
重启 DSH（约 40 秒回来），**只在用户明确要求时**触发。

- 用 Windows 计划任务执行，重启程序不在 DSH 的进程 Job 里，不会被一起杀掉
- 默认延迟 5 秒（留时间把当前回复发出去），重启前后各发一条微信通知
- 失败自动重试一次，仍失败会微信告警

## 用量页脚

微信会话里每条回复的最后一行：

```
¥0.123 · 上下文 61.2% · 完全权限 · 标准模式
```

- `¥0.123`：本会话累计消耗，按 DeepSeek 官方 CNY 峰谷价折算（缓存命中 0.02/0.04、未命中 1/2、输出 4/8 元每百万 token；高峰 = 北京时间工作日 9–12、14–18）
- `上下文 61.2%`：取自 DSH 会话投影的 `pressureTokens ÷ contextWindow`，**与电脑界面显示的数字一致**
- `完全权限` / `标准模式`：权限档位与 Agent 预设

数据来自本机 `~/.dsh/storages/session_projcache/` 的会话投影，不是估算。窗口大小还没落盘时显示 `¥- · 上下文 -%`（页脚照常输出，不会整行消失）。

## 微信回复风格

插件只对**绑定在微信上的会话**注入一条写作指令（其它会话不注入）：

- 默认 8 行内讲完：先结论、最多 5 条要点，不写流水账与客套话
- **该长就长**：需要完整命令、多步步骤或方案对比时写全，判断标准是「用户照这条能不能做完」
- 绝不省略：结论本身、数字/金额/时间/路径/命令/错误码、需要确认的选项、失败与风险

## 参数

`~/.dsh/integrations/dsh-weixin/behavior.json`：

| 字段 | 默认 | 含义 |
| --- | --- | --- |
| `mergeWindowMs` | 3000 | 静默窗口毫秒，`0` 关闭合并 |
| `mergeMaxWaitMs` | 20000 | 一次连续输入最多攒多久 |
| `switchPickerLimit` | 10 | 切换列表最多显示几个（3–20） |
| `switchPickerTtlMs` | 600000 | 列表「回数字」有效期 |
| `plainText` | true | 是否对出站文本做整形 |

改完在「设置 → Gwen机器人 → 重新连接」点一下生效，不用重启应用。

## 限制

- **主动推送只支持文本**：`wechat_send` 发图片/文件需要 iLink 的 CDN 分片上传 + AES-ECB 加密，尚未实现；**对话内回传图片/文件是通的**（让模型把文件交出来即可）
- 主动发送依赖微信下发的 `context_token`，长时间不收发会失效，让机器人收到一条新消息即恢复
- 只支持 `web` profile（桌面端 / DSH Web）

## 致谢与许可

- 上游：[`@xmanrui/dsh-im`](https://github.com/xmanrui/dsh-im)（MIT），IM 宿主与微信通道代码来自其 5.10.0
- 本包：MIT，见 [LICENSE](./LICENSE)；第三方组件见 [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md)
