import { pick, type Language } from '../core/language.ts';

const zh = {
  /** 工具回执,交给模型:措辞和标点不随界面文字的规则改。 */
  notConnected: (label: string) => `「${label}」没有连接，这次调用没有执行。`,
  lostDuringCall: (label: string) => `调用期间「${label}」的连接断了，这次调用有没有执行不确定。`,
  notRunning: (label: string) => `「${label}」没有启动，这次调用没有执行。`,
  lamp: '连接',
  lampOnline: (place: string) => `在${place}上运行，经 Cortico Link 连接`,
  lampOffline: (place: string) => `${place}没有连接`,
  lampAsleep: (place: string) => `装在${place}上，没有在运行`,
  lampStarting: '正在启动',
  lampStartFailed: (detail: string) => `启动失败：${detail}`,
  thisMachine: '本机',
  device: (name: string) => `“${name}”`,
  otherDevice: '其他设备',
  offlinePanel: (place: string) => `${place}没有连接，这里的操作要等它连上。`,
  // 握手的拒绝理由
  badHello: '第一帧不是合格的 hello',
  badDeclaration: (field: string) => `World 的声明里 ${field} 不合规矩`,
  versionMismatch: (theirs: string, ours: string) => `对方的 Cortico Link 是 ${theirs}，这里是 ${ours}，要两边一样才能连。把旧的那一边升级。`,
  badToken: '这台设备没有配对，或者配对已经被移除',
  worldTaken: (id: string) => `World ${id} 已经在 Core 本机或另一台设备上`,
  replaced: '同一个 World 有了新的连接',
  // 配对
  codeRejected: '配对码不对、已经用过或过期了',
  codeWait: '刚输错过，稍等再试',
  // Hub
  notPaired: '还没有配对过 Core',
  missingTarget: '没有写要装哪个包',
  badAddress: (input: string) => `“${input}”不是一个地址，写成 192.168.1.5:17790 或 https://… 这样`,
  unreachable: (address: string, detail: string) => `连不上 ${address}：${detail}`,
  notACore: (address: string) => `${address} 回的不是 Cortico 的配对结果；地址里的端口要用“其他设备”页上写的那个`,
  coreCannotRun: (name: string, platform: string, linked: boolean) => (linked
    ? `${name} 已经装在 Core 那台机器上，新版本不能在那台的系统（${platform}）上运行。先卸载，再装到这台机器上。`
    : `${name} 不支持 Cortico Link，只能装到 Core 那台机器上，但它不能在那台的系统（${platform}）上运行。`),
  installedOnCore: (core: string) => `装在 Core 那台机器上（${core}）。`,
  hubCannotRun: (name: string, platform: string) => `${name} 不能在这台机器的系统（${platform}）上运行。`,
};

const en: typeof zh = {
  notConnected: (label) => `"${label}" is not connected; this call was not run.`,
  lostDuringCall: (label) => `The connection to "${label}" was lost during this call; whether it ran is not known.`,
  notRunning: (label) => `"${label}" is not running; this call was not run.`,
  lamp: 'Connection',
  lampOnline: (place) => `Running on ${place}, connected through Cortico Link`,
  lampOffline: (place) => `${place} is not connected`,
  lampAsleep: (place) => `Installed on ${place}, not running`,
  lampStarting: 'Starting',
  lampStartFailed: (detail) => `Failed to start: ${detail}`,
  thisMachine: 'this machine',
  device: (name) => `"${name}"`,
  otherDevice: 'another device',
  offlinePanel: (place) => `${place} is not connected; actions here need it online.`,
  badHello: 'The first frame is not a valid hello',
  badDeclaration: (field) => `The World's declaration has a bad ${field}`,
  versionMismatch: (theirs, ours) => `The other side speaks Cortico Link ${theirs}, this side ${ours}; they must match. Update the older side.`,
  badToken: 'This device is not paired, or its pairing was removed',
  worldTaken: (id) => `World ${id} is already on the Core's machine or on another device`,
  replaced: 'A newer connection for the same World took over',
  codeRejected: 'The pairing code is wrong, already used or expired',
  codeWait: 'A wrong code was just entered; try again in a moment',
  notPaired: 'Not paired with a Core yet',
  missingTarget: 'No package was named',
  badAddress: (input) => `"${input}" is not an address; write it like 192.168.1.5:17790 or https://…`,
  unreachable: (address, detail) => `Cannot reach ${address}: ${detail}`,
  notACore: (address) => `${address} did not answer like Cortico; use the port shown on the "Other devices" page`,
  coreCannotRun: (name, platform, linked) => (linked
    ? `${name} is installed on the Core's machine, and this version does not run on that system (${platform}). Uninstall it first, then install it on this machine.`
    : `${name} does not support Cortico Link, so it can only be installed on the Core's machine, and it does not run on that system (${platform}).`),
  installedOnCore: (core) => `Installed on the Core's machine (${core}).`,
  hubCannotRun: (name, platform) => `${name} does not run on this machine's system (${platform}).`,
};

export const linkText = (language: Language = 'zh'): typeof zh => pick(language, { zh, en });
