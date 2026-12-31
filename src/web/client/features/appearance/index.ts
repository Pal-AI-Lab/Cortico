/** 外观页读取 ThemeStudio 状态；调色草稿仅用于预览，卸载时撤销预览。 */

import type { WebUiIconName } from '../../../shared/client-panel.ts';
import type { FeatureContext, FrameworkFeature } from '../feature.ts';
import { colourPicker } from '../../ui/colour-picker.ts';
import { actionProblem } from '../../ui/problem.ts';
import { pageIntro } from '../../ui/page.ts';
import { labelled } from '../../ui/sheet.ts';
import { dismissable, popupPlace } from '../../ui/popover.ts';
import {
  THEME_MODES,
  THEME_MODE_LABELS,
  groupedThemeTokens,
  type ThemeMode,
  type ThemePalette,
} from '../../theme/registry.ts';
import { getThemeStudio, type ThemeSaved, type ThemeSnapshot } from '../../theme/studio.ts';
import { S } from './strings.ts';

function schemeIdAt(target: EventTarget | null, stop: HTMLElement): string | null {
  let node = target as HTMLElement | null;
  while (node && node !== stop) {
    const id = node.dataset?.schemeId;
    if (id) return id;
    node = node.parentElement;
  }
  return null;
}

const MODE_ICONS: Readonly<Record<ThemeMode, WebUiIconName>> = { light: 'sun', dark: 'moon', system: 'monitor' };

