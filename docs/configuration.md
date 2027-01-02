<!-- Owner: src/deploy.ts, src/core/config.ts, src/core/config-schema.ts -->

# 配置

部署配置按以下顺序深合并,后者覆盖前者,数组整体替换:

1. `CORE_DEFAULTS`(`src/core/config.ts`)、bot 包的 `defaults()`,以及本机每个 World 实现的默认段
   (仓内目录加扩展;Persona 声明过的 `enabled: true`,其余 false);
2. 包里的 `bots/<名>/worlds/<id>/config.json`,只覆盖那个 World 的段;
3. 部署根 `providers/<端点名>/config.json` 汇成 `providers` 表;部署 `config.json` 里写的
   `providers` 段被丢弃;
4. 部署 `config.json`。

后三层的 JSON 按 BOM 解码:UTF-8、带 BOM 的 UTF-8 与 UTF-16 LE 都读得出来。

运行时各模块共享合并后的配置对象。WebUI 热改先修改对象,再写回部署 `config.json`。
写回时先读取原文件并生成临时文件,再将原文件改名为备份、临时文件改名为配置文件;
替换失败则恢复备份。原文件解析失败时拒绝写回。

## 顶层键

| 键 | 默认 | 含义 |
|---|---|---|
| `displayName` | `Cortico Bot` | WebUI 标题与控制台消息的 bot 名称 |
| `timezone` | 本机时区 | 时间戳与时刻表用的时区(IANA 名,如 `Asia/Shanghai`) |
| `providers` | 空表 | 共享端点配置,从部署根 `providers/` 读取(见 [providers.md](providers.md)) |
| `activeProvider` | 空字符串 | 当前端点 |
| `cancelRetryWaitOnProviderSwitch` | `true` | `activeProvider` 换成另一个端点时,主 session 正在等待重试的模型请求结束等待,这一批改用新端点重新请求(见 [providers.md](providers.md) 的「传输」) |
| `web.port` | `7777` | WebUI 端口;三个参考 bot 各自改成 7777 / 7788 / 7789 |
| `web.host` | `127.0.0.1` | WebUI 监听地址;`0.0.0.0` 或 `::` 监听所有网卡。`--host=` 覆盖本次运行 |
| `web.allowedHosts` | `[]` | 回环名与监听地址之外还接受的 Host 名(域名、反向代理对外的名字),可带端口;作 Origin 时同样放行 |
| `web.password` | 空 | WebUI 访问密码;空时不要求登录。密钥 `CORTICO_WEB_PASSWORD` 非空时优先。不进 WebUI 的配置表单(见 [webui.md](webui.md)) |
| `link.enabled`、`link.port`、`link.host` | `false`、`17790`、`0.0.0.0` | 给别的设备用的端口(见 [webui.md](webui.md)「从别的设备连」);开关在 WebUI 的「其他设备」页 |
| `web.theme` | `mint` | WebUI 默认配色方案 id(`mint` / `navigator` / `crab-daisy`);外观页选过一次之后以 `theme.json` 为准 |
| `paths.memory`、`paths.data` | `memory`、`data` | Memory 与运行数据目录,相对部署目录 |
| `batching` | `quietGapMs 2500`、`minBatchAgeMs 0`、`maxBatchAgeMs 15000`、`maxBatchSize 100` | 事件合批投递 |
| `logging` | `file debug`、`stdout info`、`areas ''` | 日志门槛与按区域覆盖,热改 |
| `worlds.<id>` | 各 World 自定 | `enabled` 控制是否启用;其余字段由 World 定义 |
| `language` | 系统区域 | WebUI 默认语言,World 给模型看的文字也按它选;取 `src/core/language.ts` 的 `LANGUAGES` 之一(`zh` 为简体中文),热改,浏览器里可以另选(见 [webui.md](webui.md)) |

`language` 与环境变量 `CORTICO_LANGUAGE` 须与 `LANGUAGES` 中的代码完全一致(区分大小写,如 `pt-BR`、`zh-Hant`),
其他值当作未设置:`language` 落到 `CORTICO_LANGUAGE`,再落到系统区域。

Persona 自己的段(如 CortiV 的 `context.maxTokens`、`context.firstTurn`、`rounds`、`cognition`、`tick`)由各 bot 的
`index.ts` 定义。

## 声明配置项

每个可调项在所属模块的 `ConfigGroup` 中声明为 JSON Schema 属性,键使用点分路径。
WebUI 按 schema 渲染表单。owner 是 `core`、`persona`、`world:<id>` 或 `provider:<kind>`。
支持的类型:integer、number、boolean、string(可 enum)、二元数组;其余降级为只读。`description` 里的换行分成几行显示。`default` 是未设置时实际生效的取值,前端用它显示没设过的项,不写进配置。扩展键:

| 键 | 作用 |
|---|---|
| `x-hot` | `false`:改动要等所属实例重新构造才生效,前端标「重启生效」。省略或 `true`:读取方每次现读,保存后立即生效。Core 组每一项都是热改;World 的读法见 [worlds.md](worlds.md) |
| `x-scale`、`x-suffix` | 显示倍率与单位 |
| `x-options` | 下拉项 |
| `x-labels` | `enum`、`x-multiple` 或 `x-suggestions` 各个值的显示名,如 `{ dark: '深色' }`;存的仍是值 |
| `x-multiple` | `{ values, max? }`:从 `values` 里选多个,最多 `max` 个。类型是 string,存成逗号分隔的值;不同时写 `enum` |
| `x-suggestions` | 候选值列表:能选,也能填列表以外的。类型是 string,不校验取值;不同时写 `enum` |
| `x-section` | 组内小标题,相邻的同名项归在一起;没有小标题的项排在组的最前面 |
| `x-path` | 用本机路径选择器填 |
| `x-download` | 附下载动作 |
| `x-warning` | `true`:打开或修改后会降低安全性,前端用警示色显示标题 |

`POST /api/config` 按 schema 校验;`values` 的键是组里声明的完整点分路径(如 `worlds.<id>.<key>`),
含未声明的键时回 400、一项都不写。World 段通过 `WorldContext.persist` 写回,
同时更新共享配置对象与 `config.json` 的 `worlds.<id>`。World 的密钥写入部署 `.env` 和进程环境。
provider 组例外:端点值写 `providers/<端点名>/config.json`,`activeProvider` 写部署 `config.json`。

## 包与部署的配置分工

bot 包配置人格身份与演出选项,如 `minecraft.username`、`vtuber.delayedSources`。
部署配置凭证、程序路径、设备与启用状态。同一键同时存在时使用部署值。
