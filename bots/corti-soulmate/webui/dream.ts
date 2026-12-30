/**
 * 手动交接面板，通过 provider invoke 触发 bot 声明的动作，并读取该动作的状态。后台梦整理由 bot 负责。
 */

import type {
  WebUiPanelContext,
  WebUiPanel,
} from 'cortico/web/shared/client-panel.ts';
import { autoload, errText, setMsg } from '../../cormini/webui/shared.ts';
import type { DreamState, DreamTriggered } from './client.ts';
import { opsText } from './strings.ts';

const POLL_MS = 4000;

export const dreamPanel: WebUiPanel = {
  mount(ctx: WebUiPanelContext) {
    const T = opsText(ctx.language);
    autoload<DreamState>(ctx, {
      loading: T.dreamLoading,
      failed: T.dreamFailed,
      load: () => ctx.invoke<DreamState>('state'),
      render: (st) => [card(ctx, st)],
    });
  },
};

function card(ctx: WebUiPanelContext, initial: DreamState): HTMLElement {
  const { ui } = ctx;
  const T = opsText(ctx.language);
  const sheet = ui.sheet({
    title: T.dreamTitle,
    en: 'handoff, dream',
    desc: T.dreamDesc,
  });

  const pills = ui.rowbar();
  const dreamPill = ui.pill('—', 'plain');
  pills.append(ui.h('span', 'ct-dim', T.dream), dreamPill, ui.h('span', 'grow'));

  const msg = ui.msgline('');
  const trigger = ui.button(T.dreamRun, {
    variant: 'primary',
    onClick: () => { void fire(); },
  });
  const bar = ui.actions();
  bar.append(msg, ui.h('span', 'grow'), trigger);

  sheet.body.append(pills, bar);

  const paint = (st: DreamState): void => {
    dreamPill.textContent = st.dreaming ? T.dreamActive : T.dreamIdle;
    dreamPill.className = `pill ${st.dreaming ? 'on' : 'off'}`;
    trigger.disabled = st.dreaming;
    trigger.textContent = st.dreaming ? T.dreamRunning : T.dreamRun;
  };
  paint(initial);

  const fire = async (): Promise<void> => {
    trigger.disabled = true;
    try {
      const out = await ctx.invoke<DreamTriggered>('trigger');
      setMsg(msg, out.message, !out.ok);
      paint(out.state);
    } catch (err) {
      setMsg(msg, T.dreamRunFailed(errText(err)), true);
      trigger.disabled = false;
    }
  };

  ctx.interval(() => {
    void ctx.invoke<DreamState>('state').then(
      (st) => { if (!ctx.signal.aborted) paint(st); },
      () => { /* 请求失败时保留上次状态。 */ },
    );
  }, POLL_MS);

  return sheet.el;
}
