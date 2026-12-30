import { joined } from '../../core/punctuation.ts';
import { errText } from '../../ui/errors.ts';
import { actionProblem, listProblem, readFeedback } from '../../ui/problem.ts';
import { pageIntro } from '../../ui/page.ts';
import { pageSheet } from '../../ui/page-sheet.ts';
import { pageTabs } from '../../ui/page-tabs.ts';
import { mountExtensionContent, type ExtensionController } from '../extensions/index.ts';
import { icon } from '../../ui/icons.ts';
import { notice } from '../../ui/index.ts';
import { freeName, isNewDraft, newDraftId, providerDrafts } from './drafts.ts';
import type { FeatureContext, FrameworkFeature } from '../feature.ts';
import { get, post } from '../../core/api.ts';
import { validateProviderName } from '../../../../providers/name.ts';
import { S } from './strings.ts';
import { connectionPath, type HubState, type Connection, type Module, type Detail, type Editing } from './types.ts';
import { mountDetail, snapshot, type DetailController } from './detail.ts';
import { dragList, moveGap, settledBox } from '../../core/drag.ts';
import { measureReflow, motionTiming, slideFrom } from '../../core/motion.ts';

/** How often the card list re-reads other deployments' usage. */
const USAGE_REFRESH_MS = 5000;
export function mountProviders(ctx: FeatureContext): void {
  const { root, ui, router, signal } = ctx;
  const intro = pageIntro(ui, S.pageTitle);
  const settings = ui.h('div', 'provider-settings');
  const market = ui.h('div', 'provider-market');
  const started = new Set<string>();
  let catalog: ExtensionController | undefined;
  let current: 'settings' | 'market' | undefined;
  const tabs = pageTabs(root.ownerDocument, signal, [
    { value: 'settings', label: S.settingsTab },
    ...(ctx.capabilities.extensions ? [{ value: 'market', label: S.marketTab }] : []),
  ], { onSelect: value => router.navigate(router.route.segments, value === 'market' ? { view: 'market' } : undefined) });
  intro.classList.add('provider-intro');
  intro.append(tabs.el);
  root.append(intro, settings, market);
  // A package's information opens as a page over the market; leaving the market closes it.
  const detailSheet = ctx.capabilities.extensions ? pageSheet(root.ownerDocument, signal, market, 'provider-detail-page') : undefined;
  if (detailSheet) ctx.lifecycle.own(router.onChange(() => { if (router.route.query.view !== 'market') detailSheet.close(); }));
  // Installs and removals take effect after a restart: the restart control sits in every provider's
  // editor, under its type, while one waits. The market is mounted at once to know that, and reads its
  // catalog when first shown.
  const restartRow = ui.h('div', 'connection-restart');
  const restartRoot = ui.h('div', 'connection-restart-control'), restartStatus = ui.h('span', 'connection-restart-status');
  restartRow.append(restartRoot, ui.h('span', 'connection-restart-note', S.restartPending), restartStatus);
  if (detailSheet) {
    started.add('market');
    catalog = mountExtensionContent({ ...ctx, root: market, route: router.route }, 'provider', detailSheet.page, {
      restartRoot, restartStatus, deferCatalog: true,
      beforeReload: () => {}, onLoadError: () => {}, onChange: () => {}, onAdded: () => {}, onRemoved: () => {}, onUpdates: () => {},
      reveal: name => catalog?.details(name),
    });
  }
  const show = () => {
    if (signal.aborted || router.route.segments[0] !== 'providers') return;
    const next = router.route.query.view === 'market' && ctx.capabilities.extensions ? 'market' : 'settings';
    if (current === next) return;
    current = next;
    settings.hidden = next !== 'settings';
    market.hidden = next !== 'market';
    tabs.setValue(next);
    if (next === 'market') catalog?.activate();
    if (started.has(next)) return;
    started.add(next);
    const child = { ...ctx, root: settings, route: router.route };
    const load = async (): Promise<void> => {
      settings.replaceChildren();
      try { await mountConnections(child, restartRow); }
      catch (error) {
        if (!signal.aborted) settings.replaceChildren(listProblem(root.ownerDocument, errText(error), load));
      }
    };
    void load();
  };
  ctx.lifecycle.own(router.onChange(show));
  show();
}

