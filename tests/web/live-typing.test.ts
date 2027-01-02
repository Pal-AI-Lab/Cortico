// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Lifecycle } from '../../src/web/client/core/lifecycle.ts';
import { createTimeline } from '../../src/web/client/features/live/timeline.ts';
import { createWebUi } from '../../src/web/client/ui/index.ts';

type Any = any;

const TEXT = '字'.repeat(400);
let life: Lifecycle, now: number, frames: FrameRequestCallback[];
const frame = (ms: number) => { now += ms; for (const run of frames.splice(0)) run(now); };
const shown = () => document.querySelector('.think-body')!.textContent!.length;

beforeEach(() => {
  now = 1000; frames = [];
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => frames.push(run));
  vi.stubGlobal('cancelAnimationFrame', () => {});
  vi.stubGlobal('matchMedia', (media: string) => ({ media, matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  life = new Lifecycle((error: unknown) => { throw error; });
});
afterEach(() => { life.dispose(); document.body.replaceChildren(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function think() {
  const ui = createWebUi({ doc: document, overlayHost: document.body, signal: life.signal, memo: { get: (_: Any, fallback: Any) => fallback, set() {} } } as Any);
  const timeline = createTimeline({ ui, lifecycle: life, signal: life.signal });
  document.body.append(timeline.el);
  timeline.append({ context: { responseId: 'one' }, item: { type: 'reasoning', id: 'r', summary: [], content: [{ type: 'reasoning_text', text: TEXT }] } } as Any, 0, true);
}

it('types as much in the same time on a fast screen as on a slow one', () => {
  think();
  for (let i = 0; i < 5; i++) frame(50);
  const slow = shown();
  document.body.replaceChildren(); frames = [];
  think();
  for (let i = 0; i < 50; i++) frame(5);
  expect(slow).toBeGreaterThan(0);
  expect(slow).toBeLessThan(TEXT.length);
  expect(shown()).toBe(slow);
  frame(10_000);
  expect(shown()).toBe(TEXT.length);
});

it('shows the whole text at once where motion is low', () => {
  vi.stubGlobal('matchMedia', (media: string) => ({ media, matches: true, addEventListener() {}, removeEventListener() {} }));
  think(); frame(1);
  expect(shown()).toBe(TEXT.length);
});
