/**
 * 存档点面板管理 persona 仓库的 git tag，属于 bot 的运维控制面。
 * 回滚与 reset 共用统一重置事务：回滚 persona 并清空 core 存储，执行前需要两道确认。
 */

import type {
  WebUiPanelContext,
  WebUiPanel,
} from 'cortico/web/shared/client-panel.ts';
import { autoload, errText, gitLine, mark, setMsg, stamp } from '../../cormini/webui/shared.ts';
import type {
  Applied, CheckpointEntry, CheckpointsState, ResetResult,
} from './client.ts';
import { opsText } from './strings.ts';

/** 出厂基线不能删(服务端也会拦,这里先把按钮省掉)。 */
const BASELINE = 'checkpoint0';

export const checkpointsPanel: WebUiPanel = {
  mount(ctx: WebUiPanelContext) {
    const T = opsText(ctx.language);
    autoload<CheckpointsState>(ctx, {
      loading: T.checkpointsLoading,
      failed: T.checkpointsFailed,
      load: () => ctx.invoke<CheckpointsState>('state'),
      render: (st, reload) => [listCard(ctx, st, reload), createCard(ctx, reload)],
    });
  },
};

function listCard(
  ctx: WebUiPanelContext,
  st: CheckpointsState,
  reload: () => void,
): HTMLElement {
  const { ui } = ctx;
  const T = opsText(ctx.language);
  const card = ui.sheet({
    title: T.checkpointsTitle,
    en: 'git tag',
    desc: T.checkpointsDesc,
  });

  const bar = ui.rowbar();
  bar.append(
    ui.pill(gitLine(st.status, ctx.language), st.status.repo ? 'on' : 'off'),
    ui.h('span', 'grow'),
    ui.button(T.refresh, { size: 'sm', icon: 'refresh', onClick: reload }),
  );
  card.body.appendChild(bar);

  const msg = ui.msgline('');

  if (!st.checkpoints.length) {
    card.body.appendChild(ui.placeholder(
      st.status.repo ? T.noCheckpoints : T.noRepoYet,
    ));
    card.body.appendChild(msg);
    return card.el;
  }

  const table = ui.table({ head: [T.colName, T.colCommit, T.colTime, T.colNote, ''] });
  for (const c of st.checkpoints) {
    table.addRow([
      { text: c.name, cls: 'mono' },
      { text: c.hash, cls: 'mono' },
      { text: stamp(c.date), cls: 'mono' },
      { text: c.message || '—', cls: 'txt' },
      { el: rowActions(ctx, c, msg, reload) },
    ]);
  }
  card.body.append(table.el, msg);
  return card.el;
}

function rowActions(
  ctx: WebUiPanelContext,
  c: CheckpointEntry,
  msg: HTMLElement,
  reload: () => void,
): HTMLElement {
  const { ui } = ctx;
  const T = opsText(ctx.language);
  const bar = ui.rowbar();
  const roll = ui.button(T.rollbackHere, {
    size: 'sm',
    variant: 'danger',
    onClick: () => { void rollback(ctx, c.name, msg, reload, roll); },
  });
  bar.appendChild(roll);
  if (c.name !== BASELINE) {
    bar.appendChild(ui.button(T.remove, {
      size: 'sm',
      onClick: () => { void remove(ctx, c.name, msg, reload); },
    }));
  }
  return bar;
}

async function remove(
  ctx: WebUiPanelContext,
  name: string,
  msg: HTMLElement,
  reload: () => void,
): Promise<void> {
  const T = opsText(ctx.language);
  const ok = await ctx.ui.confirm({
    title: T.removeTitle(name),
    body: T.removeBody,
  });
  if (!ok) return;
  try {
    const out = await ctx.invoke<Applied<CheckpointsState>>('remove', [name]);
    setMsg(msg, out.result, false, mark(ctx, true));
    reload();
  } catch (err) {
    setMsg(msg, T.removeFailed(errText(err)), true);
  }
}

/**
 * 回滚前进行两道确认：先说明操作范围，再确认清空当前经历。
 */
async function rollback(
  ctx: WebUiPanelContext,
  name: string,
  msg: HTMLElement,
  reload: () => void,
  btn: HTMLButtonElement,
): Promise<void> {
  const { ui } = ctx;
  const T = opsText(ctx.language);
  const first = await ui.confirm({
    title: T.rollbackTitle(name),
    body: T.rollbackBody,
    danger: true,
  });
  if (!first) return;
  const second = await ui.confirm({
    title: T.confirmAgain,
    body: T.rollbackAgainBody(name),
    danger: true,
  });
  if (!second) return;

  const busy = ui.busy(T.resetting, T.resettingBody);
  btn.disabled = true;
  try {
    const out = await ctx.invoke<ResetResult>('rollback', [name]);
    const bad = out.results.filter((r) => !r.ok);
    setMsg(msg, T.resetDone(out.persona, out.results.length, bad.map((r) => r.key)), bad.length > 0, mark(ctx, !bad.length));
    reload();
  } catch (err) {
    setMsg(msg, T.resetFailed(errText(err)), true);
  } finally {
    busy.dispose();
    btn.disabled = false;
  }
}

function createCard(ctx: WebUiPanelContext, reload: () => void): HTMLElement {
  const { ui } = ctx;
  const T = opsText(ctx.language);
  const card = ui.sheet({
    title: T.createTitle,
    en: 'tag',
    desc: T.createDesc,
  });
  const name = ui.input({ placeholder: T.namePlaceholder, cls: 'mono' });
  const note = ui.input({ placeholder: T.notePlaceholder });
  const msg = ui.msgline('');
  const create = ui.button(T.create, {
    variant: 'primary',
    onClick: () => {
      const n = name.value.trim();
      if (!n) { setMsg(msg, T.needName, true); return; }
      const busy = ui.disable(create, name, note);
      void ctx.invoke<Applied<CheckpointsState>>('create', [n, note.value.trim()])
        .then(
          (out) => {
            setMsg(msg, out.result, false, mark(ctx, true));
            name.value = '';
            note.value = '';
            reload();
          },
          (err: unknown) => { setMsg(msg, T.createFailed(errText(err)), true); },
        )
        .finally(() => { busy.dispose(); });
    },
  });
  const bar = ui.actions();
  bar.append(msg, ui.h('span', 'grow'), create);
  card.body.append(ui.field(T.colName, name), ui.field(T.colNote, note), bar);
  return card.el;
}
