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
  pageTitle: '外观',
  deleteScheme: '删除方案',
  deleteBody: '浅色和深色两套颜色都会删除，不能恢复。',
  deleteTitle: (name: string) => `删除“${name}”？`,
  schemeSheetTitle: '颜色方案',
  paletteSheetTitle: '调色盘',
  schemeName: '方案名',
  colorAria: (label: string) => `${label}颜色`,
  shade: '饱和度和明度',
  hue: '色相',
  previewing: '正在预览，尚未保存',
  resetPreview: '撤销预览',
  copyAsNew: '复制为新方案',
  copySuffix: ' 副本',
  customSuffix: ' 自定义',
  saveScheme: '保存方案',
  customName: (name: string) => `${name} 自定义`,
  builtin: '内置',
  custom: '自定义',
  saveCurrent: '保存当前方案',
  saveAsCustom: '另存为自定义',
  builtinHint: '内置方案不可覆盖，调色后可另存为自定义。',
  saveFailed: (reason: string) => `配色没能保存到部署：${reason}`,
  customHint: '自定义方案可直接保存。浅色与深色变体互相独立。',
  specimenTitle: '组件试色',
  thinkLabel: '思考',
  thinkBody: "思考文本预览",
  monologBody: "正文预览",
  chartAria: '图表系列色预览',
  navLabel: '外观',
};

export const en: typeof zh = {
  pageTitle: 'Appearance',
  deleteScheme: 'Delete scheme',
  deleteBody: 'Both its light and dark colors are deleted. This cannot be undone.',
  deleteTitle: (name: string) => `Delete "${name}"?`,
  schemeSheetTitle: 'Color scheme',
  paletteSheetTitle: 'Palette',
  schemeName: 'Scheme name',
  colorAria: (label: string) => `${label} color`,
  shade: 'Saturation and brightness',
  hue: 'Hue',
  previewing: 'Previewing, not saved yet',
  resetPreview: 'Discard preview',
  copyAsNew: 'Copy as new scheme',
  copySuffix: ' copy',
  customSuffix: ' custom',
  saveScheme: 'Save scheme',
  customName: (name: string) => `${name} custom`,
  builtin: 'Built-in',
  custom: 'Custom',
  saveCurrent: 'Save current scheme',
  saveAsCustom: 'Save as custom',
  builtinHint: 'Built-in schemes cannot be overwritten. Edit the palette and save as custom.',
  saveFailed: (reason: string) => `The palette was not saved to the deployment: ${reason}`,
  customHint: 'Custom schemes save directly. The light and dark variants are independent.',
  specimenTitle: 'Component specimen',
  thinkLabel: 'Reasoning',
  thinkBody: "Reasoning text preview",
  monologBody: "Message text preview",
  chartAria: 'Chart series color preview',
  navLabel: 'Appearance',
};

export const S = pick({
  zh, en, 'zh-Hant': zhHant, ja, ko, fr, de, 'es-419': es419, 'pt-BR': ptBR, it, ru,
});