export function mountAppearance(ctx: FeatureContext, opts: { embedded?: boolean } = {}): void {
  const { ui, root, signal } = ctx;
  const doc = root.ownerDocument;
  const studio = getThemeStudio({ doc });
  const intro = pageIntro(ui, S.pageTitle);
  const problem = actionProblem(ui, doc, signal);

  // 最先登记 = 最后释放:等订阅摘掉之后再撤预览,免得回调打在一个正在拆的页面上。
  ctx.lifecycle.add(() => studio.resetPreview());

  /** 用户正在调、尚未保存的一份调色板。 */
  let draft: ThemePalette = studio.snapshot().palette;
  /** Unsaved colours by scheme and light or dark, and unsaved names by scheme: another scheme or mode picked meanwhile does not drop them. */
  const drafts = new Map<string, ThemePalette>();
  const names = new Map<string, string>();
  const draftKey = (snap: ThemeSnapshot = studio.snapshot()) => `${snap.scheme.id}:${snap.appearance}`;
  const bothKeys = (snap: ThemeSnapshot) => [`${snap.scheme.id}:light`, `${snap.scheme.id}:dark`];
  /** Says at `find`'s control why a save failed; a success shows on the page by itself. */
  const outcome = (find: () => Element | null | undefined): ThemeSaved => (error) => {
    if (error !== null) problem(find(), S.saveFailed(error));
  };
  /**
   * As `outcome`, for a save that takes the scheme's name and the colours of `sides` out of the drafts: one that
   * failed puts them back under their own light or dark, apart from what was edited since.
   */
  const draftOutcome = (find: () => Element | null | undefined, sides: readonly string[]): ThemeSaved => {
    const { scheme: { id } } = studio.snapshot(), name = nameInput.value;
    const unsaved = [[draftKey(), { ...draft }] as const, ...sides.flatMap((key) => (key !== draftKey() && drafts.has(key) ? [[key, drafts.get(key)!] as const] : []))];
    for (const key of sides) drafts.delete(key);
    names.delete(id);
    return (error) => {
      if (error !== null && !signal.aborted) {
        for (const [key, palette] of unsaved) if (!drafts.has(key)) drafts.set(key, palette);
        if (!names.has(id)) names.set(id, name);
        refresh();
      }
      outcome(find)(error);
    };
  };

  // ── 方案卡 ─────────────────────────────────────────────────────────

  const schemeSheet = ui.sheet({
    title: S.schemeSheetTitle,
    en: 'theme schema',
  });
  const modes = ui.segmented(
    THEME_MODES.map((m) => ({ value: m, label: THEME_MODE_LABELS[m], icon: MODE_ICONS[m] })),
    {
      value: studio.mode,
      size: 'sm',
      onSelect: (value) => {
        studio.setMode(value as ThemeMode, outcome(() => modes.el.querySelector('.seg.active')));
      },
    },
  );
  const modeBar = ui.rowbar();
  modeBar.append(modes.el);
  const schemesBox = ui.h('div', 'theme-schemes');
  schemesBox.addEventListener(
    'click',
    (ev) => {
      const id = schemeIdAt(ev.target, schemesBox);
      if (id) studio.select(id, outcome(() => [...schemesBox.querySelectorAll<HTMLElement>('[data-scheme-id]')].find((card) => card.dataset.schemeId === id)));
    },
    { signal },
  );
  schemeSheet.body.append(modeBar, schemesBox);

  // ── 调色盘 ─────────────────────────────────────────────────────────

  const paletteFold = ui.foldSheet('appearance-palette', {
    title: S.paletteSheetTitle,
    en: 'palette',
  });
  paletteFold.el.classList.add('fold-plain');
  const nameInput = ui.input({ cls: 'mono', placeholder: S.schemeName });
  nameInput.maxLength = 40;
  nameInput.addEventListener('input', () => {
    const snap = studio.snapshot();
    if (nameInput.value === snap.scheme.name) names.delete(snap.scheme.id); else names.set(snap.scheme.id, nameInput.value);
    showState(snap);
  }, { signal });
  const paletteBox = ui.h('div', 'theme-palette');
  /** Paints the cell of each colour. */
  const cells = new Map<string, (hex: string) => void>();
  /** The picker of the cell pressed last. */
  let pop: { el: HTMLElement; cell: HTMLElement; stand: ReturnType<typeof popupPlace> } | null = null;
  const closePicker = (): void => { pop?.stand.remove(); pop?.cell.setAttribute('aria-expanded', 'false'); pop = null; };
  dismissable(doc, signal, { box: () => pop?.el ?? null, trigger: () => pop?.cell ?? null, close: closePicker, follow: () => pop?.stand.place() });
  signal.addEventListener('abort', closePicker, { once: true });

  for (const bucket of groupedThemeTokens()) {
    const section = ui.h('section', 'theme-color-group');
    section.appendChild(ui.h('h4', null, bucket.group));
    const grid = ui.h('div', 'theme-color-grid');
    for (const token of bucket.tokens) {
      const cell = ui.h('button', 'theme-color'), swatch = ui.h('span', 'theme-color-swatch'), hex = ui.h('span', 'theme-color-hex');
      cell.type = 'button';
      cell.setAttribute('aria-haspopup', 'dialog');
      cell.setAttribute('aria-expanded', 'false');
      const paint = (value: string): void => { swatch.style.background = value; hex.textContent = value.toUpperCase(); };
      cell.append(swatch, ui.h('span', 'theme-color-label', token.label), hex);
      cell.addEventListener('click', () => {
        const again = pop?.cell === cell;
        closePicker();
        if (again) return;
        const el = ui.h('div', 'theme-picker'), label = S.colorAria(token.label);
        el.setAttribute('role', 'dialog');
        el.setAttribute('aria-label', label);
        el.append(colourPicker(doc, {
          hex: draft[token.key] ?? '#000000', label, shadeLabel: S.shade, hueLabel: S.hue,
          onInput: (value) => {
            draft[token.key] = value;
            paint(value);
            drafts.set(draftKey(), draft);
            studio.preview(draft);
            labelled(state, S.previewing, 'eye');
          },
        }));
        doc.body.append(el);
        pop = { el, cell, stand: popupPlace(el, cell, closePicker) };
        cell.setAttribute('aria-expanded', 'true');
        pop.stand.place();
        el.querySelector<HTMLElement>('[role="slider"]')?.focus({ preventScroll: true });
      }, { signal });
      grid.appendChild(cell);
      cells.set(token.key, paint);
    }
    section.appendChild(grid);
    paletteBox.appendChild(section);
  }

  /** Whether the scheme can be saved as it is, or that a preview is not saved yet. */
  const state = ui.msgline();
  state.classList.add('grow');
  state.setAttribute('role', 'status');
  const showState = (snap: ThemeSnapshot): void => {
    if (drafts.has(draftKey(snap)) || names.has(snap.scheme.id)) labelled(state, S.previewing, 'eye');
    else labelled(state, snap.scheme.builtin ? S.builtinHint : S.customHint);
  };

  const resetBtn = ui.button(S.resetPreview, {
    onClick: () => {
      drafts.delete(draftKey());
      names.delete(studio.snapshot().scheme.id);
      studio.resetPreview();
    },
  });
  const deleteBtn = ui.button(S.deleteScheme, {
    variant: 'danger',
    onClick: async () => {
      const { scheme } = studio.snapshot();
      if (!scheme.custom || !await ui.confirm({ title: S.deleteTitle(scheme.name), body: S.deleteBody, danger: true })) return;
      // another one may have been picked elsewhere while it asked
      if (signal.aborted || studio.snapshot().scheme.id !== scheme.id) return;
      studio.removeCurrent(outcome(() => deleteBtn));
    },
  });
  /** The colours edited in the half that is not shown, which a new scheme takes as well. */
  const otherDraft = (snap: ThemeSnapshot) => drafts.get(bothKeys(snap).find((key) => key !== draftKey(snap))!);
  const copyBtn = ui.button(S.copyAsNew, {
    onClick: () => {
      const snap = studio.snapshot();
      const base = nameInput.value.trim() || snap.scheme.name;
      const other = otherDraft(snap);
      studio.saveAs(base + (snap.scheme.custom ? S.copySuffix : S.customSuffix), draft, draftOutcome(() => copyBtn, bothKeys(snap)), other);
    },
  });
  const saveBtn = ui.button(S.saveScheme, {
    variant: 'primary',
    onClick: () => {
      const snap = studio.snapshot();
      const raw = nameInput.value.trim();
      if (snap.scheme.custom) {
        studio.saveCurrent(raw || snap.scheme.name, draft, draftOutcome(() => saveBtn, [draftKey(snap)]));
      } else {
        const other = otherDraft(snap);
        studio.saveAs(raw === snap.scheme.name ? S.customName(raw) : raw, draft, draftOutcome(() => saveBtn, bothKeys(snap)), other);
      }
    },
  });

  const actions = ui.actions();
  actions.classList.add('theme-actions');
  actions.append(state, resetBtn, deleteBtn, copyBtn, saveBtn);
  const colors = ui.h('div', 'theme-bench-colors');
  colors.append(ui.field(S.schemeName, nameInput), paletteBox);
  const bench = ui.h('div', 'theme-bench');
  bench.append(colors, specimen(ctx));
  paletteFold.body.append(bench, actions);
  schemeSheet.body.append(paletteFold.el);
  if (!opts.embedded) root.appendChild(intro);
  root.append(schemeSheet.el);

  // ── 刷新 ───────────────────────────────────────────────────────────

  function renderSchemes(snap: ThemeSnapshot): void {
    schemesBox.textContent = '';
    for (const scheme of snap.schemes) {
      const card = ui.h('button', `theme-scheme${scheme.id === snap.selectedId ? ' active' : ''}`);
      card.type = 'button';
      card.dataset.schemeId = scheme.id;
      card.setAttribute('aria-pressed', scheme.id === snap.selectedId ? 'true' : 'false');
      const head = ui.h('div', 'theme-scheme-head');
      head.append(
        ui.h('span', null, scheme.name),
        ui.h('span', 'theme-scheme-kind', scheme.builtin ? S.builtin : S.custom),
      );
      const swatches = ui.h('div', 'theme-swatches');
      for (const color of scheme.swatches) {
        const sw = ui.h('span');
        sw.style.background = color;
        swatches.appendChild(sw);
      }
      card.append(head, ui.h('div', 'theme-scheme-note', scheme.note), swatches);
      schemesBox.appendChild(card);
    }
  }

  function syncPalette(palette: ThemePalette): void {
    for (const [key, paint] of cells) paint(palette[key] ?? '#000000');
  }

  function refresh(): void {
    closePicker();
    const snap = studio.snapshot();
    draft = snap.palette;
    nameInput.value = names.get(snap.scheme.id) ?? snap.scheme.name;
    modes.setValue(snap.mode);
    deleteBtn.classList.toggle('hidden', !snap.scheme.custom);
    saveBtn.textContent = snap.scheme.custom ? S.saveCurrent : S.saveAsCustom;
    renderSchemes(snap);
    syncPalette(snap.palette);
    const kept = drafts.get(draftKey(snap));
    showState(snap);
    if (kept) { draft = kept; syncPalette(kept); studio.preview(kept); }
  }

  // 预览那一串变化不重画自己:值就是这一页刚写进去的,重画会关掉正开着的取色器。
  ctx.lifecycle.own(studio.onChange((change) => {
    if (!change.preview) refresh();
  }));
  refresh();
}

