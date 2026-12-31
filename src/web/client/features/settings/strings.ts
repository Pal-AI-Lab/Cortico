import { pick } from '../../core/language.ts';
import { S as zhHant } from './strings.zh-Hant.ts';
import { S as ja } from './strings.ja.ts';
import { S as ko } from './strings.ko.ts';
import { S as fr } from './strings.fr.ts';
import { S as de } from './strings.de.ts';
import { S as es419 } from './strings.es-419.ts';
import { S as ptBR } from './strings.pt-BR.ts';
import { S as it } from './strings.it.ts';
import { S as ru } from './strings.ru.ts';

const zh = {
  general: '通用',
  generalDesc: 'WebUI 语言偏好。',
  language: '界面语言 / Language',
  languageDesc: '仅保存在当前浏览器，刷新页面后生效。',
  motion: '动态效果',
  motionLow: '低',
  motionMedium: '中',
  motionHigh: '高',
  motionSystem: '跟随系统',
  motionDesc: '仅保存在当前浏览器。中档去掉回弹和装饰性的动画；低档只保留颜色变化和加载指示。',
  reloadTitle: '切换界面语言？',
  reloadBody: '页面将刷新，未保存的编辑会丢失。Bot 将继续运行。',
  access: '访问',
  accessDesc: '这个 WebUI 设置了访问密码，登录态保存在当前浏览器的 Cookie 里。',
  signOut: '退出登录',
  appearance: '外观',
  appearanceDesc: 'WebUI 主题、明暗模式与自定义配色。',

  devices: '其他设备',
  allowDevices: '允许其他设备连接',
  allowDevicesNote: '打开后，手机和别的电脑配对一次就能连到这个 Bot：让它使用那边的 World，或者在那边打开 WebUI。',
  portClosed: (port: number) => `端口 ${port} 没有打开，其他设备无法连接。请关闭这个开关再打开，重试一次。`,
  addDevice: '添加设备',
  remoteNote: '连接没有加密。离开局域网使用时，经 HTTPS 反向代理或 Tailscale 这类工具连接。',
  createCode: '生成配对码',
  pairHelp: '在那台设备的 App 里扫码，或者填地址和配对码。要在那边打开 WebUI，用浏览器访问这个地址，再输入配对码。',
  pairCode: '配对码',
  pairAddress: '地址',
  pairNoAddress: '这台电脑没有局域网地址。经反向代理或 Tailscale 连接时，填写那边的地址。',
  pairExpiresIn: (time: string) => `${time} 后失效`,
  pairQr: '配对二维码',
  pairEnded: '配对码已失效。',
  pairDone: (name: string) => `已添加“${name}”`,
  pairedDevices: '已配对的设备',
  noDevices: '还没有配对过的设备。',
  deviceOnline: '在线',
  deviceOffline: '离线',
  devicePaired: (date: string) => `${date} 配对`,
  deviceWorlds: (names: string) => `World：${names}`,
  removeDevice: '移除',
  removeDeviceTitle: (name: string) => `移除“${name}”？`,
  removeDeviceBody: (worlds: string) => worlds
    ? `它的 World（${worlds}）会从列表移除。这台设备要重新配对才能再连接。`
    : '这台设备要重新配对才能再连接。',
  devicesLoadFailed: (msg: string) => `读取设备失败：${msg}`,
  deviceActionFailed: (msg: string) => `操作失败：${msg}`,

  pageTitle: '设置',
  sectionsAria: '设置分区',
  navLabel: '设置',
};

export const en: typeof zh = {
  general: 'General',
  generalDesc: 'WebUI language preferences.',
  language: '界面语言 / Language',
  languageDesc: 'Saved in this browser; takes effect after reloading.',
  motion: 'Motion',
  motionLow: 'Low',
  motionMedium: 'Medium',
  motionHigh: 'High',
  motionSystem: 'Follow system',
  motionDesc: 'Saved in this browser. Medium drops bounces and decorative motion; Low keeps only colour changes and loading indicators.',
  reloadTitle: 'Change interface language?',
  reloadBody: 'The page will reload and unsaved edits will be lost. The bot will keep running.',
  access: 'Access',
  accessDesc: 'This WebUI is protected by an access password; the sign-in is kept in a cookie in this browser.',
  signOut: 'Sign out',
  appearance: 'Appearance',
  appearanceDesc: 'WebUI theme, light/dark mode and custom palettes.',

  devices: 'Other devices',
  allowDevices: 'Allow other devices to connect',
  allowDevicesNote: 'When on, a phone or another computer, paired once, can connect to this bot to let it use the Worlds there or to open the WebUI there.',
  portClosed: (port: number) => `Port ${port} could not be opened, so no device can connect. Turn this switch off and on to try again.`,
  addDevice: 'Add a device',
  remoteNote: 'The connection is not encrypted. Outside the local network, connect through an HTTPS reverse proxy or a tool such as Tailscale.',
  createCode: 'Create pairing code',
  pairHelp: 'Scan this in the app on that device, or enter the address and the code. To open the WebUI there, visit the address in a browser and enter the code.',
  pairCode: 'Pairing code',
  pairAddress: 'Address',
  pairNoAddress: 'This computer has no local network address. When you connect through a reverse proxy or Tailscale, enter that address.',
  pairExpiresIn: (time: string) => `Expires in ${time}`,
  pairQr: 'Pairing QR code',
  pairEnded: 'The pairing code is no longer valid.',
  pairDone: (name: string) => `Added "${name}"`,
  pairedDevices: 'Paired devices',
  noDevices: 'No devices paired yet.',
  deviceOnline: 'Online',
  deviceOffline: 'Offline',
  devicePaired: (date: string) => `Paired ${date}`,
  deviceWorlds: (names: string) => `Worlds: ${names}`,
  removeDevice: 'Remove',
  removeDeviceTitle: (name: string) => `Remove "${name}"?`,
  removeDeviceBody: (worlds: string) => worlds
    ? `Its Worlds (${worlds}) are removed from this bot. The device has to be paired again to connect.`
    : 'The device has to be paired again to connect.',
  devicesLoadFailed: (msg: string) => `Failed to load devices: ${msg}`,
  deviceActionFailed: (msg: string) => `Action failed: ${msg}`,

  pageTitle: 'Settings',
  sectionsAria: 'Settings sections',
  navLabel: 'Settings',
};

export const S = pick({
  zh, en, 'zh-Hant': zhHant, ja, ko, fr, de, 'es-419': es419, 'pt-BR': ptBR, it, ru,
});
