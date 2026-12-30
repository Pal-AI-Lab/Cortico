import type {
  WebUiPanelContext,
  WebUiPanel,
} from '../../../web/shared/client-panel.ts';
import {
  autoload,
  errText,
  failed,
  type QQConvNames,
  type QQRoster,
  type QQRosterEntry,
} from './client.ts';
import { qqPanelText } from './strings.ts';

type Text = ReturnType<typeof qqPanelText>;

type Kind = 'group' | 'private';

/** Stores the roster after `action` on the entry `id`. */
type Save = (action: string, kind: Kind, id: number) => void;

interface RosterView {
  roster: QQRoster;
  names: QQConvNames;
}

const NO_NAMES: QQConvNames = { groups: [], privates: [] };

export const rosterPanel: WebUiPanel = {
  mount(ctx: WebUiPanelContext) {
    const T = qqPanelText(ctx.language);
    autoload<RosterView>(ctx, {
      loading: T.rosterLoading,
      failed: T.rosterFailed,
      load: async () => ({
        roster: await ctx.invoke<QQRoster>('get'),
        names: await ctx.invoke<QQConvNames>('names').catch(() => NO_NAMES),
      }),
      render: (view, reload) => [sheet(ctx, view, reload, T)],
    });
  },
};

function sheet(ctx: WebUiPanelContext, view: RosterView, reload: () => void, T: Text): HTMLElement {
  const { ui } = ctx;
  const card = ui.sheet({
    title: T.rosterTitle,
    en: T.rosterEn,
    desc: T.rosterDesc,
  });

  const before = structuredClone(view.roster);
  const save: Save = (action, kind, id) => {
    void ctx
      .invoke('set', [view.roster.groups, view.roster.privates])
      .then(() => {
        ui.toast(T.saved(action));
        reload();
        void ctx.refresh();
      }, (err: unknown) => {
        // The list goes back to what is stored, and the reason stands beside the entry it is about.
        const again = sheet(ctx, { ...view, roster: before }, reload, T);
        card.el.replaceWith(again);
        failed(ctx, again.querySelector(`[data-entry="${kind}:${id}"]`) ?? again.querySelector(`[data-add="${kind}"]`) ?? again, T.failed(action, errText(err)));
      });
  };

  for (const kind of ['group', 'private'] as const) {
    card.body.append(ui.section(T.words[kind].label), list(ctx, view, kind, save, T));
  }
  return card.el;
}

function list(
  ctx: WebUiPanelContext,
  view: RosterView,
  kind: Kind,
  save: Save,
  T: Text,
): HTMLElement {
  const { ui } = ctx;
  const box = ui.h('div', 'qq-rosterlist');
  const entries = entriesOf(view.roster, kind);
  if (!entries.length) box.appendChild(ui.placeholder(T.words[kind].empty));
  for (const entry of entries) box.appendChild(card(ctx, view, kind, entry, save, T));
  box.appendChild(addRow(ctx, view, kind, save, T));
  return box;
}

function entriesOf(roster: QQRoster, kind: Kind): QQRosterEntry[] {
  return kind === 'group' ? roster.groups : roster.privates;
}

/** 号码在这份名单里已知的显示名;没有就返回 null(渲染成"等连上/等消息补全")。 */
function nameOf(view: RosterView, kind: Kind, id: number, T: Text): string | null {
  if (kind === 'group') {
    const g = view.names.groups.find((x) => x.id === id);
    return g ? `${g.name}${g.card ? T.myGroupCardParen(g.card) : ''}` : null;
  }
  const p = view.names.privates.find((x) => x.id === id);
  return p && p.name ? p.name : null;
}

function card(
  ctx: WebUiPanelContext,
  view: RosterView,
  kind: Kind,
  entry: QQRosterEntry,
  save: Save,
  T: Text,
): HTMLElement {
  const { ui } = ctx;
  const row = ui.h('div', entry.enabled ? 'qq-rcard' : 'qq-rcard off');
  row.dataset.entry = `${kind}:${entry.id}`;

  const toggle = ui.button(entry.enabled ? T.watching : T.paused, {
    size: 'sm',
    variant: entry.enabled ? 'primary' : 'plain',
    onClick: () => {
      entry.enabled = !entry.enabled;
      save(entry.enabled ? T.actionWatch : T.actionPause, kind, entry.id);
    },
  });
  toggle.title = entry.enabled ? T.pauseHint : T.watchHint;

  const idInput = ui.input({ value: String(entry.id), cls: 'mono', placeholder: T.words[kind].num });
  idInput.inputMode = 'numeric';
  idInput.addEventListener('change', () => {
    const n = Number(idInput.value.trim());
    const list = entriesOf(view.roster, kind);
    if (!Number.isInteger(n) || n <= 0) { idInput.value = String(entry.id); return; }
    if (n === entry.id) return;
    if (list.some((e) => e !== entry && e.id === n)) {
      failed(ctx, idInput, T.duplicate);
      idInput.value = String(entry.id);
      return;
    }
    const was = entry.id;
    entry.id = n;
    save(T.actionEditId, kind, was);
  }, { signal: ctx.signal });
  idInput.addEventListener('keydown', (ev: KeyboardEvent) => {
    if (ev.key === 'Enter') idInput.blur();
  }, { signal: ctx.signal });

  const known = nameOf(view, kind, entry.id, T);
  const name = ui.h(
    'span',
    'qq-rc-name',
    known ?? (kind === 'group' ? T.groupUnknown : T.privateUnknown),
  );
  name.title = name.textContent ?? '';

  const del = ui.button('', {
    size: 'sm',
    variant: 'danger',
    icon: 'trash',
    onClick: () => { void remove(ctx, view, kind, entry, save, T); },
  });
  del.title = T.deleteHint;
  del.setAttribute('aria-label', T.deleteHint);

  row.append(toggle, idInput, name, del);
  return row;
}

async function remove(
  ctx: WebUiPanelContext,
  view: RosterView,
  kind: Kind,
  entry: QQRosterEntry,
  save: Save,
  T: Text,
): Promise<void> {
  const ok = await ctx.ui.confirm({
    title: kind === 'group' ? T.deleteGroupTitle(entry.id) : T.deletePrivateTitle(entry.id),
    body: T.deleteBody,
    danger: true,
  });
  if (!ok) return;
  const list = entriesOf(view.roster, kind);
  const i = list.indexOf(entry);
  if (i >= 0) list.splice(i, 1);
  save(T.actionDelete, kind, entry.id);
}

function addRow(
  ctx: WebUiPanelContext,
  view: RosterView,
  kind: Kind,
  save: Save,
  T: Text,
): HTMLElement {
  const { ui } = ctx;
  const row = ui.h('div', 'qq-rcadd');
  row.dataset.add = kind;
  const field = ui.input({ cls: 'mono', placeholder: T.words[kind].add });
  const doAdd = (): void => {
    const n = Number(field.value.trim());
    if (!Number.isInteger(n) || n <= 0) {
      failed(ctx, field, T.invalidNumber(T.words[kind].num));
      return;
    }
    const list = entriesOf(view.roster, kind);
    if (list.some((e) => e.id === n)) {
      failed(ctx, field, T.duplicate);
      return;
    }
    list.push({ id: n, enabled: true });
    field.value = '';
    save(T.actionAdd, kind, n);
  };
  field.addEventListener('keydown', (ev: KeyboardEvent) => {
    if (ev.key === 'Enter') doAdd();
  }, { signal: ctx.signal });
  row.append(ui.h('span'), field, ui.button(T.addButton, { size: 'sm', variant: 'primary', onClick: doAdd }));
  return row;
}