/** 无交互的主题预览示例。 */
function specimen(ctx: FeatureContext): HTMLElement {
  const { ui } = ctx;
  const box = ui.h('div', 'theme-specimen');

  // USER 组:内容列在前、记号栏在后(镜像)
  const world = ui.h('div', 'grp r usergrp');
  const worldCol = ui.h('div', 'gcol r');
  const worldHead = ui.h('div', 'ghead');
  worldHead.append(ui.h('span', 'meta ordinal', '#1'), ui.h('span', 'badge', 'USER'));
  const worldBubble = ui.h('div', 'world');
  worldBubble.appendChild(ui.h('div', 'world-line', '[system] 2 new events arrived.'));
  worldCol.append(worldHead, worldBubble);
  const worldGutter = ui.h('div', 'gutter');
  worldGutter.appendChild(ui.h('span', 'glyph', '>_'));
  world.append(worldCol, worldGutter);

  // ASSISTANT 组:头像栏 + 内容列
  const turn = ui.h('div', 'tcard turn grp');
  const avatar = ui.h('div', 'gutter avatar');
  avatar.appendChild(ui.h('span', 'avatar-fallback', 'B'));
  const turnCol = ui.h('div', 'gcol');
  const turnHead = ui.h('div', 'ghead turnhead');
  turnHead.append(ui.h('span', 'badge', 'ASSISTANT'), ui.h('span', 'meta ordinal', '#2'));
  const think = ui.h('div', 'think');
  think.append(
    ui.h('div', 'think-label', S.thinkLabel),
    ui.h('div', 'think-body', S.thinkBody),
  );
  const monolog = ui.h('div', 'monolog');
  monolog.appendChild(ui.h('div', 'monolog-body', S.monologBody));
  turnCol.append(turnHead, think, monolog);
  turn.append(avatar, turnCol);

  const chart = ui.h('div', 'theme-chart-preview');
  chart.setAttribute('aria-label', S.chartAria);
  const bars: Array<[string, string]> = [
    ['42%', 'chart-hit'], ['66%', 'chart-miss'], ['86%', 'chart-output'],
    ['58%', 'chart-2'], ['74%', 'chart-3'], ['50%', 'chart-4'],
  ];
  for (const [height, key] of bars) {
    const bar = ui.h('span');
    bar.style.height = height;
    bar.style.background = `var(--${key})`;
    chart.appendChild(bar);
  }

  box.append(world, turn, chart);
  const sample = ui.h('div', 'theme-bench-sample');
  sample.append(ui.h('h4', null, S.specimenTitle), box);
  return sample;
}

/** 不要求框架能力；主题记录经 `/api/theme` 存在部署里。 */
export const appearanceFeature: FrameworkFeature = {
  route: 'appearance',
  label: S.navLabel,
  navMode: 'hidden',
  mount: mountAppearance,
};
