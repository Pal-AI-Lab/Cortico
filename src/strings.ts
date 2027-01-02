import { pick, type Language } from './core/language.ts';
import { botText as botZhHant, assemblyText as assemblyZhHant } from './strings.zh-Hant.ts';
import { botText as botJa, assemblyText as assemblyJa } from './strings.ja.ts';
import { botText as botKo, assemblyText as assemblyKo } from './strings.ko.ts';
import { botText as botFr, assemblyText as assemblyFr } from './strings.fr.ts';
import { botText as botDe, assemblyText as assemblyDe } from './strings.de.ts';
import { botText as botEs419, assemblyText as assemblyEs419 } from './strings.es-419.ts';
import { botText as botPtBR, assemblyText as assemblyPtBR } from './strings.pt-BR.ts';
import { botText as botIt, assemblyText as assemblyIt } from './strings.it.ts';
import { botText as botRu, assemblyText as assemblyRu } from './strings.ru.ts';

/** bot.ts 给 WebUI 的回执与说明,按发起请求的界面语言取。 */
const botZh = {
  noFile: '无文件',
  joint: '，',
  storage: {
    events: {
      label: '事件记录（本次运行）',
      note: '以前运行的记录会保留。',
      stat: (n: number) => `${n} 条`,
      cleared: (n: number) => `已清除本次运行的 ${n} 条事件`,
    },
    session: {
      label: '当前对话',
      note: '清空后重新开始对话，记忆和事件记录会保留。正在回复时，等这次回复结束再清空。',
      stat: (n: number, ktok: number) => `${n} 条，约 ${ktok}k token`,
      cleared: '对话已清空，重新开始了',
    },
    runlog: {
      label: '运行日志（本次运行）',
      note: '以前运行的日志会保留。',
      cleared: '运行日志已清空',
    },
    usage: {
      label: '用量记录',
      note: '“用量与成本”会从零重新统计。',
      stat: (n: number) => `${n} 条`,
      cleared: (n: number) => `已清除 ${n} 条用量记录`,
    },
    toolcalls: {
      label: '工具调用记录（本次运行）',
      note: '当前对话里的工具结果会保留。',
      stat: (n: number) => `${n} 条`,
      cleared: '工具调用记录已清空',
    },
    state: {
      label: '运行状态',
      note: '清除人格状态、上次交接时间和模型连续失败的记录。World 的显示和隐藏不变。',
      stat: (n: number, last: string | null) => `人格状态 ${n} 项，${last ? `上次交接 ${last}` : '没有交接过'}`,
      cleared: '运行状态已恢复默认',
    },
    wakes: {
      label: '定时器',
      note: '取消全部定时器，不会另外通知。',
      stat: (n: number) => `${n} 个待触发`,
      cleared: (n: number) => `已取消 ${n} 个定时器`,
    },
    tracker: {
      label: '会话统计',
      note: '用量和缓存命中从零重新统计，正在进行的会话不受影响。',
      stat: (n: number) => `${n} 个会话`,
      cleared: '会话统计已清零',
    },
    pending: {
      label: '待处理事件',
      note: '丢弃还没处理的事件，重启后也不会恢复。事件记录会保留，少数要到处理时才生成内容的事件也会保留。',
      stat: (n: number) => `${n} 条待处理`,
      cleared: (n: number) => `已丢弃 ${n} 条待处理事件`,
    },
    media: {
      label: '附件',
      note: '删除全部图片和音频。对话和事件记录会保留，其中的附件只剩文字说明。',
      stat: (n: number) => `${n} 份`,
      cleared: (n: number) => `已删除 ${n} 份附件`,
    },
  },
  config: {
    unknownGroup: (id: string) => `没有这一组配置：${id}`,
    updated: (title: string, file: string) => `${title}已更新，已写回 ${file}`,
  },
  prompts: {
    unknown: (key: string) => `未知提示词模板：${key}`,
    packageReadOnly: (title: string) => `${title} 是只读的扩展包模板`,
    conflict: (title: string) => `${title} 已在别处被修改，请重新载入后再保存`,
    saved: (title: string) => `已保存 ${title}`,
    savedOverride: (title: string) => `已保存 ${title} 的部署覆盖文件`,
    notEnvPrompt: (title: string) => `${title} 没有可恢复的默认模板`,
    alreadyDefault: (title: string) => `${title} 本来就在用 World 默认`,
    reset: (title: string) => `已删除 ${title} 的部署覆盖文件`,
  },
  visibility: {
    shown: (label: string) => `${label} 对 agent 重新可见。事件投递已恢复；前缀段与工具要等前缀重载才回来。`,
    hidden: (label: string) => `${label} 已对 agent 隐藏。新事件不再唤醒 agent（仍照常落库）；前缀段与工具要等前缀重载才撤下。`,
    prefixReloaded: (kept: number) => `前缀与工具表已重载，保留当前会话的 ${kept} 条既有消息`,
  },
  shutdown: {
    pause: '暂停事件投递',
    extensions: '等待扩展装卸结束',
    worlds: '停止 World',
    core: '停止 Persona',
    modulesTimedOut: 'World 停止超时',
    stepTimedOut: (seconds: number) => `超时（${seconds} 秒）`,
    externalState: (worldId: string) => `${worldId} 外部状态`,
    stopIncomplete: (detail: string) => `World 停止未完成，不能采用外部核验缓存：${detail}`,
    cacheReadFailed: (detail: string) => `读取已缓存的关机验证结果失败：${detail}`,
    manualCheck: '请检查对应外部服务是否已停止。',
    llm: '停止 Provider 实例',
    flush: '保存 Core 状态',
    web: '关闭 WebUI',
    summarySkipped: '本地关机步骤未全部完成',
    summaryComplete: '本地关机步骤全部完成',
    summaryUnverified: (items: string[]) => `本地关机完成，但外部状态未确认结束：${items.join('、')}（需人工确认）`,
  },
  storagePartGone: (world: string, key: string) => `${world} 的存储项 ${key} 在当前实例上不存在`,
  panelNoInvoke: (panel: string) => `没有面板数据面：${panel}`,
  panelNoStream: (panel: string) => `没有流式面：${panel}`,
};
export const botEn: typeof botZh = {
  noFile: 'No file',
  joint: ', ',
  storage: {
    events: {
      label: 'Event records (this run)',
      note: 'Records from earlier runs are kept.',
      stat: (n: number) => `${n} ${n === 1 ? 'record' : 'records'}`,
      cleared: (n: number) => `Cleared ${n} ${n === 1 ? 'event' : 'events'} from this run`,
    },
    session: {
      label: 'Current conversation',
      note: 'Clears the conversation and starts a new one. Memory and event records are kept. If a reply is in progress, this waits until it ends.',
      stat: (n: number, ktok: number) => `${n} ${n === 1 ? 'record' : 'records'}, about ${ktok}k tokens`,
      cleared: 'Conversation cleared and started again',
    },
    runlog: {
      label: 'Run log (this run)',
      note: 'Logs from earlier runs are kept.',
      cleared: 'Run log cleared',
    },
    usage: {
      label: 'Usage records',
      note: '“Usage & cost” starts counting from zero again.',
      stat: (n: number) => `${n} ${n === 1 ? 'record' : 'records'}`,
      cleared: (n: number) => `Cleared ${n} ${n === 1 ? 'usage record' : 'usage records'}`,
    },
    toolcalls: {
      label: 'Tool call records (this run)',
      note: 'Tool results in the current conversation are kept.',
      stat: (n: number) => `${n} ${n === 1 ? 'record' : 'records'}`,
      cleared: 'Tool call records cleared',
    },
    state: {
      label: 'Running state',
      note: 'Clears the persona state, the time of the last handoff and the record of repeated model failures. Which Worlds are shown or hidden stays the same.',
      stat: (n: number, last: string | null) => `${n} ${n === 1 ? 'persona state entry' : 'persona state entries'}, ${last ? `last handoff ${last}` : 'no handoff yet'}`,
      cleared: 'Running state reset to defaults',
    },
    wakes: {
      label: 'Timers',
      note: 'Cancels every timer without a notification.',
      stat: (n: number) => `${n} waiting`,
      cleared: (n: number) => `Cancelled ${n} ${n === 1 ? 'timer' : 'timers'}`,
    },
    tracker: {
      label: 'Session statistics',
      note: 'Usage and cache hits start again from zero. Sessions in progress are not affected.',
      stat: (n: number) => `${n} ${n === 1 ? 'session' : 'sessions'}`,
      cleared: 'Session statistics reset',
    },
    pending: {
      label: 'Waiting events',
      note: 'Discards events that have not been handled yet; a restart does not bring them back. Event records are kept, and so are the few events whose content is only written when they are handled.',
      stat: (n: number) => `${n} waiting`,
      cleared: (n: number) => `Discarded ${n} ${n === 1 ? 'waiting event' : 'waiting events'}`,
    },
    media: {
      label: 'Attachments',
      note: 'Deletes all images and audio. Conversations and event records are kept, with only a text description where an attachment was.',
      stat: (n: number) => `${n} ${n === 1 ? 'file' : 'files'}`,
      cleared: (n: number) => `Deleted ${n} ${n === 1 ? 'attachment' : 'attachments'}`,
    },
  },
  config: {
    unknownGroup: (id: string) => `No such config group: ${id}`,
    updated: (title: string, file: string) => `${title} updated and written back to ${file}`,
  },
  prompts: {
    unknown: (key: string) => `Unknown prompt template: ${key}`,
    packageReadOnly: (title: string) => `${title} is a read-only extension package template`,
    conflict: (title: string) => `${title} was modified elsewhere; reload before saving`,
    saved: (title: string) => `Saved ${title}`,
    savedOverride: (title: string) => `Saved the deployment override for ${title}`,
    notEnvPrompt: (title: string) => `${title} has no default template to restore`,
    alreadyDefault: (title: string) => `${title} is already using the World default`,
    reset: (title: string) => `Removed the deployment override for ${title}`,
  },
  visibility: {
    shown: (label: string) => `${label} is visible to the agent again. Event delivery has resumed; its prefix segment and tools return once the prefix is reloaded.`,
    hidden: (label: string) => `${label} is now hidden from the agent. New events no longer wake the agent (they are still stored); its prefix segment and tools are removed once the prefix is reloaded.`,
    prefixReloaded: (kept: number) => `System prefix and tool table reloaded; ${kept} existing messages of the current session kept`,
  },
  shutdown: {
    pause: 'Pause event delivery',
    extensions: 'Wait for extension install or uninstall',
    worlds: 'Stop Worlds',
    core: 'Stop Persona',
    modulesTimedOut: 'World shutdown timed out',
    stepTimedOut: (seconds: number) => `Timed out after ${seconds}s`,
    externalState: (worldId: string) => `${worldId} external state`,
    stopIncomplete: (detail: string) => `World stop incomplete, so the cached external verification cannot be used: ${detail}`,
    cacheReadFailed: (detail: string) => `Failed to read the cached shutdown verification: ${detail}`,
    manualCheck: 'Check whether the corresponding external service has stopped.',
    llm: 'Stop provider instances',
    flush: 'Persist core state',
    web: 'Close the WebUI',
    summarySkipped: 'Local shutdown steps incomplete',
    summaryComplete: 'Local shutdown finished: every step completed',
    summaryUnverified: (items: string[]) => `Local shutdown finished, but external state is not confirmed ended: ${items.join(', ')} (manual confirmation needed)`,
  },
  storagePartGone: (world: string, key: string) => `Storage item ${key} of ${world} does not exist on the current instance`,
  panelNoInvoke: (panel: string) => `No panel data handler: ${panel}`,
  panelNoStream: (panel: string) => `No panel stream: ${panel}`,
};
export const botText = (language: Language) => pick(language, {
  zh: botZh, en: botEn, 'zh-Hant': botZhHant, ja: botJa, ko: botKo, fr: botFr, de: botDe,
  'es-419': botEs419, 'pt-BR': botPtBR, it: botIt, ru: botRu,
});

