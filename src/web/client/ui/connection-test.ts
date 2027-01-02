/**
 * What a test of a model connection says: beside its button that it runs and that it passed; why it failed opens in a
 * popover at the button.
 */
import { joined } from '../core/punctuation.ts';
import type { WebUi } from '../../shared/client-panel.ts';
import { errText } from './errors.ts';
import { actionProblem } from './problem.ts';
import { S } from './strings.ts';

export interface TestResult { ok: boolean; ms: number | null; why: string | null; /** Read after the time of a test that passed. */ detail?: string }

export interface ConnectionTest {
  /** Goes beside the button. */
  status: HTMLElement;
  /** Takes back what is shown, and leaves a test still running unsaid: what it tested is no longer what is there. */
  clear(): void;
  /**
   * Runs `test` with `button` disabled and shows how it went. `busy` replaces what is shown while it runs. With `quiet`, a test
   * that passed is left for the caller to say.
   * Null when it was left (`signal`) or cleared meanwhile, and then nothing is shown.
   */
  run(button: HTMLButtonElement, test: () => Promise<TestResult>, words?: { busy?: string; quiet?: boolean; signal?: AbortSignal }): Promise<TestResult | null>;
}

export function connectionTest(ui: WebUi, doc: Document, signal: AbortSignal): ConnectionTest {
  const status = ui.h('span', 'connection-test inline-status');
  status.setAttribute('role', 'status');
  const problem = actionProblem(ui, doc, signal);
  const show = (text: string, ok = false) => { status.textContent = text; status.classList.toggle('is-ok', ok); };
  let current = 0;
  let running: HTMLButtonElement | null = null;
  return {
    status,
    clear() { current++; show(''); if (running) running.disabled = false; running = null; },
    async run(button, test, words = {}) {
      const mine = ++current;
      running = button;
      button.disabled = true;
      show(words.busy ?? S.testing);
      const left = () => signal.aborted || !!words.signal?.aborted || mine !== current;
      try {
        const result = await test().catch((err: unknown): TestResult => ({ ok: false, ms: null, why: errText(err) }));
        if (mine === current) show('');
        if (left()) return null;
        if (result.ok) { if (!words.quiet) show(joined(S.testOk(result.ms), result.detail), true); }
        else problem(button, S.testFailed(result.why ?? ''));
        return result;
      } finally { if (mine === current) { button.disabled = false; running = null; } }
    },
  };
}