async function mountConnections(ctx: FeatureContext, restartNotice: HTMLElement): Promise<void> {
  const { ui, root } = ctx;
  const report = ui.msgline('', true);
  const layout = ui.h('div', 'connection-hub');
  const index = ui.h('div', 'connection-index');
  const cards = ui.h('div', 'connection-cards');
  const detailRoot = ui.h('div', 'connection-detail');
  layout.append(index, detailRoot); root.append(layout);
  const opts = { signal: ctx.signal };
  let state = await get<HubState>('/api/providers', opts);
  state.providers.sort((a, b) => Number(b.name === state.active) - Number(a.name === state.active));
  const modules = await get<Module[]>('/api/provider-modules', opts);
  if (ctx.signal.aborted) return;
  const problem = actionProblem(ui, root.ownerDocument, ctx.signal);
  const drafts = providerDrafts(root.ownerDocument.defaultView!.localStorage, state.scope);
  let selected = '';
  /** The new cards not saved yet, by id, oldest first; a key typed in one is kept here only. */
  const newDrafts = new Map<string, Editing>();
  for (const id of drafts.newIds()) { const draft = drafts.get(id); if (draft) newDrafts.set(id, draft); }
  /** Keys typed for saved connections and not saved yet, by name; like a new card's, they are kept here only. */
  const typedKeys = new Map<string, string>();
  const draftOf = (name: string): Editing | null => { const draft = drafts.get(name); return draft && { ...draft, secretValue: typedKeys.get(name) ?? '' }; };
  const invalid = new Set<string>();
  let controller: DetailController | null = null;
  let renderId = 0;
  interface CardNode {
    el: HTMLElement; title: HTMLElement; kind: HTMLElement; model: HTMLElement;
    /** The round mark at the top right: a problem (another running bot's use among them), a draft, current, or the way to make it current. */
    state: HTMLButtonElement; copy: HTMLButtonElement;
  }
  const nodes = new Map<string, CardNode>();
  const rows = new Map<string, Connection>();
  const doc = root.ownerDocument;
  const run = (work: () => Promise<unknown>, anchor?: HTMLElement) => { void work().catch(error => problem(anchor, errText(error))); };
  // 卡片的先后由用户拖动决定，按部署记在本机；没排过时沿用列表本来的顺序。
  const orderKey = `cortico.provider-order.v1:${state.scope}`;
  const storage = root.ownerDocument.defaultView!.localStorage;
  const readOrder = (): string[] | null => { try { const saved = JSON.parse(storage.getItem(orderKey) ?? 'null'); return Array.isArray(saved) ? saved.filter((name): name is string => typeof name === 'string') : null; } catch { return null; } };
  const writeOrder = (names: readonly string[]) => { try { storage.setItem(orderKey, JSON.stringify(names)); } catch { /* Storage may be unavailable. */ } };
  /** A saved card keeps the place its draft had: a new one goes first, a renamed one stays where it was. */
  const keepPlace = (from: string, to: string) => {
    const names = readOrder() ?? movable().map(card => card.dataset.provider!);
    const at = names.indexOf(from);
    if (isNewDraft(from) || at < 0) names.unshift(to); else names[at] = to;
    writeOrder([...new Set(names)]);
  };
  /** The card being dragged, which stays put while the list repaints. */
  let dragged: HTMLElement | null = null;
  const fallback = () => state.providers.find(item => item.name === state.active)?.name || state.providers[0]?.name || '';
  /** Cards that appear or go reflow like the World lists (see measureReflow); a card's lifted copy is not a card. */
  const cardKey = (el: HTMLElement) => el.classList.contains('connection-drag-copy') ? undefined : el.dataset.provider;
  function paint() {
    const reflow = measureReflow(cards, ':scope > .connection-card', cardKey);
    paintCards(); placeCards();
    reflow.play();
  }
  /** Puts the cards in the saved order, the new ones first; cards new to it keep their place after the rest. */
  function placeCards() {
    const order = readOrder();
    if (!order || dragged) return;
    const rank = new Map(order.map((name, index) => [name, index]));
    const all = [...cards.querySelectorAll<HTMLElement>(':scope > .connection-card:not(.connection-drag-copy)')];
    const sorted = [...all].sort((a, b) => Number(isNewDraft(b.dataset.provider!)) - Number(isNewDraft(a.dataset.provider!))
      || (rank.get(a.dataset.provider!) ?? order.length + all.indexOf(a)) - (rank.get(b.dataset.provider!) ?? order.length + all.indexOf(b)));
    let cursor = cards.firstElementChild;
    for (const el of sorted) { if (el === cursor) { cursor = cursor.nextElementSibling; continue; } cards.insertBefore(el, cursor); }
  }
  function paintCards() {
    report.textContent = state.active && !state.providers.some(item => item.name === state.active) ? S.missing + state.active : '';
    const all: Array<Connection | { name: string; moduleTitle: string; model: string | null; readiness: { state: string; reason?: string } }> = [
      ...[...newDrafts].map(([id, { entry }]) => ({ name: id, moduleTitle: moduleName(entry.kind), model: entry.spec?.model ?? null, readiness: { state: 'draft' } })),
      ...state.providers,
    ];
    for (const [name, node] of nodes) if (!all.some(item => item.name === name)) { node.el.remove(); nodes.delete(name); }
    for (const item of all) {
      const identity = item.name;
      let node = nodes.get(identity);
      if (!node) {
        const el = ui.h('article', 'connection-card'); el.dataset.provider = identity;
        const title = ui.h('div', 'connection-name');
        // the type, then the model, as plain lines under the name
        const facts = ui.h('div', 'connection-facts');
        const kind = ui.h('div', 'connection-kind'); const model = ui.h('div', 'connection-model');
        facts.append(kind, model);
        // the three lines are cut short with an ellipsis and show no hint (an empty one keeps the page's automatic one away)
        for (const line of [title, kind, model]) line.dataset.tip = '';
        const mark = ui.h('button', 'connection-state') as HTMLButtonElement; mark.type = 'button';
        mark.addEventListener('click', event => {
          event.stopPropagation();
          // only the connect mark does something; the others open the card like the rest of it
          if (mark.dataset.mode !== 'connect') { run(() => select(identity), el); return; }
          run(async () => {
            mark.disabled = true;
            try { await post(connectionPath(identity) + '/activate', {}, opts); state.active = identity; paint(); }
            finally { mark.disabled = false; }
          }, mark);
        }, opts);
        // the mark, then copy and delete under it, which show while the card is hovered or holds focus
        const side = ui.h('div', 'connection-side');
        const copy = toolButton('copy', S.duplicate, () => duplicate(identity));
        // copy and delete sit together under the mark
        const tools = ui.h('div', 'connection-tools');
        tools.append(copy, eraseButton(identity));
        side.append(mark, tools);
        el.append(title, facts, side);
        el.tabIndex = 0;
        el.addEventListener('keydown', event => { if (event.target === el && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); run(() => select(identity), el); } }, opts);
        el.addEventListener('click', event => { if (!(event.target as Element).closest('button')) run(() => select(identity), el); }, opts);
        // oldest first in `all`, so the newest ends on top
        if (isNewDraft(identity)) cards.prepend(el); else cards.append(el);
        node = { el, title, kind, model, state: mark, copy }; nodes.set(identity, node);
      }
      const active = identity === state.active;
      node.el.classList.toggle('is-active', active); node.el.classList.toggle('is-selected', identity === selected);
      const isNew = isNewDraft(identity);
      node.title.textContent = isNew ? newDrafts.get(identity)?.name || S.newName : identity;
      const draft = isNew ? null : drafts.get(identity);
      const model = draft?.entry.spec?.model || item.model || '—';
      node.kind.textContent = item.moduleTitle;
      node.model.textContent = model;
      const readiness = invalid.has(identity) && !isNew ? 'invalid' : item.readiness.state;
      // one mark: a problem first, then unsaved edits, then current (a tick) or the way to make a ready connection current.
      // Another running bot using the connection is a problem; one that is stopped is not judged until it runs.
      const running = ('usage' in item ? item.usage : []).filter(user => user.running).map(user => user.name);
      const problems = [...readiness !== 'ready' && readiness !== 'draft' ? [S.readiness[readiness] ?? readiness, ...item.readiness.reason ? [item.readiness.reason] : []] : [], ...running.length ? [S.inUse(S.names(running))] : []];
      const drafted = isNew || drafts.has(identity);
      const mode = problems.length ? 'problem' : drafted ? 'draft' : active ? 'current' : 'connect';
      const label = mode === 'problem' ? joined(...problems) : mode === 'draft' ? S.readiness.draft : mode === 'current' ? S.active : S.activate;
      if (node.state.dataset.mode !== mode) {
        node.state.dataset.mode = mode;
        node.state.replaceChildren(...mode === 'draft' ? [icon(doc, 'pencil')] : mode === 'current' ? [icon(doc, 'check')] : mode === 'problem' ? [icon(doc, 'alert')] : [icon(doc, 'swap')]);
      }
      node.state.title = label; node.state.setAttribute('aria-label', label);
      node.copy.hidden = isNew;
      if (isNew) rows.delete(identity); else rows.set(identity, item as Connection);
    }
  }
  /** A card's round tool button; a click does its work and does not open the card. */
  function toolButton(name: 'copy' | 'trash', label: string, work: () => Promise<unknown>): HTMLButtonElement {
    const el = ui.h('button', `connection-tool connection-${name === 'trash' ? 'erase' : 'copy'}`) as HTMLButtonElement;
    el.type = 'button'; el.title = label; el.setAttribute('aria-label', label);
    el.append(icon(doc, name));
    el.addEventListener('click', event => { event.stopPropagation(); run(work, el); }, opts);
    return el;
  }
  /**
   * 删除先弹窗确认，与 World 的停用一样：正被 Bot 使用的连接说明不能删；
   * 没保存过的新卡片问是否放弃。
   */
  function eraseButton(identity: string): HTMLButtonElement {
    return toolButton('trash', S.remove, async () => {
      if (isNewDraft(identity)) { if (await ui.confirm({ title: S.cancel, body: S.discardNew, danger: true })) await remove(identity); return; }
      const current = await get<Detail>(connectionPath(identity), opts);
      if (current.references.length) { await notice(ui, { title: S.remove, body: S.referenced + joined(...current.references) }); return; }
      if (await ui.confirm({ title: S.remove, body: S.deleteConfirm, danger: true })) await remove(identity);
    });
  }
  /** A new card holding a saved connection's settings under a free name. */
  async function duplicate(identity: string): Promise<void> {
    const source = await get<Detail>(connectionPath(identity), opts);
    const used = [...state.providers, ...newDrafts.values()].map(item => item.name);
    const name = freeName(((validateProviderName(source.name) ? 'Connection' : source.name) + '-Copy').slice(0, 56), used);
    await addNew({ original: null, copyFrom: { name: source.name, revision: source.revision, ...(source.secretConfigured === 'file' ? { keyAddress: source.entry.baseUrl } : {}) }, name, entry: structuredClone(source.entry), secretValue: '', raw: {} });
  }
  /** Puts a new card on top and opens it. */
  async function addNew(draft: Editing): Promise<void> {
    const id = newDraftId([...newDrafts.keys()]);
    newDrafts.set(id, draft); drafts.set(id, draft);
    await select(id, true);
  }
  /** Forgets a card's unsaved edits, and a new card with them. */
  function drop(identity: string) { drafts.remove(identity); typedKeys.delete(identity); invalid.delete(identity); newDrafts.delete(identity); }
  async function remove(identity: string): Promise<void> {
    if (isNewDraft(identity)) {
      drop(identity);
      if (selected === identity) await select(fallback(), true); else paint();
      return;
    }
    await post(connectionPath(identity) + '/delete', { expectedRevision: rows.get(identity)?.revision }, opts);
    drop(identity);
    await refresh();
    if (selected === identity) await select(fallback(), true);
  }
  /** Counts the readings of the list: one that answers after a newer one began is dropped. */
  let reading = 0;
  async function refresh() {
    const own = ++reading, read = await get<HubState>('/api/providers', opts);
    if (ctx.signal.aborted || own !== reading) return;
    state = read; listFeedback.ok(); paint();
  }
  async function select(identity: string, force = false): Promise<void> {
    if (!force && identity === selected) return;
    const scrollTop = identity === selected ? detailRoot.scrollTop : 0;
    const gen = ++renderId;
    controller?.dispose(); controller = null;
    // The disposed editor stays visible until its replacement is ready and takes no input meanwhile.
    detailRoot.toggleAttribute('inert', true);
    selected = identity; paint();
    if (!identity) {
      detailRoot.toggleAttribute('inert', false);
      detailRoot.replaceChildren(ui.h('h3', '', S.empty), ui.msgline(S.emptyHint), restartNotice);
      return;
    }
    try { await openDetail(identity, gen, scrollTop); } catch (error) {
      if (gen === renderId && !ctx.signal.aborted) {
        detailRoot.toggleAttribute('inert', false);
        detailRoot.replaceChildren(listProblem(doc, errText(error), () => select(identity, true)));
      }
    }
  }
  async function openDetail(identity: string, gen: number, scrollTop: number): Promise<void> {
    const saved = isNewDraft(identity) ? null : await get<Detail>(connectionPath(identity), opts);
    if (gen !== renderId || ctx.signal.aborted) return;
    const detailView = ui.h('div');
    /** Set once this form's connection is saved: until the form is drawn anew, its edits are a draft of what is saved now. */
    let done: { result: Detail; sent: Editing } | null = null;
    const keepSince = (since: Editing | null) => {
      const { result, sent } = done!, { name } = result;
      if (!since || snapshot(since) === snapshot(sent)) { drafts.remove(name); typedKeys.delete(name); return; }
      const { copyFrom: _, ...edits } = since;
      const secretValue = since.secretValue === sent.secretValue ? '' : since.secretValue;
      // the server names the variable a typed key went to
      const entry = since.entry.secret === sent.entry.secret && result.entry.secret ? { ...since.entry, secret: result.entry.secret } : since.entry;
      drafts.set(name, { ...edits, entry, original: name, name: since.name === sent.name ? name : since.name, revision: result.revision, base: result.entry, secretValue });
      typedKeys.set(name, secretValue);
    };
    const mounted = await mountDetail({ ctx, root: detailView, modules, saved, restartNotice, draft: newDrafts.get(identity) ?? draftOf(identity),
      // Edits persist as a browser draft as they happen; a form back at its saved state drops the draft.
      changed: (editing, hasErrors, dirty) => {
        if (done) { keepSince(editing); return; }
        if (hasErrors) invalid.add(identity); else invalid.delete(identity);
        if (isNewDraft(identity)) { newDrafts.set(identity, editing); drafts.set(identity, editing); }
        else if (dirty) { drafts.set(identity, editing); typedKeys.set(identity, editing.secretValue); }
        else { drafts.remove(identity); typedKeys.delete(identity); }
        paint();
      },
      onSaved: async (result, sent, show) => {
        const { name } = result;
        // edits made while it saved, here or with the card left and opened again, stay a draft of what is saved now
        const since = newDrafts.get(identity) ?? draftOf(identity);
        keepPlace(identity, name);
        drop(identity);
        done = { result, sent };
        keepSince(since);
        if (ctx.signal.aborted) return;
        await refresh();
        if (show || selected === identity) await select(name, true);
      },
      cancelled: async () => { drop(identity); await select(isNewDraft(identity) ? fallback() : identity, true); },
    });
    if (gen !== renderId || ctx.signal.aborted) mounted.dispose();
    else {
      detailRoot.replaceChildren(detailView);
      detailRoot.toggleAttribute('inert', false);
      detailRoot.scrollTop = scrollTop;
      controller = mounted;
    }
  }
  /** Opens a new card; one with neither a name nor a type yet is used before another is made. */
  async function create() {
    const blank = [...newDrafts].find(([, draft]) => !draft.name && !draft.entry.kind);
    if (blank) await select(blank[0]);
    else await addNew({ original: null, name: '', entry: { kind: '', baseUrl: '' }, secretValue: '', raw: {} });
  }
  const moduleName = (kind: string) => modules.find(module => module.id === kind)?.title ?? kind;
  // Dragging a card up or down sets the order (core/drag.ts); new ones stay first.
  const movable = () => [...cards.querySelectorAll<HTMLElement>(':scope > .connection-card:not(.connection-drag-copy)')].filter(el => !isNewDraft(el.dataset.provider!));
  let before: HTMLElement[] = [];
  dragList(cards, {
    pick(target) {
      if (target.closest('button, a, input, select, textarea')) return null;
      const card = target.closest<HTMLElement>('.connection-card');
      return card && !isNewDraft(card.dataset.provider!) ? card : null;
    },
    lifted(el) { dragged = el; before = movable(); },
    locate(y) {
      if (!dragged) return;
      const others = movable().filter(el => el !== dragged);
      const over = others.find(el => { const box = settledBox(el); return y >= box.top && y <= box.bottom; }) ?? others.find(el => settledBox(el).top > y);
      const next = !over ? null : y > settledBox(over).top + settledBox(over).height / 2 && y <= settledBox(over).bottom ? over.nextElementSibling : over;
      moveGap(dragged, cards, next, movable());
    },
    drop(el, copyTop) {
      dragged = null;
      writeOrder(movable().map(card => card.dataset.provider!));
      // The card slides into its place from where its copy was.
      const delta = copyTop - el.getBoundingClientRect().top;
      slideFrom([[el, 0, delta]], { axis: 'y', ...motionTiming(el) });
    },
    cancel() {
      const gap = dragged; dragged = null;
      // Back where it was: the cards it passed slide back too.
      if (gap) moveGap(gap, cards, before[before.indexOf(gap) + 1] ?? null, movable());
    },
    layer: cards, scroller: cards, copyClass: 'connection-drag-copy',
  }, ctx.signal);
  const creator = ui.h('div', 'connection-create');
  creator.append(ui.button(S.create, { variant: 'primary', icon: 'plus', onClick: () => run(create) }));
  index.append(creator, report, cards);
  ctx.lifecycle.own({ dispose: () => { renderId++; controller?.dispose(); } });
  let routeName = ctx.route.segments[1];
  ctx.lifecycle.own(ctx.router.onChange(route => {
    if (ctx.signal.aborted || route.segments[0] !== 'providers' || route.query.view === 'market') return;
    const name = route.segments[1];
    if (name && name !== routeName) run(() => select(name));
    routeName = name;
  }));
  // Other deployments' selections and liveness change without this page; the detail form is left alone.
  let refreshing = false;
  const listFeedback = readFeedback(doc, { signal: ctx.signal, retry: refresh }); index.insertBefore(listFeedback.el, cards);
  ctx.lifecycle.interval(() => {
    if (refreshing) return;
    refreshing = true;
    void refresh().catch(error => { listFeedback.failed(error); }).finally(() => { refreshing = false; });
  }, USAGE_REFRESH_MS);
  paint();
  const wanted = ctx.route.segments[1] ?? [...newDrafts.keys()].at(-1);
  await select(wanted && (newDrafts.has(wanted) || state.providers.some(item => item.name === wanted)) ? wanted : state.providers.find(item => item.name === state.active)?.name ?? state.providers[0]?.name ?? '', true);
}
export const providersFeature: FrameworkFeature = { route: 'providers', label: S.navLabel, icon: 'cpu', navGroup: S.navGroup, mount: mountProviders };