/** 装配层给 WebUI 的回执与拒绝理由,按发起请求的界面语言取。 */
const assemblyZh = {
  constructFailed: (detail: string) => `构造失败：${detail}`,
  startFailed: (detail: string) => `启动失败：${detail}`,
  readFailed: (detail: string) => `读取失败：${detail}`,
  instanceIdMismatch: (instanceId: string, definitionId: string) => `create() 返回的实例 id“${instanceId}”与定义 id“${definitionId}”不一致，World 实例的 id 须等于定义的 id`,
  notImplemented: '本地没有找到这个 World 的实现。',
  unknownWorld: (id: string) => `未知 World：${id}`,
  alreadyRunning: (label: string) => `${label} 已启用`,
  prebuilt: (label: string) => `${label} 是预建实例，不经装配层启用`,
  activated: (label: string, id: string) => `${label}（${id}）已启用`,
  deactivated: (label: string, id: string) => `${label}（${id}）已停用`,
  notActive: (label: string) => `${label} 未启用，没有可重启的实例`,
  restarted: (label: string) => `${label} 已重启`,
  toolClash: (self: string, other: string, names: string[]) => `World ${self} 与 World ${other} 的工具撞名，拒绝挂载 ${self}：${names.join(', ')}`,
  toolReserved: (names: string[]) => `工具名已被 Core 或 Persona 占用，拒绝挂载：${names.join(', ')}`,
  unbound: '装配层尚未绑定 core',
};
export const assemblyEn: typeof assemblyZh = {
  constructFailed: (detail: string) => `Construction failed: ${detail}`,
  startFailed: (detail: string) => `Start failed: ${detail}`,
  readFailed: (detail: string) => `Read failed: ${detail}`,
  instanceIdMismatch: (instanceId: string, definitionId: string) => `Instance id "${instanceId}" returned by create() differs from definition id "${definitionId}"; a World instance's id must equal its definition's id`,
  notImplemented: 'No implementation of this World was found locally.',
  unknownWorld: (id: string) => `Unknown World: ${id}`,
  alreadyRunning: (label: string) => `${label} is already enabled`,
  prebuilt: (label: string) => `${label} is a prebuilt instance and is not activated through assembly`,
  activated: (label: string, id: string) => `${label} (${id}) enabled`,
  deactivated: (label: string, id: string) => `${label} (${id}) disabled`,
  notActive: (label: string) => `${label} is not active, so there is no instance to restart`,
  restarted: (label: string) => `${label} restarted`,
  toolClash: (self: string, other: string, names: string[]) => `World ${self} and World ${other} share tool names, refusing to mount ${self}: ${names.join(', ')}`,
  toolReserved: (names: string[]) => `Tool names are taken by Core or the Persona, refusing to mount: ${names.join(', ')}`,
  unbound: 'The assembly layer is not bound to a core yet',
};
export const assemblyText = (language: Language) => pick(language, {
  zh: assemblyZh, en: assemblyEn, 'zh-Hant': assemblyZhHant, ja: assemblyJa, ko: assemblyKo,
  fr: assemblyFr, de: assemblyDe, 'es-419': assemblyEs419, 'pt-BR': assemblyPtBR, it: assemblyIt,
  ru: assemblyRu,
});
