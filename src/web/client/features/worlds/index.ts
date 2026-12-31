/** Both World views keep the same avatar nodes and row geometry. */
import { named } from '../../core/punctuation.ts';
import { pageIdFor } from '../../../shared/webui-protocol.ts';
import type { WebUiBadge, WebUiLamp, WebUiLink } from '../../../shared/webui-protocol.ts';
import { get, post } from '../../core/api.ts';
import { deviceName, linkIconUrl, remoteWorlds, watchLink, type RemoteWorldView } from '../../core/link.ts';
import { PROVIDER_ROUTE } from '../../webui-pages/host.ts';
import { markReturn, navHidden, setNavHidden, setNavOrder } from '../../core/world-nav.ts';
import { actionProblem, problemPopover, readFeedback } from '../../ui/problem.ts';
import { errText, isAbort } from '../../ui/errors.ts';
import { brandMark, icon, type WebUiIconName } from '../../ui/icons.ts';
import { lampRow, subscribeLamps } from '../../ui/lamp.ts';
import { fitColumn } from '../../ui/fit-column.ts';
import { atWidth } from '../../ui/fit-row.ts';
import { placeBox } from '../../ui/place.ts';
import { pageIntro } from '../../ui/page.ts';
import { pageSheet } from '../../ui/page-sheet.ts';
import { pageTabs } from '../../ui/page-tabs.ts';
import type { FeatureContext, FrameworkFeature } from '../feature.ts';
import { mountExtensionContent, iconUrl, type ExtensionView, type ExtensionController } from '../extensions/index.ts';
import { S as E } from '../extensions/strings.ts';
import { pendingCart, type PendingCart } from './cart.ts';
import { worldLibrary, needsRestart, updatePending, type WorldLibraryItem } from './library.ts';
import { addGroup, arrangeLayout, forgetItem, groupToken, layoutKeys, layoutOf, moveGroup, moveItem, readLegacyLayout, removeGroup, LAYOUT_FILE_NAME, LAYOUT_VERSION, type WorldGroup, type WorldLayout } from './groups.ts';
import { downloadJson } from '../../core/download.ts';
import { S } from './strings.ts';
import { S as UI } from '../../ui/strings.ts';
import { fadeIn, measureReflow, motionLevel, motionTiming, slideFrom } from '../../core/motion.ts';
import { dragList, moveGap, settledBox } from '../../core/drag.ts';
import { foldText, searchTerms } from '../extensions/search.ts';

const worldPageId = (id: string) => pageIdFor('world', id);
/** Row controls, left to right. */
const ACTION_SLOTS = ['sidebar', 'remove', 'visibility', 'power'] as const;
type ActionSlot = typeof ACTION_SLOTS[number];
export interface WorldView {
  id: string;
  status: 'active' | 'inactive' | 'missing';
  /** World 自报的状态灯,一条链路一颗(仅 active 有意义)。 */
  lamps?: WebUiLamp[];
  /** 人类可读名;没有就退回 id。 */
  label?: string;
  /** Persona定义的渠道;false = 部署侧选配的外挂;undefined = 没说。 */
  declared?: boolean;
  /** 当前对 agent 可见(仅 active 有意义)。 */
  visible?: boolean;
  /** 可见性已改,但当前 system 前缀还是按旧的烘出来的。 */
  prefixDrifted?: boolean;
  /** 装不上的原因(missing),或启用了却没在运行的原因(inactive)。原样显示,这一页不改写措辞。 */
  reason?: string;
  workspace?: string;
  tools?: string[];
  badges?: WebUiBadge[];
  links?: WebUiLink[];
}


/** Sent on the window when an uninstall ends after its page was left; an open World page takes it by cancelling it. */
const REMOVED_EVENT = 'cortico:world-extension-removed';

