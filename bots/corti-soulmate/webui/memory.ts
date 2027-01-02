/**
 * Persona自报的 MEMORY 0–4 分层视图与写权限矩阵。服务端逐角色、区域和操作调用 checkAccess 生成矩阵。
 */

import type {
  WebUiPanelContext,
  WebUiPanel,
} from 'cortico/web/shared/client-panel.ts';
import { autoload, dimLine } from '../../cormini/webui/shared.ts';
import type { FileOp, MemoryState } from './client.ts';
import { opsText, type Text } from './strings.ts';

const roleLabel = (T: Text, role: string): string =>
  role === 'main' ? T.roleMain : role === 'dream' ? T.roleDream : role;

const opLabels = (T: Text): Record<FileOp, string> => ({
  read: T.opRead, write: T.opWrite, append: T.opAppend, rename: T.opRename, delete: T.opDelete,
});

export const memoryPanel: WebUiPanel = {
  mount(ctx: WebUiPanelContext) {
    const T = opsText(ctx.language);
    autoload<MemoryState>(ctx, {
      loading: T.memoryLoading,
      failed: T.memoryFailed,
      load: () => ctx.invoke<MemoryState>('state'),
      render: (st) => [tiersCard(ctx, st), memoCard(ctx, st), matrixCard(ctx, st)],
    });
  },
};

// ---------------------------------------------------------------------------

function tiersCard(ctx: WebUiPanelContext, st: MemoryState): HTMLElement {
  const { ui } = ctx;
  const T = opsText(ctx.language);
  const card = ui.sheet({
    title: T.tiersTitle,
    en: 'MEMORY 0–4',
  });
  const table = ui.table({ head: [T.tierLevel, T.tierHolds, T.tierNow] });
  for (const t of st.tiers) {
    table.addRow([
      { text: `${t.id} ${t.title}`, cls: 'mono' },
      { text: t.detail, cls: 'txt' },
      { text: t.live, cls: 'mono' },
    ]);
  }
  card.body.appendChild(table.el);
  return card.el;
}

function memoCard(ctx: WebUiPanelContext, st: MemoryState): HTMLElement {
  const { ui } = ctx;
  const T = opsText(ctx.language);
  const { memo } = st;
  const card = ui.sheet({
    title: T.memoTitle,
    en: 'resident / active / archived',
    desc: T.memoDesc,
  });

  card.body.appendChild(ui.statgrid([
    { k: T.memoResident, v: memo.resident.length, unit: `/ ${memo.residentCap}`, accent: true },
    { k: 'active/', v: memo.active.length, unit: `/ ${memo.activeCap}` },
    { k: 'archived/', v: memo.archived, unit: T.memoArchivedUnit },
  ]));

  card.body.appendChild(ui.section(T.residentSection));
  card.body.appendChild(fileList(ctx, memo.resident, T.residentEmpty));
  card.body.appendChild(ui.section(T.activeSection));
  card.body.appendChild(fileList(ctx, memo.active, T.activeEmpty));
  card.body.appendChild(dimLine(ctx, T.archivedNote(memo.archived)));
  return card.el;
}

function fileList(ctx: WebUiPanelContext, names: string[], empty: string): HTMLElement {
  const { ui } = ctx;
  if (!names.length) return ui.placeholder(empty);
  const box = ui.h('div', 'chips ct-chips');
  for (const n of names) box.appendChild(ui.chip(n));
  return box;
}

// ---------------------------------------------------------------------------

function matrixCard(ctx: WebUiPanelContext, st: MemoryState): HTMLElement {
  const { ui } = ctx;
  const T = opsText(ctx.language);
  const { matrix } = st;
  const card = ui.sheet({
    title: T.matrixTitle,
    en: 'permissions',
    desc: T.matrixDesc,
  });

  const table = ui.table({
    head: [T.zone, ...matrix.roles.map((r) => roleLabel(T, r))],
  });
  for (const row of matrix.rows) {
    table.addRow([
      { text: row.label, cls: 'txt' },
      ...row.cells.map((cell) => ({ el: cellNode(ctx, cell) })),
    ]);
  }
  card.body.appendChild(table.el);
  return card.el;
}

/** 悬停说明使用工具返回的拒绝原因。 */
function cellNode(ctx: WebUiPanelContext, cell: { allowed: FileOp[]; denied: Array<{ op: FileOp; reason: string }> }): HTMLElement {
  const { ui } = ctx;
  const T = opsText(ctx.language);
  const box = ui.h('div', 'chips');
  const writable = cell.allowed.filter((op) => op !== 'read');
  if (!writable.length) {
    box.appendChild(ui.pill(T.readOnly, 'off'));
  } else {
    for (const op of writable) box.appendChild(ui.pill(opLabels(T)[op], 'on'));
  }
  if (cell.denied.length) {
    box.title = cell.denied.map((d) => T.deniedReason(opLabels(T)[d.op], d.reason)).join('\n');
  }
  return box;
}
