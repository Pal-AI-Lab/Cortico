import { pick, type Language } from '../core/language.ts';

const zh = {
  /** 工具回执,交给模型。 */
  notConnected: (label: string) => `「${label}」没有连接，这次调用没有执行。`,
  lostDuringCall: (label: string) => `调用期间「${label}」的连接断了，这次调用有没有执行不确定。`,
  notRunning: (label: string) => `「${label}」没有启动，这次调用没有执行。`,
  lamp: '连接',
  lampOnline: (place: string) => `在${place}上运行，经 Cortico Link 连接`,
  lampOffline: (place: string) => `${place}没有连接`,
  lampStarting: '正在启动',
  lampStartFailed: (detail: string) => `启动失败:${detail}`,
  thisMachine: '本机',
  otherDevice: '其他设备',
  offlinePanel: (place: string) => `${place}没有连接，这里的操作要等它连上。`,
  notDeclaredInTree: (id: string) => `World ${id} 已经在这个 Core 上`,
  // 握手的拒绝理由
  badHello: '第一帧不是 hello',
  versionMismatch: (theirs: string, ours: string) => `对方的 Cortico Link 是 ${theirs},这里是 ${ours},要两边一样才能连。把旧的那一边升级。`,
  badToken: '这台设备没有配对，或者配对已经被移除',
  worldTaken: (id: string) => `World ${id} 已经在 Core 本机或另一台设备上`,
  replaced: '同一个 World 有了新的连接',
  // 配对
  codeRejected: '配对码不对、已经用过或过期了',
  codeWait: '刚输错过，稍等再试',
  linkDisabled: '没有打开「允许其他设备连接」',
};

const en: typeof zh = {
  notConnected: (label) => `"${label}" is not connected; this call was not run.`,
  lostDuringCall: (label) => `The connection to "${label}" was lost during this call; whether it ran is not known.`,
  notRunning: (label) => `"${label}" is not running; this call was not run.`,
  lamp: 'Connection',
  lampOnline: (place) => `Running on ${place}, connected through Cortico Link`,
  lampOffline: (place) => `${place} is not connected`,
  lampStarting: 'Starting',
  lampStartFailed: (detail) => `Failed to start: ${detail}`,
  thisMachine: 'this machine',
  otherDevice: 'another device',
  offlinePanel: (place) => `${place} is not connected; actions here need it online.`,
  notDeclaredInTree: (id) => `World ${id} is already on this Core`,
  badHello: 'The first frame is not a hello',
  versionMismatch: (theirs, ours) => `The other side speaks Cortico Link ${theirs}, this side ${ours}; they must match. Update the older side.`,
  badToken: 'This device is not paired, or its pairing was removed',
  worldTaken: (id) => `World ${id} is already on the Core's machine or on another device`,
  replaced: 'A newer connection for the same World took over',
  codeRejected: 'The pairing code is wrong, already used or expired',
  codeWait: 'A wrong code was just entered; try again in a moment',
  linkDisabled: '"Allow other devices to connect" is off',
};

export const linkText = (language: Language = 'zh'): typeof zh => pick(language, { zh, en });
