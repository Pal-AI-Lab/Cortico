/**
 * 工作区、人物档案与宪法的记忆概览。
 */

import type {
  WebUiPanelContext,
  WebUiPanel,
} from 'cortico/web/shared/client-panel.ts';
import { autoload, dimLine } from '../../cormini/webui/shared.ts';
import { memoryText } from './strings.ts';

export interface ViewerArchive {
  source: string;
  path: string;
  summary: string;
}

export interface MemoryState {
  workspaceFiles: number;
  topLevel: string[];
  constitutionChars: number;
  viewers: {
    total: number;
    bySource: Array<{ source: string; count: number }>;
    archives: ViewerArchive[];
    truncated: boolean;
  };
  note: string;
}

export const memoryPanel: WebUiPanel = {
  mount(ctx: WebUiPanelContext) {
    const T = memoryText(ctx.language);
    autoload<MemoryState>(ctx, {
      loading: T.loading,
      failed: T.failed,
      load: () => ctx.invoke<MemoryState>('state'),
      render: (st) => [overviewCard(ctx, st), viewersCard(ctx, st), noteCard(ctx, st)],
    });
  },
};

function overviewCard(ctx: WebUiPanelContext, st: MemoryState): HTMLElement {
  const { ui } = ctx;
  const T = memoryText(ctx.language);
  const card = ui.sheet({
    title: T.workspaceTitle,
    en: 'workspace/',
    desc: T.workspaceDesc,
  });
  card.body.appendChild(ui.statgrid([
    { k: T.files, v: st.workspaceFiles, unit: T.filesUnit, accent: true },
    { k: T.archives, v: st.viewers.total, unit: T.archivesUnit },
    { k: T.constitution, v: st.constitutionChars, unit: T.charsUnit },
  ]));
  if (st.topLevel.length) {
    const box = ui.h('div', 'chips ct-chips');
    for (const name of st.topLevel) box.appendChild(ui.chip(name));
    card.body.appendChild(box);
  } else {
    card.body.appendChild(ui.placeholder(T.empty));
  }
  return card.el;
}

function viewersCard(ctx: WebUiPanelContext, st: MemoryState): HTMLElement {
  const { ui } = ctx;
  const T = memoryText(ctx.language);
  const card = ui.sheet({
    title: T.archives,
    en: 'viewers/<source>/<ID>.md',
    desc: T.viewersDesc,
  });
  if (st.viewers.bySource.length) {
    card.body.appendChild(ui.statgrid(
      st.viewers.bySource.map((s) => ({ k: s.source, v: s.count, unit: T.archivesUnit })),
    ));
  }
  if (!st.viewers.archives.length) {
    card.body.appendChild(ui.placeholder(T.noArchives));
    return card.el;
  }
  const table = ui.table({ head: [T.colArchive, T.colSummary] });
  for (const a of st.viewers.archives) {
    table.addRow([
      { text: a.path, cls: 'mono' },
      { text: a.summary || T.emptySummary, cls: 'txt' },
    ]);
  }
  card.body.appendChild(table.el);
  if (st.viewers.truncated) {
    card.body.appendChild(dimLine(ctx, T.truncated(st.viewers.archives.length)));
  }
  return card.el;
}

function noteCard(ctx: WebUiPanelContext, st: MemoryState): HTMLElement {
  const { ui } = ctx;
  const T = memoryText(ctx.language);
  const card = ui.sheet({
    title: T.noteTitle,
    en: 'prefix note',
    desc: T.noteDesc,
  });
  card.body.appendChild(ui.h('pre', 'mono ct-note', st.note));
  return card.el;
}
