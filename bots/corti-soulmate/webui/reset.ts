/** 统一重置面板：先回滚工作区，再按服务端清单清除存储，session 最后重建。清单不完整时禁止执行。 */

import type {
  WebUiPanelContext,
  WebUiPanel,
} from 'cortico/web/shared/client-panel.ts';
import { autoload, errText, gitLine, mark, setMsg } from '../../cormini/webui/shared.ts';
import type { ResetResult, ResetState } from './client.ts';
import { opsText } from './strings.ts';

export const resetPanel: WebUiPanel = {
  mount(ctx: WebUiPanelContext) {
    const T = opsText(ctx.language);
    autoload<ResetState>(ctx, {
      loading: T.resetLoading,
      failed: T.resetUnavailable,
      load: () => ctx.invoke<ResetState>('state'),
      render: (st, reload) => [runCard(ctx, st, reload), scopeCard(ctx, st)],
    });
  },
};

function runCard(ctx: WebUiPanelContext, st: ResetState, reload: () => void): HTMLElement {
  const { ui } = ctx;
  const T = opsText(ctx.language);
  const card = ui.sheet({
    title: T.resetTitle,
    en: 'rollback, clear all',
    desc: T.resetDesc,
  });

  const bar = ui.rowbar();
  bar.append(ui.pill(gitLine(st.status, ctx.language), st.status.repo ? 'on' : 'off'), ui.h('span', 'grow'));
  card.body.appendChild(bar);

  if (!st.ready) {
    card.body.appendChild(ui.placeholder(st.reason ?? T.resetNotReady));
    return card.el;
  }
  if (!st.checkpoints.length) {
    card.body.appendChild(ui.placeholder(T.resetNoCheckpoint));
    return card.el;
  }

  const pick = ui.select({
    options: st.checkpoints.map((c) => ({
      value: c.name,
      label: T.checkpointOption(c.name, c.hash, c.message),
    })),
  });
  const msg = ui.msgline('');
  const run = ui.button(T.resetRun, {
    variant: 'danger',
    onClick: () => { void execute(ctx, pick.value, msg, run, reload); },
  });
  const line = ui.actions();
  line.append(msg, ui.h('span', 'grow'), run);
  card.body.append(ui.field(T.rollbackTo, pick), line);
  return card.el;
}

async function execute(
  ctx: WebUiPanelContext,
  checkpoint: string,
  msg: HTMLElement,
  btn: HTMLButtonElement,
  reload: () => void,
): Promise<void> {
  const { ui } = ctx;
  const T = opsText(ctx.language);
  const first = await ui.confirm({
    title: T.resetConfirmTitle(checkpoint),
    body: T.resetConfirmBody,
    danger: true,
  });
  if (!first) return;
  const second = await ui.confirm({
    title: T.confirmAgain,
    body: T.rollbackAgainBody(checkpoint),
    danger: true,
  });
  if (!second) return;

  const busy = ui.busy(T.resetting, T.resettingBody);
  btn.disabled = true;
  try {
    const out = await ctx.invoke<ResetResult>('run', [checkpoint]);
    const bad = out.results.filter((r) => !r.ok);
    setMsg(msg, T.resetDone(out.persona, out.results.length, bad.map((r) => r.key)), bad.length > 0, mark(ctx, !bad.length));
    if (bad.length) {
      const list = ui.h('ul', 'ct-results');
      for (const r of out.results) {
        const item = ui.h('li', r.ok ? 'is-ok' : 'is-bad');
        item.append(ui.icon(r.ok ? 'check' : 'alert'), ui.h('span', null, T.itemResult(r.key, r.result)));
        list.appendChild(item);
      }
      ui.drawer(T.resetResults, list);
    }
    reload();
  } catch (err) {
    setMsg(msg, T.resetFailed(errText(err)), true);
  } finally {
    busy.dispose();
    btn.disabled = false;
  }
}

function scopeCard(ctx: WebUiPanelContext, st: ResetState): HTMLElement {
  const { ui } = ctx;
  const T = opsText(ctx.language);
  const card = ui.sheet({
    title: T.scopeTitle,
    en: 'storage parts',
    desc: T.scopeDesc,
  });
  if (!st.parts.length) {
    card.body.appendChild(ui.placeholder(T.scopeEmpty));
    return card.el;
  }
  const table = ui.table({ head: [T.colItem, T.colPlace, T.colAfter] });
  for (const p of st.parts) {
    const name = ui.h('span', null, p.label);
    const cell = ui.h('div', 'ct-cellops');
    cell.append(name);
    if (p.danger) cell.appendChild(ui.pill(T.irreversible, 'off'));
    table.addRow([
      { el: cell },
      { text: p.location ?? (p.kind === 'memory' ? T.inMemory : '—'), cls: 'mono' },
      { text: p.note ?? '—', cls: 'txt' },
    ]);
  }
  card.body.appendChild(table.el);
  return card.el;
}
