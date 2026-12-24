/**
 * Reasoning group of one endpoint: the replay form with the probe that determines it, and, for
 * plaintext replay only, the synthetic reasoning. Edits go to the endpoint being edited; the endpoint
 * comes from `ctx.scope.instance`.
 */
import type { WebUiPanel, WebUiPanelContext } from '../../../web/shared/client-panel.ts';
import type { DetectResult, ProbeOutcome, ReasoningPanelState } from './server.ts';
import { pick } from '../../../core/language.ts';
import { panel } from '../strings.ts';

const errText = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export const reasoningPanel: WebUiPanel = {
  mount: async (ctx: WebUiPanelContext) => {
    const { ui, root } = ctx;
    const S = pick(ctx.language, panel);
    const name = ctx.scope.instance;
    const option = (key: string) => `providers.${name}.options.${key}`;
    const labels: Record<string, string> = { encrypted: S.encrypted, plaintext: S.plaintext };
    const notice = (anchor: Element, text: string, tone: 'ok' | 'bad' = 'bad'): void => {
      if (ctx.notice) ctx.notice(anchor, text, tone); else ui.toast(text, tone);
    };

    const outcome = (probe: ProbeOutcome | undefined): string =>
      !probe ? S.skipped : probe.ok ? S.accepted : S.rejected(probe.status, probe.error);

    async function detect(button: HTMLButtonElement): Promise<void> {
      const release = ui.disable(button);
      try {
        const result = await ctx.invoke<DetectResult>('detect', [{ name }]);
        if (ctx.signal.aborted) return;
        if (result.verdict) {
          await load();
          notice(root.querySelector('button')!, S.applied(labels[result.verdict]), 'ok');
        } else notice(button, S.undetermined(outcome(result.bare), outcome(result.withReasoning)));
      } catch (error) {
        if (!ctx.signal.aborted) notice(button, errText(error));
      } finally {
        release.dispose();
      }
    }

    async function load(): Promise<void> {
      const state = await ctx.invoke<ReasoningPanelState>('state', [{ name }]);
      if (ctx.signal.aborted) return;
      const { group, values } = state.config[0];
      const save = (control: Element, key: string, value: string | boolean): void => {
        void ctx.setConfig(group.id, { [option(key)]: value }).catch((error: unknown) => notice(control, errText(error)));
      };
      /** A field with the title and help its declaration gives. */
      const field = (key: string, control: HTMLElement, beside?: HTMLElement): HTMLElement => {
        const property = group.schema.properties[option(key)];
        control.setAttribute('aria-label', property.title);
        const box = ui.h('div');
        const row = ui.field(property.title, control);
        if (beside) {
          const line = ui.h('div', 'connection-model-row');
          line.append(row, beside);
          box.append(line);
        } else box.append(row);
        if (property.description) box.append(ui.h('p', 'tdesc', property.description));
        return box;
      };

      const replay = ui.select({
        value: values[option('reasoningReplay')] === 'plaintext' ? 'plaintext' : 'encrypted',
        options: Object.entries(labels).map(([value, label]) => ({ value, label })),
        onChange: (value) => { save(replay, 'reasoningReplay', value); show(); },
      });
      const test = ui.button(S.detect, { onClick: () => void detect(test) });
      const send = ui.select({
        value: String(values[option('sendSyntheticReasoning')] !== false),
        options: [{ value: 'true', label: S.on }, { value: 'false', label: S.off }],
        onChange: (value) => { save(send, 'sendSyntheticReasoning', value === 'true'); show(); },
      });
      const text = ui.input({
        value: String(values[option('syntheticReasoningText')] ?? ''),
        onInput: (value) => save(text, 'syntheticReasoningText', value.trim()),
      });
      const sendField = field('sendSyntheticReasoning', send);
      const textField = field('syntheticReasoningText', text);
      /** Encrypted replay sends no synthetic reasoning; without any there is no text to write. */
      const show = (): void => {
        sendField.hidden = replay.value !== 'plaintext';
        textField.hidden = sendField.hidden || send.value !== 'true';
      };
      show();
      root.replaceChildren(field('reasoningReplay', replay, test), sendField, textField);
    }

    try {
      await load();
    } catch (error) {
      if (!ctx.signal.aborted) root.replaceChildren(ui.msgline(errText(error), true));
    }
  },
};
