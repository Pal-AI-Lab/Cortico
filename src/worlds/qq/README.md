<!-- Owner: src/worlds/qq/definition.ts, src/worlds/qq/engine-child.ts, src/worlds/qq/driver.ts, src/worlds/qq/normalize.ts, src/worlds/qq/world.ts -->

# worlds/qq

QQ 群聊与私聊接入。World 作为客户端连接一个 OneBot v11 协议端的正向 WebSocket,只处理
`worlds.qq.groups` / `worlds.qq.privates` 里启用的会话;发言经过起草-确认门。

## 协议端

任何 OneBot v11 实现都可以接,推荐 [NapCat](https://github.com/NapNeko/NapCatQQ)。
SnowLuma 的仓库已于 2026-11 下架,不再推荐;已经装好的仍按 OneBot v11 照常连接。换协议端只改
WebUI「接入门」里的 WS 地址与 token,保存后这个 World 重启。

协议端要保持运行、登录 QQ,并开着正向 WebSocket 服务端。正向 WS 的默认地址
`ws://127.0.0.1:3001` 与 `worlds.qq.wsUrl` 的默认值相同;协议端没起来或 QQ 没登录时,World 按退避重连,
不用重启 Cortico。

## 依赖的动作与事件

OneBot v11 标准动作:`get_login_info`、`get_group_info`、`get_group_member_info`、`get_msg`、
`get_forward_msg`、`send_group_msg`、`send_private_msg`。

标准之外的字段,协议端不给时按下列方式降级:

| 字段 | 缺失时 |
|---|---|
| 通知 `group_msg_emoji_like` | 不产生表情回应事件 |
| `notify/poke` 的 `raw_info` | 动作文案退回「戳了戳」 |

## 分享卡片

JSON 分享卡片的来源名、内容标题和目标链接写入消息正文。直接消息、引用取回与合并转发使用相同解析规则。

| 卡片字段 | 小程序 `meta.detail_1` | 普通分享 `meta.news` |
|---|---|---|
| 来源名 | `title` | `tag` |
| 内容标题 | `desc` | `title` |
| 目标链接 | `qqdocurl` | `jumpUrl` |

缺失字段不补全；内容标题缺失时保留 `prompt`。只有 `prompt` 的卡片沿用 `[分享:<prompt>]`，
分享字段与 `prompt` 均缺失时显示 `[json]`。目标链接只收单个 http(s) 网址，其余当作缺失。
来源名与内容标题照卡片 JSON 原文写入，World 不核实。封面按图片配置与辅助视觉配置处理。

## 语音转写

监听会话里收到的语音,正文占位为 `[语音,正在转写中...]`,World 随后用原 `message_id` 调协议端的
转写扩展动作,不阻塞后续消息。占位这条不单独唤醒;结果另发一条 `qq.transcript` 事件,行首是原消息号,
带原会话、发言人和 `[QQ语音转写]` 标记,照常合批唤醒。没转写成的说明同样唤醒。占位随下一次唤醒投递:
转写完成前有别的消息唤醒时随那一批,否则与转写结果同批。

| 协议端 | 动作 |
|---|---|
| NapCat、SnowLuma | `fetch_ptt_text({ message_id })` → `{ text }` |
| LLOneBot | `voice_msg_to_text({ message_id })` → `{ text }` |

先试 `fetch_ptt_text`,协议端回 retcode 1404(动作不存在)才换 `voice_msg_to_text`;探明可用的
动作在本次连接内沿用,重连后重新探明。两个都回 1404 时发一条不可用说明,此后本次连接里的语音
占位为 `[语音,协议端不提供转写]`,不再请求。

协议端回了其他失败或转写为空时,用同一动作名退避重取(1s 起每次翻倍),从第一次请求起满 30s
仍没有文本就停;超时和断线不重取。没转写成的各发一条 `[系统] #<message_id> 的语音没能转写:<原因>`。
单次调用时限 40s:协议端等转写结果最长 30s,再加一次普通动作调用的时限 10s。

语音以 `base64://` 的 `record` 段发出,转成 QQ 语音格式由协议端负责。

## 引擎子进程

`QQWorld` 跑在引擎子进程里(入口 `engine-child.ts`),主进程里是它的 `ContextEngineProxy`
(见 [src/world-engine/README.md](../../world-engine/README.md))。OneBot 连接、起草-确认门、历史工具和
辅助视觉都在子进程;事件、事件库查询、附件和待投事件经代理走主进程的宿主。

- 主进程另有一个不启动的 `QQWorld`,代理从它读工具表和面板声明;World 未启用时,接入门和名单面板
  由它应答。辅助视觉开着时它也建 `data/vision/`、读一次 `registry.jsonl`;清除缓存只在子进程不在线时
  由它执行,子进程在线时只有子进程写这个目录。
- 灯、徽标和辅助视觉缓存的占用,是子进程每秒上报一次的状态。
- 主模型收不收图,读的是主进程推来的快照,换模型后最多晚一秒。