export function mountWorlds(ctx: FeatureContext): void {
  const { ui, root, signal, lifecycle, router } = ctx;
  const doc = root.ownerDocument, win = doc.defaultView!;
  const canToggleVisibility = ctx.capabilities.worldVisibility === true;
  const canActivate = ctx.capabilities.worldActivation === true;
  const canBrowse = ctx.capabilities.extensions === true;
  const canLink = ctx.capabilities.link === true;
  let worlds: WorldView[] = [], extensions: readonly ExtensionView[] = [];
  let selected = '', current = '', generation = 0, focusRequested = false;
  let market: ExtensionController | undefined;
  const recent: string[] = [];
  /** The package just installed from the market, which pops into the list on its next render. */
  let arrival: { key: string } | undefined;
  let worldsRead = false;
  let worldsReady = !ctx.capabilities.worlds, extensionsReady = !canBrowse, layoutReady = false, linkReady = !canLink;
  /** Worlds that other devices bring in over Cortico Link, by World id. */
  let remote: ReadonlyMap<string, RemoteWorldView> = new Map();
  const remoteOf = (item: WorldLibraryItem) => item.extension || !item.world ? undefined : remote.get(item.world.id);
  const library = () => worldLibrary(worlds, extensions, recent);
  /** The extension list arrived; until then an export would leave packages out. */
  let extensionsListed = false;
  /** Installed packages with an update, by name, as the market last reported them. */
  let updatable: ReadonlyMap<string, { installedVersion: string; latestVersion: string }> = new Map();
  const layoutKey = `cortico.world-layout:${win.location.origin}`;
  let savedLayout: { positions: [string, number][]; scroll: number; at: number } | undefined;
  try {
    const value = JSON.parse(win.sessionStorage.getItem(layoutKey) || 'null');
    win.sessionStorage.removeItem(layoutKey);
    if (value && Number.isFinite(value.at) && Date.now() - value.at < 120000 && Number.isFinite(value.scroll)
      && Array.isArray(value.positions) && value.positions.every((pair: unknown) => Array.isArray(pair) && pair.length === 2 && typeof pair[0] === 'string' && Number.isFinite(pair[1]))) savedLayout = value;
  } catch { /* Storage may be unavailable. */ }

  const lampNodes = new Map<string, HTMLSpanElement>();
  const railNodes = new Map<string, HTMLButtonElement>();
  const movements = new Set<Animation>();
  lifecycle.add(() => { for (const animation of movements) animation.cancel(); });
  lifecycle.own(subscribeLamps(doc, lamps => {
    for (const [id, el] of lampNodes) paintSignals(el, lamps[id] ?? []);
  }));
  const intro = pageIntro(ui, S.introTitle); intro.classList.add('world-intro');
  const tabs = pageTabs(doc, signal, [
    { value: 'mine', label: S.myWorlds },
    ...(canBrowse ? [{ value: 'market', label: S.marketTab }] : []),
  ], { onSelect: value => router.navigate(['world'], value === 'market' ? { view: 'market' } : undefined) });
  intro.append(tabs.el);
  const workspace = ui.h('div', 'world-workspace');
  const rail = ui.h('section', 'world-library'); rail.setAttribute('aria-label', S.extensionList);
  const railList = ui.h('div', 'world-library-list');
  const pendingGroup = ui.h('div', 'world-pending-group');
  const pendingList = ui.h('div', 'world-pending-list');
  const restartRoot = ui.h('div', 'world-restart-footer');
  const readyList = ui.h('div', 'world-ready-list');
  const readyGroup = ui.h('div', 'world-ready-group');
  const restartStatus = ui.h('span', 'world-restart-status');
  const restartRow = ui.h('div', 'world-restart-row'); restartRow.append(restartRoot, ui.h('span', 'world-restart-note', S.pendingNote), restartStatus);
  pendingGroup.append(ui.h('h2', 'world-library-heading', E.statePendingRestart), pendingList, restartRow); pendingGroup.hidden = true;
  const readyHeading = ui.h('h2', 'world-library-heading', S.extensionList);
  readyGroup.append(readyHeading, readyList);
  railList.append(pendingGroup, readyGroup);
  // narrow, what a World says about itself goes under its name (styles.css)
  atWidth(workspace, signal, 760, () => fadeIn(railList.querySelectorAll<HTMLElement>('.world-blade-signals')));
  // My World's filter row and groups: filtering, collapsing and dragging.
  let layout: WorldLayout | undefined;
  /** The serialized layout that needs no save: the one the deployment last stored, or the default order while it has none. `undefined` while saving is off. */
  let savedText: string | undefined;
  let saving = false;
  let filterText = '', filterState = 'all';
  const filtering = () => !!filterText.trim() || filterState !== 'all';
  const tools = ui.h('div', 'world-library-tools');
  const search = ui.input({ type: 'search', placeholder: S.filterByName, onInput: value => { filterText = value; applyFilter(true); } });
  search.setAttribute('aria-label', S.filterByName);
  const stateFilter = ui.select({ value: 'all', options: [
    { value: 'all', label: S.allStates }, { value: 'attached', label: S.modeAttached }, { value: 'running', label: S.modeRunning },
    { value: 'offline', label: S.stateOffline }, { value: 'inactive', label: S.modeOff }, { value: 'pending', label: E.statePendingRestart }, { value: 'failed', label: E.stateFailed },
  ], onChange: value => { filterState = value; applyFilter(true); } });
  const newGroup = ui.button('', { size: 'sm', onClick: () => createGroup() });
  newGroup.classList.add('world-new-group'); newGroup.append(icon(doc, 'plus'), ui.h('span', '', S.newGroup));
  const menuButton = iconButton('more', S.groupMenu, 'world-group-menu-button', () => { if (groupMenu.hidden) openGroupMenu(); else closeGroupMenu(); });
  menuButton.setAttribute('aria-haspopup', 'menu'); menuButton.setAttribute('aria-expanded', 'false');
  tools.append(search, stateFilter, newGroup, menuButton);
  readyHeading.after(tools);
  const groupMenu = ui.h('div', 'combo-list world-group-menu'); groupMenu.setAttribute('role', 'menu'); groupMenu.hidden = true;
  const menuItem = (name: WebUiIconName, label: string, run: () => void) => {
    const item = ui.h('button', 'combo-option'); item.type = 'button'; item.setAttribute('role', 'menuitem');
    item.append(icon(doc, name), ui.h('span', 'combo-label', label));
    item.addEventListener('click', () => { closeGroupMenu(true); run(); }, { signal });
    return item;
  };
  const picker = doc.createElement('input'); picker.type = 'file'; picker.accept = '.json,application/json';
  picker.addEventListener('change', () => { const file = picker.files?.[0]; picker.value = ''; if (file) void importGroups(file); }, { signal });
  const exportItem = menuItem('download', S.exportGroups, exportGroups);
  groupMenu.append(exportItem, menuItem('folder-open', S.importGroups, () => picker.click()));
  doc.body.append(groupMenu); lifecycle.add(() => groupMenu.remove());
  function openGroupMenu() {
    // A layout that could not be read has nothing to export; importing one replaces it. Without both
    // lists, what is installed is unknown.
    exportItem.disabled = savedText === undefined || !worldsReady || (canBrowse && !extensionsListed);
    groupMenu.hidden = false; menuButton.setAttribute('aria-expanded', 'true');
    placeBox(groupMenu, menuButton, { align: 'end' });
    groupMenu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }
  function closeGroupMenu(refocus = false) {
    if (groupMenu.hidden) return;
    groupMenu.hidden = true; menuButton.setAttribute('aria-expanded', 'false');
    if (refocus) menuButton.focus();
  }
  doc.addEventListener('pointerdown', event => { const target = event.target as Node; if (!groupMenu.contains(target) && !menuButton.contains(target)) closeGroupMenu(); }, { capture: true, signal });
  doc.addEventListener('scroll', () => closeGroupMenu(), { capture: true, passive: true, signal });
  win.addEventListener('resize', () => closeGroupMenu(), { signal });
  groupMenu.addEventListener('focusout', event => { const next = event.relatedTarget as Node | null; if (next && !groupMenu.contains(next) && !menuButton.contains(next)) closeGroupMenu(); }, { signal });
  groupMenu.addEventListener('keydown', event => {
    const items = [...groupMenu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    const at = items.indexOf(doc.activeElement as HTMLButtonElement);
    if (event.key === 'Escape') closeGroupMenu(true);
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') items[(at + (event.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length]?.focus();
    else return;
    event.preventDefault(); event.stopPropagation();
  }, { signal });
  const noMatches = ui.h('p', 'world-no-matches', S.noMatches); noMatches.hidden = true; readyGroup.append(noMatches);
  const groupNodes = new Map<string, { el: HTMLElement; head: HTMLElement; name: HTMLElement; count: HTMLElement; list: HTMLElement }>();
  const catalog = ui.h('div', 'world-pane world-market');
  const msg = ui.msgline(); msg.setAttribute('role', 'status');
  rail.append(railList);
  const feedback = ui.h('div', 'world-feedback');
  const readingWorlds = readFeedback(doc, { signal, words: S.listLoadFailed, retry: () => load() });
  const readingLayout = readFeedback(doc, { signal, words: S.layoutLoadFailed, retry: () => loadLayout() });
  // The market says itself when the extension list could not be read; this is for My World's rows.
  const readingExtensions = readFeedback(doc, { signal, retry: async () => { await market?.refresh(); } });
  feedback.append(msg, readingWorlds.el, readingLayout.el, readingExtensions.el);
  workspace.append(rail, catalog); root.append(intro, feedback, workspace);
  const reduceMotion = () => motionLevel(win) === 'low';
  /** The market's cart at the tabs' right end (made below, once the market is). */
  let cart: PendingCart | undefined;
  const show = () => {
    if (signal.aborted || router.route.segments[0] !== 'world') return;
    const next = canBrowse && router.route.query.view === 'market' ? 'market' : 'mine';
    if (next === current) return;
    current = next;
    // The market covers the rail and puts it out of reach; the rows keep My World's layout behind it, so going back
    // shows them as they were.
    workspace.dataset.view = next;
    tabs.setValue(next);
    rail.inert = next === 'market'; syncDraggable();
    if (next === 'mine' && catalog.contains(doc.activeElement)) tabs.el.querySelector<HTMLButtonElement>('[aria-current=page]')?.focus();
    if (next === 'mine' && focusRequested) focusSelected();
    catalog.hidden = next !== 'market';
    readingExtensions.el.hidden = next === 'market';
    // The cart belongs to the market: My World lists the downloads waiting for a restart itself.
    cart?.showIn(next === 'market');
    if (next === 'market') market?.activate();
  };
  lifecycle.own(router.onChange(show)); show();
  // A package's information opens as a page over the workspace (both views); any change of route closes it.
  const detailSheet = canBrowse ? pageSheet(doc, signal, workspace, 'world-detail-page') : undefined;
  if (detailSheet) lifecycle.own(router.onChange(() => detailSheet.close()));
  if (detailSheet) market = mountExtensionContent({ ...ctx, root: catalog }, 'world', detailSheet.page, {
    restartRoot, restartStatus,
    beforeReload: () => {
      try { win.sessionStorage.setItem(layoutKey, JSON.stringify({ positions: [...railNodes].filter(([, node]) => node.parentElement!.dataset.state === 'pending').map(([key, node]) => [key, node.parentElement!.getBoundingClientRect().top]), scroll: railList.scrollTop, at: Date.now() })); } catch { /* Storage may be unavailable. */ }
    },
    onChange: items => { extensions = items; extensionsReady = true; extensionsListed = true; readingExtensions.ok(); void load(); },
    onLoadError: text => { extensionsReady = true; readingExtensions.say(text); render(); },
    onUpdates: next => { updatable = next; render(); },
    reveal: name => { const item = library().find(entry => entry.key === name); if (item) reveal(item); },
    onRemoved: name => {
      if (!signal.aborted) forget(name);
      else if (win.dispatchEvent(new CustomEvent(REMOVED_EVENT, { detail: name, cancelable: true }))) void forgetStored(name);
    },
    onAdded: name => { const previous = recent.indexOf(name); if (previous >= 0) recent.splice(previous, 1); recent.unshift(name); selected = name; arrival = { key: name }; railList.scrollTop = 0; },
  });
  // The cart at the tabs' right end: the Worlds downloaded since the process started, waiting for its restart.
  if (market) {
    const owner = market;
    cart = pendingCart(ctx, doc, { remove: (name, anchor) => owner.remove(name, anchor, { ask: false }), details: name => owner.details(name) });
    cart.showIn(current === 'market');
    tabs.el.append(cart.el);
    tabs.giveWay(2, '.world-cart');
  }
  if (canLink) void watchLink(doc, lifecycle, {
    onState: state => {
      const next = new Map(remoteWorlds(state).map(world => [world.id, world]));
      // A World that a device just brought in, or took away, is not in the list read before it.
      const relisted = linkReady && (next.size !== remote.size || [...next.keys()].some(id => !remote.has(id)));
      remote = next; linkReady = true;
      market?.setRemote([...next.values()]);
      if (relisted) { void load(); void ctx.refreshNav?.().catch(ctx.onError); } else render();
    },
    // Only the first read holds the page back; a later one that fails leaves the devices as last read.
    onError: error => { if (linkReady) return; ctx.onError(error); linkReady = true; render(); },
  }).refresh();
  function setMsg(text: string, bad?: boolean): void {
    msg.textContent = text;
    msg.className = 'msgline' + (bad ? ' bad' : '');
  }

  async function reloadPrefix(id: string): Promise<void> {
    try {
      await post('/api/session/reload-prefix', undefined, { signal });
      if (!signal.aborted) await load();
    } catch (err) {
      if (isAbort(err) || signal.aborted) return;
      worldProblem(id, 'visibility', S.prefixReloadFailed(errText(err)));
    }
  }

  const problems = problemPopover(doc, signal);
  /** At the control the action on World `id` started from, found again after each redraw; at the row's name when it is gone. */
  function worldProblem(id: string, action: ActionSlot, text: string): void {
    problems.show(() => controlOf(id, action) ?? railList.querySelector(`.world-blade[data-world="${CSS.escape(id)}"] .world-name`), text);
  }
  const importResult = actionProblem(ui, doc, signal);
  /** The row control an action on World `id` started from, as it is after the row re-renders. */
  const controlOf = (id: string, slotName: ActionSlot) => railList.querySelector(`.world-blade[data-world="${CSS.escape(id)}"] [data-slot="${slotName}"]`);
  const changingWorlds = new Set<string>();
  async function changeWorld(m: WorldView, action: 'activation' | 'visibility', value: boolean): Promise<void> {
    if (changingWorlds.has(m.id)) return;
    changingWorlds.add(m.id); setMsg(''); problems.hide(); render();
    let drifted = false, problem: string | undefined;
    try {
      if (action === 'activation' && !value && (!await ui.confirm({ title: S.deactivateTitle(m.label || m.id), body: S.deactivateBody, danger: true }) || signal.aborted)) return;
      // Visibility is asked first too, so Cancel leaves it as it was.
      if (action === 'visibility' && (!await ui.confirm({ title: S.visibilityTitle(m.label || m.id, value), body: S.visibilityBody(value) }) || signal.aborted)) return;
      const out = await post<{ driftedWorlds?: string[] }>(`/api/worlds/${action}`, action === 'activation' ? { id: m.id, enabled: value } : { id: m.id, visible: value }, { signal });
      drifted = action === 'visibility' && !!out.driftedWorlds?.length;
      if (!signal.aborted) void ctx.refreshNav?.().catch(ctx.onError);
    } catch (error) {
      if (!isAbort(error) && !signal.aborted) problem = S.toggleFailed(errText(error));
    } finally {
      changingWorlds.delete(m.id);
      if (!signal.aborted) await load();
    }
    if (problem !== undefined) { worldProblem(m.id, action === 'activation' ? 'power' : 'visibility', problem); return; }
    // The confirmation said the current conversation takes the change at once.
    if (drifted && !signal.aborted) await reloadPrefix(m.id);
  }

  /** Takes a World of an unconnected device off this bot. */
  async function takeOff(world: RemoteWorldView, label: string): Promise<void> {
    if (changingWorlds.has(world.id) || !await ui.confirm({ title: S.takeOffTitle(label), body: S.takeOffBody(deviceName(world.hub)), danger: true }) || signal.aborted) return;
    changingWorlds.add(world.id); setMsg('');
    let problem: string | undefined;
    try { await post(`/api/link/worlds/${encodeURIComponent(world.id)}/remove`, undefined, { signal }); }
    catch (error) { if (signal.aborted) return; problem = S.takeOffFailed(errText(error)); }
    finally { changingWorlds.delete(world.id); }
    void ctx.refreshNav?.().catch(ctx.onError);
    await load();
    if (problem !== undefined) worldProblem(world.id, 'remove', problem);
  }

  const slot = (name: ActionSlot, button: HTMLButtonElement) => { button.dataset.slot = name; return button; };
  function iconButton(
    name: WebUiIconName,
    label: string,
    cls: string,
    onClick: () => void,
  ): HTMLButtonElement {
    const btn = ui.h('button', `iobtn ${cls}`);
    btn.type = 'button';
    btn.title = label;
    btn.setAttribute('aria-label', label);
    btn.appendChild(icon(doc, name));
    btn.addEventListener('click', onClick, { signal: ctx.signal });
    return btn;
  }


  function avatarSrc(item: WorldLibraryItem): string {
    const elsewhere = remoteOf(item);
    if (elsewhere) return linkIconUrl(elsewhere);
    return item.extension?.icon ? iconUrl(item.extension.name, item.extension.installedVersion ?? item.extension.version) : '';
  }
  /** Packages without an icon, or whose icon fails to load, show the Cortico mark. */
  function avatar(src: string): HTMLElement {
    const box = ui.h('span', 'world-avatar'); box.dataset.src = src;
    const fallback = () => { delete box.dataset.state; box.classList.add('is-default'); box.replaceChildren(brandMark(doc)); };
    if (src) {
      const img = ui.h('img'); img.alt = ''; img.draggable = false; img.src = src;
      if (!(img.complete && img.naturalWidth)) box.dataset.state = 'loading';
      img.addEventListener('load', () => { delete box.dataset.state; }, { once: true, signal });
      img.addEventListener('error', fallback, { once: true, signal }); box.append(img);
    } else fallback();
    return box;
  }
  /** The new avatar pops in where it lands. */
  function land(node: HTMLElement) {
    const entry = node.parentElement!, face = node.querySelector<HTMLElement>('.world-avatar')!;
    const height = entry.getBoundingClientRect().height;
    entry.animate?.([{ height: '0px', minHeight: '0px', marginBottom: '0px', opacity: 0 }, { height: `${height}px`, minHeight: `${height}px`, opacity: 1 }], motionTiming(entry, 'fast'));
    // past its full size at full motion only
    const past = motionLevel(win) === 'high' ? [{ transform: 'scale(1.12)', opacity: 1, offset: .6 }] : [];
    face.animate?.([{ transform: 'scale(.6)', opacity: 0 }, ...past, { transform: 'scale(1)', opacity: 1 }], motionTiming(face, 'slow'));
  }
  /** An avatar opens its package's extension info, as the name beside it does; a World with no package shows its row. */
  function select(item: WorldLibraryItem) {
    if (item.extension && market) market.details(item.extension.name); else reveal(item);
  }
  function reveal(item: WorldLibraryItem) {
    selected = item.key; focusRequested = true;
    router.navigate(['world']);
    for (const [key, node] of railNodes) node.setAttribute('aria-current', key === selected ? 'true' : 'false');
    if (current === 'mine') focusSelected();
  }
  function focusSelected() {
    focusRequested = false;
    const row = Array.from(railList.querySelectorAll<HTMLElement>('.world-blade')).find(row => row.dataset.key === selected);
    if (row) { row.scrollIntoView?.({ block: 'nearest', behavior: reduceMotion() ? 'instant' : 'smooth' }); row.focus({ preventScroll: true }); }
  }
  /** Orders `container`'s children as `nodes`, moving only what is out of place. */
  function placeChildren(container: HTMLElement, nodes: readonly HTMLElement[]) {
    let cursor = container.firstElementChild;
    for (const node of nodes) {
      while (cursor && cursor.classList.contains('placeholder')) cursor = cursor.nextElementSibling;
      if (node === cursor) { cursor = cursor.nextElementSibling; continue; }
      container.insertBefore(node, cursor);
    }
  }
  function groupNode(group: WorldGroup) {
    let node = groupNodes.get(group.id);
    if (!node) {
      const el = ui.h('section', 'world-group'); el.dataset.group = group.id;
      const head = ui.h('div', 'world-group-head');
      const toggle = ui.h('button', 'world-group-toggle') as HTMLButtonElement; toggle.type = 'button';
      const name = ui.h('span', 'world-group-name'), count = ui.h('span', 'world-group-count');
      toggle.append(ui.h('span', 'world-group-chevron'), name, count);
      toggle.addEventListener('click', () => { const own = layout?.groups[group.id]; if (!own || !layout) return; own.collapsed = !own.collapsed; void saveLayout(); paintGroup(own); syncDraggable(); }, { signal });
      head.append(toggle,
        iconButton('pencil', S.renameGroup, 'world-group-action', () => renameGroup(group.id)),
        iconButton('trash', S.deleteGroup, 'world-group-action', () => { if (!layout) return; removeGroup(layout, group.id); void saveLayout(); groupNodes.get(group.id)?.el.remove(); groupNodes.delete(group.id); reorder(); }));
      head.dataset.group = group.id;
      const list = ui.h('div', 'world-group-list');
      el.append(head, list);
      node = { el, head, name, count, list }; groupNodes.set(group.id, node);
    }
    return node;
  }
  function paintGroup(group: WorldGroup) {
    const node = groupNode(group);
    node.name.textContent = group.name; node.count.textContent = String(node.list.childElementCount);
    node.el.classList.toggle('is-collapsed', group.collapsed); node.list.inert = group.collapsed;
    node.head.querySelector('.world-group-toggle')!.setAttribute('aria-expanded', String(!group.collapsed));
  }
  /** Places the ready rows and the groups by the saved layout, recording every row it places. */
  function placeReady(ready: readonly WorldLibraryItem[]) {
    const labels = new Map(ready.map(item => [item.key, item.label]));
    const arranged = arrangeLayout(layout, ready.map(item => item.key), key => labels.get(key) ?? key);
    // With no record in the deployment or in this window, the default order is stored only once something
    // changes it: the old record may sit under another origin, and is handed over when the page opens there.
    if (!layout && savedText === '') savedText = JSON.stringify(arranged.layout);
    layout = arranged.layout; void saveLayout();
    // The sidebar lists the World pages in this order, groups opened up in place.
    const worldOf = new Map(ready.map(item => [item.key, item.world?.id]));
    setNavOrder(win, arranged.entries.flatMap(entry => 'key' in entry ? [entry.key] : entry.keys).flatMap(key => { const id = worldOf.get(key); return id ? [worldPageId(id)] : []; }));
    const entryOf = (key: string) => railNodes.get(key)!.parentElement as HTMLElement;
    const live = new Set<string>();
    placeChildren(readyList, arranged.entries.map(entry => {
      if ('key' in entry) return entryOf(entry.key);
      live.add(entry.group.id);
      const node = groupNode(entry.group);
      placeChildren(node.list, entry.keys.map(entryOf));
      return node.el;
    }));
    // Counted once every row is placed: a row that left a group drawn earlier is out of its list by now.
    for (const entry of arranged.entries) if (!('key' in entry)) paintGroup(entry.group);
    for (const [id, node] of groupNodes) if (!live.has(id)) { node.el.remove(); groupNodes.delete(id); }
    applyFilter(); syncDraggable();
  }
  /** Re-renders after a layout change, sliding rows and groups from where they were, or from `from`. */
  function reorder(from?: ReadonlyMap<HTMLElement, number>) {
    const tracked = [...readyList.querySelectorAll<HTMLElement>('.world-library-entry:not(.motion-ghost), .world-group-head:not(.motion-ghost)')];
    const before = new Map(tracked.map(el => [el, from?.get(el) ?? el.getBoundingClientRect().top]));
    render();
    slideFrom([...before].filter(([el]) => el.isConnected).map(([el, top]) => [el, 0, top - el.getBoundingClientRect().top] as const), { axis: 'y', ...motionTiming(readyList) });
  }
  function createGroup() {
    if (!layout) return;
    const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
    addGroup(layout, S.groupDefaultName, id); void saveLayout();
    reorder(); renameGroup(id);
  }
  /** Takes a change out of a layout, and says why it was not saved. */
  interface LayoutUndo { takeBack(layout: WorldLayout): void; say(why: string): void }
  /** Changes to take back if the next save fails. */
  let undos: LayoutUndo[] = [];
  function renameGroup(id: string) {
    const group = layout?.groups[id], node = groupNodes.get(id);
    if (!group || !node) return;
    const input = ui.input({ value: group.name }); input.classList.add('world-group-rename'); input.setAttribute('aria-label', S.renameGroup);
    let done = false;
    const finish = (commit: boolean) => {
      if (done) return; done = true;
      const name = input.value.trim();
      // A render while the name was being typed replaces the layout with a copy.
      const live = layout?.groups[id] ?? group;
      const was = live.name;
      if (commit && name) live.name = name;
      input.replaceWith(node.name); paintGroup(live);
      if (commit && name && name !== was) void saveLayout({
        // back to the name the deployment has: the one shown before may not have been saved either
        takeBack: (from) => {
          const own = from.groups[id];
          if (own?.name === name) own.name = (savedText ? JSON.parse(savedText) as WorldLayout : null)?.groups[id]?.name ?? was;
        },
        say: (why) => { const own = layout?.groups[id]; if (own) paintGroup(own); problems.show(() => groupNodes.get(id)?.name, why); },
      });
    };
    input.addEventListener('keydown', event => { if (event.key === 'Enter') finish(true); else if (event.key === 'Escape') finish(false); event.stopPropagation(); }, { signal });
    input.addEventListener('blur', () => finish(true), { signal });
    input.addEventListener('click', event => event.stopPropagation(), { signal });
    node.name.replaceWith(input); input.focus(); input.select();
  }
  /** My World's rows, group headers, headings and restart row, for animating what a render or filter changes. */
  const RAIL_ITEMS = '.world-library-entry, .world-group-head, .world-library-heading, .world-restart-row';
  const railKey = (el: HTMLElement) => el.closest('.world-drag-copy') ? undefined : el.classList.contains('world-library-entry') ? `row:${el.dataset.key}`
    : el.classList.contains('world-group-head') ? `group:${el.closest<HTMLElement>('.world-group')?.dataset.group}`
    : el.classList.contains('world-restart-row') ? 'restart' : `heading:${el.closest('.world-pending-group') ? 'pending' : 'ready'}`;
  /** The market view's dock has its own motion; only the rows view reflows. */
  const measureRail = () => current === 'mine' ? measureReflow(railList, RAIL_ITEMS, railKey) : undefined;
  function applyFilter(animate = false) {
    const reflow = animate ? measureRail() : undefined;
    const terms = searchTerms(filterText), active = filtering();
    for (const entry of readyList.querySelectorAll<HTMLElement>('.world-library-entry')) {
      entry.classList.toggle('is-filtered-out', active && !(terms.every(term => entry.dataset.name?.includes(term)) && (filterState === 'all' || entry.dataset.state === filterState)));
    }
    for (const node of groupNodes.values()) node.el.classList.toggle('is-filtered-out', active && !node.list.querySelector('.world-library-entry:not(.is-filtered-out)'));
    noMatches.hidden = !active || !!readyList.querySelector('.world-library-entry:not(.is-filtered-out)');
    syncDraggable();
    reflow?.play();
  }
  /** Rows and groups can be moved in the rows view while no filter hides any of them. */
  function canMove() { return current === 'mine' && !filtering(); }
  function syncDraggable() {
    const on = canMove();
    for (const entry of readyList.querySelectorAll<HTMLElement>('.world-library-entry')) entry.classList.toggle('is-movable', on);
    for (const node of groupNodes.values()) node.head.classList.toggle('is-movable', on);
  }
  // Dragging (core/drag.ts). A row over a group's header joins the group at its top (the header
  // lights up); otherwise a row or group lands before or after the row under the pointer, by which half
  // the pointer is over.
  let dragging: { kind: 'item'; key: string } | { kind: 'group'; id: string } | undefined;
  let dropAt: { group: string | null; before: string | null; head?: HTMLElement } | undefined;
  let gap: HTMLElement | undefined;
  const tokenOf = (el: Element | null): string | null => !el ? null : el.classList.contains('world-group') ? groupToken((el as HTMLElement).dataset.group!) : (el as HTMLElement).dataset.key ?? null;
  /** The row or group after `el`, past the dragged element's own empty place and any ghost or placeholder. */
  const nextToken = (el: Element) => {
    let next = el.nextElementSibling;
    while (next && (next.classList.contains('is-dragging') || next.classList.contains('motion-ghost') || next.classList.contains('placeholder'))) next = next.nextElementSibling;
    return tokenOf(next);
  };
  const elementOf = (token: string): HTMLElement | undefined => token.startsWith('group:') ? groupNodes.get(token.slice('group:'.length))?.el : railNodes.get(token)?.parentElement ?? undefined;
  function clearDrop() {
    dropAt = undefined;
    for (const node of groupNodes.values()) node.head.classList.remove('is-drop-target');
  }
  /** Where a drop at `y` would land; the empty place moves there. */
  function locateDrop(y: number) {
    if (!dragging) return;
    // Over its own empty place the target stays where the last one put it: read again from the rows beside
    // the place, it would flip between a row and a group while the pointer stays still.
    if (gap?.offsetParent && dropAt) { const r = settledBox(gap); if (y >= r.top && y <= r.bottom) return; }
    clearDrop();
    const shown = (el: Element): el is HTMLElement => (el as HTMLElement).offsetParent !== null && !el.classList.contains('is-dragging');
    if (dragging.kind === 'item') {
      const head = [...groupNodes.values()].map(node => node.head).find(el => { const r = settledBox(el); return y >= r.top && y <= r.bottom; });
      if (head && y < settledBox(head).top + head.offsetHeight / 3) { dropAt = { group: null, before: groupToken(head.dataset.group!) }; placeGap(); return; }
      const first = [...readyList.children].find(shown);
      if (!head && first && y < settledBox(first).top) { dropAt = { group: null, before: tokenOf(first) }; placeGap(); return; }
      if (head) { const group = layout?.groups[head.dataset.group!]; dropAt = { group: head.dataset.group!, before: group?.items.find(key => key !== (dragging as { key: string }).key) ?? null, head }; head.classList.add('is-drop-target'); placeGap(); return; }
      const rows = [...readyList.querySelectorAll<HTMLElement>('.world-library-entry:not(.motion-ghost)')].filter(el => shown(el) && !el.closest('.world-group.is-collapsed'));
      let over = rows.find(el => { const r = settledBox(el); return y >= r.top && y <= r.bottom; });
      if (!over) {
        // In an open group's own padding (under its header, under its last row) the row joins that group,
        // before the next row of it or at its end.
        const inside = [...groupNodes.values()].find(node => !node.el.classList.contains('is-collapsed') && shown(node.el) && (r => y >= r.top && y <= r.bottom)(settledBox(node.el)));
        if (inside) {
          const next = rows.find(el => inside.list.contains(el) && settledBox(el).top > y);
          dropAt = { group: inside.el.dataset.group!, before: next?.dataset.key ?? null, head: inside.head };
          inside.head.classList.add('is-drop-target'); placeGap(); return;
        }
        // Between boxes the row lands before whatever comes next, a group's header included, so the margin
        // above a group puts it before that group.
        const heads = [...groupNodes.values()].map(node => node.head).filter(shown);
        const next = [...rows, ...heads].map(el => ({ el, top: settledBox(el).top })).filter(c => c.top > y).sort((a, b) => a.top - b.top)[0]?.el;
        if (!next) { dropAt = { group: null, before: null }; placeGap(); return; }
        if (next.classList.contains('world-group-head')) { dropAt = { group: null, before: groupToken(next.dataset.group!) }; placeGap(); return; }
        over = next;
      }
      const r = settledBox(over), after = y > r.top + r.height / 2 && y <= r.bottom;
      const groupEl = over.parentElement!.classList.contains('world-group-list') ? over.parentElement!.parentElement as HTMLElement : null;
      dropAt = { group: groupEl?.dataset.group ?? null, before: after ? nextToken(over) : over.dataset.key! };
      placeGap(); return;
    }
    const nodes = [...readyList.children].filter(shown).filter(el => !el.classList.contains('placeholder'));
    const over = nodes.find(el => { const r = settledBox(el); return y >= r.top && y <= r.bottom; }) ?? nodes.find(el => settledBox(el).top > y);
    if (!over) { dropAt = { group: null, before: null }; placeGap(); return; }
    const r = settledBox(over), after = y > r.top + r.height / 2 && y <= r.bottom;
    dropAt = { group: null, before: after ? nextToken(over) : tokenOf(over) };
    placeGap();
  }
  /** Moves the dragged element's empty place to the drop target. */
  function placeGap() {
    if (!gap || !dropAt || !dragging) return;
    const inGroup = dragging.kind === 'item' && dropAt.group ? groupNodes.get(dropAt.group) : undefined;
    const next = dropAt.before && !(inGroup && dropAt.before.startsWith('group:')) ? elementOf(dropAt.before) ?? null : null;
    moveGap(gap, inGroup ? inGroup.list : readyList, next, [...readyList.querySelectorAll<HTMLElement>('.world-library-entry:not(.motion-ghost), .world-group-head')]);
  }
  /** Ends a drag; the layout puts every row and group where it belongs, sliding them there. */
  function settleDrag(from?: ReadonlyMap<HTMLElement, number>) { dragging = undefined; gap = undefined; clearDrop(); reorder(from); }
  dragList(readyGroup, {
    pick(target) {
      if (!canMove()) return null;
      // Group headers and row avatars can both start a drag; other controls keep their click behavior.
      const head = target.closest<HTMLElement>('.world-group-head');
      if (head ? target.closest('.world-group-action, input') : target.closest('button:not(.world-library-item), a, input, select, textarea')) return null;
      return head ? head.parentElement : target.closest<HTMLElement>('.world-library-entry');
    },
    lifted(el) {
      gap = el;
      dragging = el.classList.contains('world-group') ? { kind: 'group', id: el.dataset.group! } : { kind: 'item', key: el.dataset.key! };
      // Until the pointer leaves its place, the element would land where it was.
      const list = el.parentElement!;
      dropAt = { group: list.classList.contains('world-group-list') ? (list.parentElement as HTMLElement).dataset.group! : null, before: nextToken(el) };
    },
    locate: locateDrop,
    drop(el, copyTop) {
      if (!dragging || !dropAt || !layout) { settleDrag(); return; }
      if (dragging.kind === 'item') moveItem(layout, dragging.key, dropAt.group, dropAt.group ? (dropAt.before && !dropAt.before.startsWith('group:') ? dropAt.before : null) : dropAt.before);
      else moveGroup(layout, dragging.id, dropAt.before);
      void saveLayout();
      // The dropped row or group slides into place from where its copy was.
      const moved = dragging.kind === 'group' ? el.querySelector<HTMLElement>('.world-group-head') ?? el : el;
      settleDrag(new Map([[moved, copyTop]]));
    },
    cancel: () => settleDrag(),
    layer: readyGroup, scroller: railList, copyClass: 'world-drag-copy',
  }, signal);

  function renderRail(items: readonly WorldLibraryItem[]) {
    const restored = worldsReady && extensionsReady ? savedLayout : undefined;
    const positions = new Map(restored?.positions);
    if (restored) savedLayout = undefined;
    // Rows that appear, go or change lists move as a reflow, unless the rail is restoring its layout
    // or landing an arrival, which move on their own. The first fill after the page opens is no change and stays still.
    const reflow = restored || arrival || !railNodes.size ? undefined : measureRail();
    pendingGroup.hidden = !items.some(needsRestart);
    for (const [key, node] of railNodes) if (!items.some(item => item.key === key)) { node.parentElement?.remove(); railNodes.delete(key); }
    const cursors = new Map<HTMLElement, Element | null>([[pendingList, pendingList.firstElementChild]]);
    for (const item of items) {
      let node = railNodes.get(item.key);
      if (!node) {
        node = ui.h('button', 'world-library-item'); node.type = 'button';
        node.append(avatar(avatarSrc(item)));
        const own = node;
        node.addEventListener('click', () => { const current = library().find(entry => entry.key === own.dataset.key); if (current) select(current); }, { signal });
        node.dataset.key = item.key; railNodes.set(item.key, node);
      }
      const face = node.querySelector<HTMLElement>('.world-avatar')!, src = avatarSrc(item);
      if (face.dataset.src !== src) face.replaceWith(avatar(src));
      node.setAttribute('aria-label', item.label); node.setAttribute('aria-current', item.key === selected ? 'true' : 'false');
      const row = worldRow(item);
      let entry = node.parentElement;
      if (!entry) { entry = ui.h('div', 'world-library-entry'); entry.append(node, row); }
      else entry.querySelector('.world-blade')!.replaceWith(row);
      entry.dataset.state = row.dataset.state; entry.dataset.key = item.key;
      entry.dataset.name = foldText(`${item.label} ${item.key}`);
      if (!needsRestart(item)) { if (!entry.parentElement) readyList.append(entry); continue; }
      const cursor = cursors.get(pendingList)!;
      if (entry !== cursor) pendingList.insertBefore(entry, cursor);
      cursors.set(pendingList, entry.nextElementSibling);
    }
    placeReady(items.filter(item => !needsRestart(item)));
    if (restored) railList.scrollTop = restored.scroll;
    const landing = arrival && railNodes.get(arrival.key);
    if (landing) { arrival = undefined; if (!reduceMotion()) land(landing); }
    for (const [key, node] of railNodes) {
      const before = positions.get(key), delta = before === undefined ? 0 : before - node.parentElement!.getBoundingClientRect().top;
      if (delta && node.parentElement!.dataset.state !== 'pending' && node.parentElement!.dataset.state !== 'failed') {
        const [animation] = slideFrom([[node.parentElement!, 0, delta]], { axis: 'y', medium: 'jump', ...motionTiming(node, 'slow') });
        if (animation) { movements.add(animation); void animation.finished.then(() => movements.delete(animation), () => movements.delete(animation)); }
      }
    }
    reflow?.play();
  }
  function paintSignals(host: HTMLElement, lamps: readonly WebUiLamp[]): void {
    const signature = JSON.stringify(lamps);
    if (host.dataset.lamps === signature) return;
    host.dataset.lamps = signature;
    host.replaceChildren(...lamps.map(lamp => {
      const reading = ui.h('span', 'world-signal');
      const text = named(lamp.label, lamp.hint || UI.lamp[lamp.state]);
      reading.title = text; reading.append(lampRow(doc, [lamp]), ui.h('span', '', text)); return reading;
    }));
    host.hidden = !lamps.length;
  }
  function worldRow(item: WorldLibraryItem): HTMLElement {
    const row = ui.h('article', 'world-blade'); row.dataset.key = item.key; row.tabIndex = -1;
    const { world: m, extension: pack } = item, elsewhere = remoteOf(item), device = elsewhere && deviceName(elsewhere.hub);
    const pending = needsRestart(item);
    const failed = pack?.state === 'failed' || m?.status === 'missing';
    const offline = !pending && !failed && !!elsewhere && !elsewhere.connected;
    row.dataset.state = pending ? 'pending' : failed ? 'failed' : offline ? 'offline' : m?.status === 'active' ? m.visible === false ? 'running' : 'attached' : 'inactive';
    const identity = ui.h('div', 'world-blade-identity');
    const heading = ui.h('h3');
    if (pack && market) {
      const owner = market, details = ui.h('button', 'world-name', item.label) as HTMLButtonElement; details.type = 'button';
      details.addEventListener('click', () => owner.details(pack.name), { signal }); heading.append(details);
    } else heading.append(ui.h('span', 'world-name', item.label));
    if (elsewhere) {
      const place = ui.h('span', 'world-place'); place.title = S.onDevice(device!); place.tabIndex = 0;
      place.setAttribute('role', 'img'); place.setAttribute('aria-label', place.title);
      place.append(icon(doc, 'monitor')); heading.append(place);
    }
    if (pack && market && updatePending(item)) {
      const owner = market;
      heading.append(iconButton('refresh', S.updatePendingRestart(pack.version ?? '?', pack.installedVersion ?? '?'), 'world-name-update world-name-pending', () => void owner.restart()));
    } else if (pack && market) {
      const owner = market, update = updatable.get(pack.name);
      if (update) heading.append(iconButton('update', S.updateAvailable(update.installedVersion, update.latestVersion), 'world-name-update', () => owner.details(pack.name)));
    }
    identity.append(heading, ui.h('code', '', m?.id ?? pack?.name ?? item.key));
    const signals = ui.h('div', 'world-blade-signals');
    const state = pending ? E.statePendingRestart : failed ? E.stateFailed : offline ? S.stateOffline : m?.status === 'active' ? m.visible === false ? S.modeRunning : S.modeAttached : m ? S.modeOff : '';
    // While its device is away, the state says so and no reading is current.
    if (m?.status === 'active' && !offline) {
      const lamps = ui.h('span', 'world-signals'); paintSignals(lamps, m.lamps ?? []); signals.append(lamps); lampNodes.set(worldPageId(m.id), lamps);
    }
    if (m?.prefixDrifted) signals.append(ui.pill(S.prefixPending));
    // Left to right: sidebar, uninstall, agent visibility, power.
    const actions = ui.h('div', 'world-blade-actions');
    if ((pack && market || elsewhere) && m?.status === 'active') {
      // Whether the active World has its own entry in the sidebar; kept in this window's storage.
      const hidden = navHidden(win).has(worldPageId(m.id));
      actions.append(slot('sidebar', iconButton(hidden ? 'radio-off' : 'radio-on', hidden ? S.showInSidebar : S.hideFromSidebar, hidden ? '' : 'iobtn-visible', () => { setNavHidden(win, worldPageId(m.id), !hidden); render(); })));
    }
    // An unavailable uninstall stays visible, greyed, with the reason on hover. A World on another device is
    // uninstalled there; while that device is away it can be taken off here.
    if (elsewhere && !elsewhere.connected) actions.append(slot('remove', iconButton('trash', S.takeOff, 'iobtn-remove', () => void takeOff(elsewhere, item.label))));
    else {
      const owner = market, key = item.key;
      const reason = elsewhere ? S.uninstallOnDevice(device!) : !pack || pack.builtin ? E.builtinNote : pack.enabled ? E.removeInUse : !owner ? E.remove : '';
      const remove = slot('remove', iconButton('trash', E.remove, 'iobtn-remove', () => { if (!reason && pack && owner) void owner.remove(pack.name, () => railList.querySelector(`.world-blade[data-key="${CSS.escape(key)}"] .iobtn-remove`)); }));
      if (reason) { remove.setAttribute('aria-disabled', 'true'); remove.title = reason; remove.setAttribute('aria-label', named(E.remove, reason)); }
      actions.append(remove);
    }
    const configure = (id: string) => { markReturn(win, worldPageId(id)); router.navigate([PROVIDER_ROUTE, worldPageId(id)]); };
    if (m && !pending && !failed) {
      const runtime: HTMLButtonElement[] = [];
      if (m.status === 'active') {
        if (canToggleVisibility) runtime.push(slot('visibility', iconButton(m.visible === false ? 'eye-off' : 'eye', m.visible === false ? S.showToAgent : S.hideFromAgent, m.visible === false ? '' : 'iobtn-visible', () => void changeWorld(m, 'visibility', m.visible === false))));
        if (canActivate) runtime.push(slot('power', iconButton('power', S.deactivateWorld, 'iobtn-power is-on', () => void changeWorld(m, 'activation', false))));
      } else if (canActivate) runtime.push(slot('power', iconButton('power', S.activateWorld, 'iobtn-power', () => void changeWorld(m, 'activation', true))));
      if (changingWorlds.has(m.id)) for (const button of runtime) button.disabled = true;
      actions.append(...runtime);
    }
    // The controls keep their order and pack to the right, so a missing one leaves no gap at the row's end.
    const placed = [...actions.querySelectorAll<HTMLButtonElement>('button')].sort((x, y) => ACTION_SLOTS.indexOf(x.dataset.slot as ActionSlot) - ACTION_SLOTS.indexOf(y.dataset.slot as ActionSlot));
    placed.forEach((button, index) => { button.style.setProperty('--slot', String(ACTION_SLOTS.length - placed.length + index + 1)); });
    // A click on the row, outside its controls, opens the World's configuration page.
    if (m) {
      row.classList.add('is-configurable');
      row.dataset.world = m.id;
      row.addEventListener('click', event => { const target = event.target as Element;
        // A state or device mark that has a hint is only read.
        if (target.closest('button, a, .world-state[tabindex], .world-place')) return;
        configure(m.id); }, { signal });
    }
    // The reason for a failed load, or for a World whose device is away, is the hint on its state.
    const why = failed ? m?.reason || pack?.reason || S.missingReasonDefault : offline ? S.offlineNote(device!) : '';
    const stateNode = ui.h('span', 'world-state', state);
    if (why) { stateNode.title = why; stateNode.tabIndex = 0; stateNode.setAttribute('role', 'note'); stateNode.setAttribute('aria-label', named(state, why)); }
    row.append(identity, stateNode, signals, actions);
    if (!failed && m?.status === 'inactive' && !canActivate) row.append(ui.h('p', 'world-blade-note', S.inactiveNoteManual(m.id)));
    return row;
  }
  /** The state column fits the widest state shown, so every row keeps the same columns. */
  let fitStates: (() => void) | undefined;
  function fitStateColumn(): void {
    if (fitStates) { fitStates(); return; }
    if (!workspace.isConnected) return;
    fitStates = fitColumn(workspace, '--world-state-width', () => {
      const shown = new Map<string, HTMLElement>();
      for (const node of railList.querySelectorAll<HTMLElement>('.world-blade .world-state')) if (!shown.has(node.textContent ?? '')) shown.set(node.textContent ?? '', node.cloneNode(true) as HTMLElement);
      return [...shown.values()];
    });
  }
  /**
   * Reads the deployment's layout, or this window's older record when the deployment has none.
   * A layout that could not be read is never saved over: the page keeps the default order.
   */
  async function loadLayout(): Promise<void> {
    try {
      const read = await get<{ layout: WorldLayout | null }>('/api/worlds/layout', { signal });
      readingLayout.ok();
      layout = read.layout ?? readLegacyLayout(win.localStorage); savedText = read.layout ? JSON.stringify(read.layout) : '';
    } catch (error) {
      if (!readingLayout.failed(error)) return;
    }
    layoutReady = true; render();
  }
  /**
   * Sends the layout when it differs from what the deployment holds, one request at a time. A save
   * outlives the page, so a drop just before leaving still lands. `undo` takes back the change this save is for and
   * says why, when it fails; without one a line above the list says it.
   */
  async function saveLayout(undo?: LayoutUndo): Promise<void> {
    if (undo) undos.push(undo);
    if (saving || !layout || savedText === undefined) return;
    const text = JSON.stringify(layout);
    const mine = undos;
    undos = [];
    if (text === savedText) return;
    saving = true;
    let kept = text;
    try {
      await post('/api/worlds/layout', layout);
    } catch (error) {
      if (!signal.aborted) {
        const why = S.layoutSaveFailed(errText(error));
        if (mine.length) {
          // what changed since this was sent is still to be saved
          const sent = JSON.parse(text) as WorldLayout;
          for (const { takeBack, say } of mine) { takeBack(sent); if (layout) takeBack(layout); say(why); }
          kept = JSON.stringify(sent);
        } else setMsg(why, true);
      }
    } finally {
      // A failed save is not retried until the layout changes again.
      savedText = kept; saving = false;
    }
    void saveLayout();
  }
  function forget(name: string): void {
    const at = recent.indexOf(name); if (at >= 0) recent.splice(at, 1);
    if (layout) { forgetItem(layout, name); void saveLayout(); }
  }
  win.addEventListener(REMOVED_EVENT, event => { event.preventDefault(); forget((event as CustomEvent<string>).detail); void market?.refresh(); }, { signal });
  /**
   * Takes an item out of the deployment's layout once this page is gone. The layout is read again:
   * another page may have changed it since. A failure leaves the item in, with no page to report it on.
   */
  async function forgetStored(name: string): Promise<void> {
    try {
      const { layout: stored } = await get<{ layout: WorldLayout | null }>('/api/worlds/layout');
      if (!stored || !layoutKeys(stored).includes(name)) return;
      forgetItem(stored, name);
      await post('/api/worlds/layout', stored);
    } catch { /* No page is left to show it. */ }
  }
  const installedKeys = () => new Set(library().filter(item => item.extension?.state !== 'removed').map(item => item.key));
  /** Downloads the layout, with the installed extensions only. */
  function exportGroups() {
    if (layout && savedText !== undefined) downloadJson(doc, LAYOUT_FILE_NAME, { version: LAYOUT_VERSION, ...layoutOf(layout, installedKeys()) });
  }
  /**
   * Replaces the deployment's layout with the file's, once confirmed. Keys of extensions not installed
   * here stay in it, and their count is reported; installed extensions the file lacks go first.
   */
  async function importGroups(file: File) {
    let value: unknown;
    try { value = JSON.parse(await file.text()); } catch { importResult(menuButton, S.importNotJson); return; }
    if (signal.aborted || !await ui.confirm({ title: S.importTitle, body: S.importBody }) || signal.aborted) return;
    try {
      const out = await post<{ layout: WorldLayout }>('/api/worlds/layout', value, { signal });
      if (signal.aborted) return;
      layout = out.layout; savedText = JSON.stringify(out.layout);
      const installed = installedKeys();
      const missing = layoutKeys(layout).filter(key => !installed.has(key)).length;
      reorder();
      importResult(menuButton, missing ? S.importedMissing(missing) : S.imported, 'ok');
    } catch (error) {
      if (!isAbort(error) && !signal.aborted) importResult(menuButton, S.importFailed(errText(error)));
    }
  }
  function render(): void {
    if (!worldsReady || !extensionsReady || !layoutReady || !linkReady || signal.aborted) return;
    // A row or group being dragged keeps the list as it is; the drop renders it again.
    if (readyList.querySelector('.is-dragging')) return;
    const items = library();
    readyList.querySelector('.placeholder')?.remove();
    // The rows are made anew: focus in one goes to the same control of the new one.
    const focused = doc.activeElement?.closest<HTMLElement>('.world-blade[data-key]') && doc.activeElement as HTMLElement;
    const at = focused && { row: focused.closest<HTMLElement>('.world-blade')!.dataset.key!, control: focused.dataset.slot ? `[data-slot="${focused.dataset.slot}"]` : ['world-name', 'world-place', 'world-state'].filter(name => focused.classList.contains(name)).map(name => `.${name}`)[0] };
    lampNodes.clear(); renderRail(items); fitStateColumn();
    if (at && !focused?.isConnected) {
      const row = railList.querySelector<HTMLElement>(`.world-blade[data-key="${CSS.escape(at.row)}"]`);
      ((at.control ? row?.querySelector<HTMLElement>(at.control) : null) ?? row)?.focus({ preventScroll: true });
    }
    cart?.update(items.filter(item => item.extension && needsRestart(item) && !remoteOf(item) && item.extension.state !== 'removed').map(item => ({
      name: item.extension!.name, label: item.label,
      description: item.extension!.metadata?.description ?? item.extension!.description ?? '',
      avatar: () => avatar(avatarSrc(item)),
    })));
    // An empty list is one that was read; a failed reading says so above.
    if (!items.length && worldsRead) readyList.replaceChildren(ui.placeholder(S.noWorlds));
    readyGroup.hidden = !!items.length && !items.some(item => !needsRestart(item));
  }
  async function load(): Promise<void> {
    if (!ctx.capabilities.worlds) { worldsRead = true; render(); return; }
    const own = ++generation;
    try {
      const data = await get<{ worlds: WorldView[] }>('/api/worlds', { signal });
      if (signal.aborted || own !== generation) return;
      readingWorlds.ok(); worldsRead = true;
      worlds = data.worlds; worldsReady = true; render();
    } catch (error) {
      if (own === generation && readingWorlds.failed(error)) { worldsReady = true; render(); }
    }
  }
  readyList.append(ui.placeholder(S.loading));
  void loadLayout();
  void load();
}

export const worldsFeature: FrameworkFeature = {
  route: 'world', label: S.navLabel, icon: 'boxes', navMode: 'world-root',
  needsAny: ['worlds', 'extensions'], mount: mountWorlds,
};
