// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { createWebUi } from '../../src/web/client/ui/index.ts';
import { Lifecycle } from '../../src/web/client/core/lifecycle.ts';
import { createEventsView } from '../../src/web/client/features/core/events.ts';
import { createRunlogView } from '../../src/web/client/features/core/runlog.ts';
import { S } from '../../src/web/client/features/core/strings.ts';

let life: Lifecycle | undefined;
afterEach(() => { life?.dispose(); life = undefined; document.body.replaceChildren(); vi.unstubAllGlobals(); });
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
function setup() {
  life = new Lifecycle(() => {});
  const ui = createWebUi({ doc: document, overlayHost: document.body, signal: life.signal, memo: { get: (_: string, value: unknown) => value, set() {} } as never });
  const deps = { ui, signal: life.signal, lifecycle: life, onError() {} };
  const events = createEventsView(deps), log = createRunlogView(deps);
  document.body.append(events.el, log.el);
  return { events, log };
}

it('copies an entry from its own row, and leaves the table alone while text in it is selected', async () => {
  let entries = [{ ts: '2026-01-01T00:00:00Z', level: 'info', area: 'example', msg: 'First line', data: { n: 1 } }];
  let events = [{ cursor: 1, ts: '2026-01-01T00:00:00Z', source: 'example', type: 'notice', text: 'First event' }];
  vi.stubGlobal('fetch', async (path: string) => path === '/api/runs' ? json({ current: 'r1', runs: [{ run: 'r1' }] })
    : path.startsWith('/api/events') ? json({ events: path.includes('from=') ? events.slice(1) : events, latest: events.length }) : json(entries));
  const { events: eventsView, log } = setup(); await log.refresh(); await eventsView.init();
  expect(log.el.querySelector<HTMLElement>('summary > button')!.title).toBe(S.copyEntry);

  entries = [...entries, { ...entries[0], msg: 'Second line' }];
  events = [...events, { ...events[0], cursor: 2, text: 'Second event' }];
  const select = (node: Element | null) => { getSelection()!.selectAllChildren(node!); document.dispatchEvent(new Event('selectionchange')); };
  select(log.el.querySelector('.core-log-line'));
  log.noteLive(); await new Promise(resolve => setTimeout(resolve, 20));
  expect(log.el.textContent).not.toContain('Second line');
  const click = new MouseEvent('click', { bubbles: true, cancelable: true });
  log.el.querySelector('.core-log-line')!.dispatchEvent(click);
  expect(click.defaultPrevented).toBe(true);
  select(eventsView.el.querySelector('td.txt'));
  await vi.waitFor(() => expect(log.el.textContent).toContain('Second line'));
  await eventsView.poll();
  expect(eventsView.el.textContent).not.toContain('Second event');
  getSelection()!.removeAllRanges(); document.dispatchEvent(new Event('selectionchange'));
  expect(eventsView.el.textContent).toContain('Second event');
});
