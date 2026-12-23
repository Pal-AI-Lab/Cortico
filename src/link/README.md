Owner: `src/link/`

# src/link

Cortico Link:World 的本体在 Core 之外的进程里跑,经一条带版本的连接接到 Core。那个进程可以是 Core 起的子进程,可以在
另一台电脑上由 Hub 起,也可以是手机 App 自己。1.0 之前版本号带 `-preview.N`,两边一样才能连。

## 文件

| 文件 | 内容 | 能进网页 |
|---|---|---|
| `protocol.ts` | 帧、方法和声明的类型,各项期限 | 是 |
| `peer.ts` | 连接的一端:编解码、请求与回执、心跳 | 是 |
| `declare.ts` | 从 `WorldDefinition` 和一个没启动的实例整理出声明 | 是 |
| `body.ts` | `runLinkBody`:本体一侧。造 World、给它 `WorldHost`、断线重连、补发 | 是 |
| `transport-ws.ts` | 经全局的 `WebSocket` 连到 Core | 是 |
| `transport-node.ts` | Core 收下的 WebSocket;父子进程的 IPC 通道 | |
| `linked-world.ts` | Core 一侧:照声明做出 `WorldDefinition`,把调用转给本体 | |
| `host.ts` | Core 一侧的入口:握手、存声明和面板产物、管设备 | |
| `pairing.ts` | 配对码与设备的 token | |
| `process.ts`、`child.ts`、`package.ts` | 起本体的子进程、子进程的入口、读包 | |
| `discovery.ts` | 局域网广播与发现(mDNS) | |
| `hub.ts`、`hub-server.ts`、`hub-cli.ts` | 在没有 Core 的机器上装包、接 World;本机控制接口;`pnpm hub` | |
| `hub-extensions.ts` | 控制接口的 `/api/extensions*`:两台机器上的扩展合成一份,App 的扩展页指到这里 | |
| `strings.ts` | 回执、灯和拒绝理由的文字 | |

标「能进网页」的文件不得引用 Node 的模块,`tests/link/browser-bundle.test.ts` 按浏览器平台打包来守。

## 三种接法

| 本体在哪 | 谁起它 | 传输 |
|---|---|---|
| Core 同机,包装在 Core 的扩展目录里 | `LocalBody`(`process.ts`) | IPC |
| 另一台机器上的 Hub | Hub 在 Core 发 `wake` 时起子进程 | WebSocket,子进程自己连 |
| App 自己就是本体 | App | WebSocket,App 调 `runLinkBody` |

三种在 Core 这边都是同一个 `LinkedWorld`。

## Core 一侧的规矩

- Core 不加载 World 的代码。工具表、页面、配置组、提示词模板照声明来;灯、徽标、存储占用由本体变了就报;环境提示词变量、
  动态选项、面板调用经连接去问。
- 配置和密钥存在 Core,启动本体时整份发过去,之后每秒比对一次,变了就发;工具调用、面板调用和读环境提示词之前也先比对。
- 断开之后 World 仍挂着:工具留在前缀里,在等的调用和之后的调用回失败回执,环境提示词变量用上次的值。断开满 5 秒报 Persona 一次
  `disconnected`,连回来报 `reconnected` 并带补发和丢掉的条数。
- 本体推的事件带序号,Core 按「这次运行的 id + 序号」去重;重连后补发的事件不打断 bot,`preempt` 与 `interrupt` 降成 `flush`。
- 本体读得到的事件只有自己来源的。
- World 没启用时用它的面板或动态选项,会临时起本体而不启动 World,最后一次用过之后 5 分钟收掉。
- Core 关机只断开别处的本体,不让它们停;它们自己等 Core 回来。
- World 的 id 仍然唯一:已经在 Core 本机或另一台设备上的,后来的握手被拒。

## 磁盘

`<dataDir>/link/`:`core.json`(这份部署的 id)、`hubs.json`(配对过的设备,token 只存哈希)、`worlds/`(别处的 World 的声明)、
`assets/`(面板产物与图标,按内容命名)、`prompts/`(声明带来的提示词模板)。第一次有本体连上来或配对时才建。
Core 本机的包,声明按包名和版本存在扩展目录的 `.link/`;按本机路径装的包不存,每次启动重新取。

Hub 的目录(缺省 `<仓库>/hub/`):`extensions/`、`data/`(给 World 的 `dataDir`)、`hub.json`(Core 的地址与 token)、
`control.json`(正在跑的 Hub 的控制端口与 token)。

## 安全

- 本机端口照旧放行本机来的请求;远程端口(`link.port`)除了 `/api/link/info` 和 `/api/link/pair` 都要 token,反向代理和 Tailscale 指到它。
- 本机端口上设了访问密码时，挂 World 同样要凭据:登录态，或启动器交给宿主的 token。
- Hub 按广播跟到新地址之前先让对面证明自己存着这台设备 token 的哈希。
- 握手认出对方之前只收短的文本帧，同时在握手的连接有上限;声明里拿去当文件名的 id 和哈希先验格式。
- 配对码 6 位数字,10 分钟,用一次作废,错 5 次作废,错一次之后 1 秒内不受理。
- token 等于这份部署的完全控制权:能改配置、装扩展。框架不管加密,明文连接上 token 和 World 的密钥看得到。
- Hub 的控制接口只听回环地址,每个请求都要带 token。
