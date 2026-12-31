/**
 * WebUI Page Host 根据 manifest 渲染导航与面板，并管理挂载和卸载；不依赖具体页的名称。扩展加载、mount 或面板解析失败仅将对应面板替换为错误卡，不影响其他页与框架。
 */

import { joined } from '../core/punctuation.ts';
import { WEBUI_PROTOCOL_VERSION } from '../../shared/webui-protocol.ts';
import type { WebUiManifest, WebUiPageManifest, WebUiStorageRef, WebUiPanelManifest } from '../../shared/webui-protocol.ts';
import type { WebUiMemo, WebUiPanelContext, Disposable } from '../../shared/client-panel.ts';
import { get, post } from '../core/api.ts';
import { Lifecycle } from '../core/lifecycle.ts';
import { EXTENSION_PAGE_ATTR, HOST_VIEW_ATTR } from '../core/scope-css.ts';
import type { Router } from '../core/router.ts';
import type { SocketLike } from '../core/stream.ts';
import { createWebUi } from '../ui/index.ts';
import { pageTabs, type PageTabs } from '../ui/page-tabs.ts';
import { pageBadges } from '../ui/page-badges.ts';
import { createConfigView, type ConfigValue } from '../features/config/view.ts';
import type { ToolSchemaDoc } from '../features/live/protocol.ts';
import { createTemplateView } from '../features/prompts/template-view.ts';
import { createPromptsView } from '../features/prompts/view.ts';
import { createStorageView } from '../features/storage/view.ts';
import { S as TOOLS } from './tools/strings.ts';
import { createToolsView } from './tools/view.ts';
import { resolveWebUiLinkHref } from '../theme/handoff.ts';
import { createPanelContext, namespacedMemo } from './context.ts';
import { WebUiPageLoader } from './loader.ts';
import { S } from './strings.ts';
import { S as WORLD } from '../features/worlds/strings.ts';
import { S as EXTENSIONS } from '../features/extensions/strings.ts';
import { mountWorldExtensionDetails } from '../features/extensions/index.ts';
import { pageSheet } from '../ui/page-sheet.ts';
import { takeReturn } from '../core/world-nav.ts';
import { icon } from '../ui/icons.ts';
import { errText } from '../ui/errors.ts';
import { actionProblem, readFeedback } from '../ui/problem.ts';

/** WebUI 页路由的首段，与框架页路由分开。 */
export const PROVIDER_ROUTE = 'provider';
/** 框架页签由 promptDocs、config 与 storage 声明生成；~ 前缀不在合法 panel id 字符集中。 */
const PROVIDER_PROMPTS_ROUTE = '~prompts';
const PROVIDER_CONFIG_ROUTE = '~config';
const PROVIDER_STORAGE_ROUTE = '~storage';
/** 工具表不来自页面声明:装配好的那一份整个属于 Persona,所以只挂在 Persona 页上。 */
const PROVIDER_TOOLS_ROUTE = '~tools';
/** 宿主在页头开的插槽。 */
const HEADER_SLOT = 'header';

function asArray<T>(v: readonly T[] | undefined): readonly T[] {
  return Array.isArray(v) ? v : [];
}

/** 页签只给独立面板；带 slot 的由宿主面板挂。 */
function tabbed(page: WebUiPageManifest): readonly WebUiPanelManifest[] {
  return asArray(page.panels).filter((p) => p.slot === undefined);
}

export interface WebUiPageHostDeps {
  doc: Document;
  /** 页面内容渲染到这里。host 自己清空/重建它。 */
  root: HTMLElement;
  /** 浮层宿主，页面级容器；绝不能是 `root`。 */
  overlayHost: HTMLElement;
  loader: WebUiPageLoader;
  router: Router;
  fetchManifest(): Promise<WebUiManifest>;
  memo: WebUiMemo;
  createSocket(url: string): SocketLike;
  wsUrl(path: string): string;
  onError(err: unknown): void;
  /**
   * 面板页签指向的路由。缺省是 `#/provider/<id>/<panel>`;嵌在别的框架页里的宿主
   * 给自己那一页的前缀,页签切换才不会跳出那一页。
   */
  route?(pageId: string, panelId: string): readonly string[];
}

interface MountedPanel {
  pageId: string;
  panelId: string;
  lifecycle: Lifecycle;
}

/** 页头与面板使用独立容器，刷新页头不重挂面板。扩展面板挂着时 `slot` 带页面标记，宿主自己画的内容不带。 */
interface Panes {
  chrome: HTMLElement;
  slot: HTMLElement;
}

export class WebUiPageHost {
  private readonly deps: WebUiPageHostDeps;
  private snapshot: WebUiManifest | null = null;
  private mounted: MountedPanel | null = null;
  /** The World page this visit came to from the World list; its header shows a way back. */
  private backFor: string | null = null;
  /** Per World page, the values its restart-only settings had when the World last started; kept while the window is open. */
  private readonly restartApplied = new Map<string, Map<string, ConfigValue>>();
  private panes: Panes | null = null;
  /** 画着的页头。同一页内除徽标外的字段都没变时留着它，只换徽标和页签的选中项，页签下面那根线才能滑过去。 */
  private chrome: {
    pageId: string;
    activePanel?: string;
    key: string;
    badgesKey: string;
    setBadges(page: WebUiPageManifest): void;
    tabs?: PageTabs;
  } | null = null;
  /**
   * 挂载代号。异步 mount 期间用户可能已经走了；回来时对不上号就整个丢弃，
   * 免得把一个已经不该存在的面板贴进 DOM。
   */
  private generation = 0;
  private chromeLife: Lifecycle | null = null;
  /** 当前页的样式，到离开这一页为止。 */
  private style: Disposable | null = null;
  /** 当前页的页头插槽，到离开这一页为止；重画页头时把同一个容器放回去。 */
  private header: { el: HTMLElement; lifecycle: Lifecycle } | null = null;
  /** 上一次通知导航时的页清单：左栏用到的字段。 */
  private navKey: string | null = null;
  private readonly navListeners = new Set<() => void>();

  constructor(deps: WebUiPageHostDeps) {
    this.deps = deps;
  }

  get pages(): WebUiPageManifest[] {
    return this.snapshot?.providers ?? [];
  }

  /** 取一次 manifest。失败时保留上一份（一次网络抖动不该让导航整个消失）。 */
  async load(): Promise<void> {
    try {
      const next = await this.deps.fetchManifest();
      // 拒绝不支持的协议版本。
      if (next && next.protocolVersion !== WEBUI_PROTOCOL_VERSION) {
        throw new Error(S.protocolMismatch(String(next.protocolVersion), String(WEBUI_PROTOCOL_VERSION)));
      }
      this.snapshot = next;
    } catch (err) {
      this.deps.onError(err);
      if (!this.snapshot) {
        this.snapshot = {
          protocolVersion: WEBUI_PROTOCOL_VERSION,
          providers: [],
          framework: { capabilities: {} },
        };
      }
    }
    // 进页、保存配置都会重取；左栏只在它画的字段变了时重排，焦点才留得住。
    const navKey = JSON.stringify(this.pages.map((p) => [p.id, p.kind, p.label, p.availability]));
    if (navKey === this.navKey) return;
    this.navKey = navKey;
    this.emitNav();
  }

  /** Mount one of a page's panels inside the connection editor; `adapt` stages the panel's configuration edits. */
  async mountConnection(pageId: string, panelId: string, root: HTMLElement, scope: Readonly<Record<string, string>>,
    adapt: (context: WebUiPanelContext) => WebUiPanelContext): Promise<Disposable> {
    const lifecycle = new Lifecycle(this.deps.onError);
    const page = this.find(pageId);
    const panel = asArray(page?.panels).find(candidate => candidate.id === panelId);
    lifecycle.own(this.deps.loader.useStyle(pageId, page?.client));
    root.setAttribute(EXTENSION_PAGE_ATTR, pageId);
    try {
      if (!panel) throw new Error(S.noSuchPanel(page?.label ?? pageId, panelId));
      if (panel.builtin !== undefined) throw new Error(S.noBuiltinPanel(panel.builtin));
      const impl = await this.deps.loader.resolvePanel(pageId, panel.id, page?.client);
      if (!lifecycle.disposed) {
        const result = await impl.mount(adapt(this.panelContext(pageId, panel.id, root, lifecycle, () => !lifecycle.disposed, scope)));
        if (result) lifecycle.own(result);
      }
    } catch (error) {
      root.removeAttribute(EXTENSION_PAGE_ATTR);
      root.textContent = errText(error);
    }
    return lifecycle;
  }

  /** 重取 manifest 并刷新导航与当前页头，**不重挂面板**。 */
  async refresh(): Promise<void> {
    await this.load();
    // 没有面板的页也有页头。
    if (this.mounted) this.renderChrome(this.mounted.pageId, this.mounted.panelId);
    else if (this.chrome) this.renderChrome(this.chrome.pageId, this.chrome.activePanel);
  }

  onNavChange(cb: () => void): Disposable {
    this.navListeners.add(cb);
    return { dispose: () => this.navListeners.delete(cb) };
  }

  private emitNav(): void {
    for (const cb of [...this.navListeners]) {
      try {
        cb();
      } catch (err) {
        this.deps.onError(err);
      }
    }
  }

  find(pageId: string): WebUiPageManifest | undefined {
    return this.pages.find((p) => p.id === pageId);
  }

  private routeOf(pageId: string, panelId: string): readonly string[] {
    return this.deps.route ? this.deps.route(pageId, panelId) : [PROVIDER_ROUTE, pageId, panelId];
  }

  /** 卸载当前面板：abort → dispose → 清空 root。顺序见 client-panel.ts 的说明。 */
  unmount(): void {
    const cur = this.mounted;
    this.backFor = null;
    this.mounted = null;
    this.panes = null;
    this.chromeLife?.dispose();
    this.chromeLife = null;
    this.chrome = null;
    this.generation++;
    if (cur) cur.lifecycle.dispose();
    this.header?.lifecycle.dispose();
    this.header = null;
    this.deps.root.replaceChildren();
    this.style?.dispose();
    this.style = null;
  }

  /** 同一页内换页签：只卸面板、清面板槽，页头留着，页签的选中滑块才能滑过去。 */
  private unmountPanel(): void {
    const cur = this.mounted;
    this.mounted = null;
    this.generation++;
    if (cur) cur.lifecycle.dispose();
    this.panes?.slot.replaceChildren();
    this.panes?.slot.removeAttribute(EXTENSION_PAGE_ATTR);
  }

  /** 建（或复用）页头与面板槽两个容器。 */
  private ensurePanes(): Panes {
    if (this.panes) return this.panes;
    const doc = this.deps.doc;
    const chrome = doc.createElement('div');
    chrome.className = 'providerchrome';
    const slot = doc.createElement('div');
    slot.className = 'panelslot';
    this.deps.root.replaceChildren(chrome, slot);
    this.panes = { chrome, slot };
    return this.panes;
  }

  /**
   * 显示指定页的面板，省略 panelId 时选择第一个面板。每次调用先卸载上一面板，以重建完整生命周期。
   * 页头渲染、面板解析及 mount 均处于异常隔离范围，失败时显示该面板的错误卡，不使 show() 的错误扩散为路由空白。
   */
  async show(pageId: string, panelId?: string): Promise<void> {
    try {
      await this.showInner(pageId, panelId);
    } catch (err) {
      this.deps.onError(err);
      try {
        this.renderError(S.pageFailed(pageId), errText(err));
      } catch { /* 连错误卡都画不出来:那是 ui 层的事,不再往上抛 */ }
    }
  }

  private async showInner(pageId: string, panelId?: string): Promise<void> {
    if (this.chrome?.pageId === pageId) this.unmountPanel();
    else {
      this.unmount();
      // 徽标是活数据：换页时重取 manifest，回来后就地更新页头。
      void this.refresh();
    }
    const gen = this.generation;

    const page = this.find(pageId);
    if (!page) {
      this.renderError(S.noPage(pageId), S.noPageHint);
      return;
    }
    this.style ??= this.deps.loader.useStyle(pageId, page.client);
    const panels = tabbed(page);
    const prompts = asArray(page.prompts);
    const configGroups = this.configGroupsOf(page);
    const storage = this.storageOf(page);
    const tools = this.toolsTabOf(page);
    // 没指定页签时回到上次停留的那个(仍存在的话)；每次落到某个页签都记下来。
    const tabIds = this.tabsOf(page).map((t) => t.value);
    const memoKey = `tab:${pageId}`;
    const last = this.deps.memo.get<string>(memoKey, '');
    const wanted = panelId ?? (tabIds.includes(last) ? last : tabIds[0]);
    if (wanted && tabIds.includes(wanted)) this.deps.memo.set(memoKey, wanted);
    if (wanted === PROVIDER_CONFIG_ROUTE && configGroups.length) {
      this.renderChrome(pageId, PROVIDER_CONFIG_ROUTE);
      await this.showConfig(pageId, configGroups, gen);
      return;
    }
    if (wanted === PROVIDER_PROMPTS_ROUTE && prompts.length) {
      this.renderChrome(pageId, PROVIDER_PROMPTS_ROUTE);
      await this.showPrompts(pageId, prompts.map((doc) => doc.key), gen);
      return;
    }
    if (wanted === PROVIDER_STORAGE_ROUTE && storage.length) {
      this.renderChrome(pageId, PROVIDER_STORAGE_ROUTE);
      await this.showStorage(pageId, storage, gen);
      return;
    }
    if (wanted === PROVIDER_TOOLS_ROUTE && tools) {
      this.renderChrome(pageId, PROVIDER_TOOLS_ROUTE);
      await this.showTools(pageId, gen);
      return;
    }
    const panel = wanted ? panels.find((p) => p.id === wanted) : undefined;
    if (!panel) {
      this.renderChrome(pageId, wanted);
      if (tabIds.length === 0) {
        this.appendNote(S.noPanels(page.label));
      } else {
        this.renderError(S.noSuchPanel(page.label, wanted ?? ''), S.provides(tabIds.join(' / ')));
      }
      return;
    }

    this.renderChrome(pageId, panel.id);
    const { slot } = this.ensurePanes();

    const lifecycle = new Lifecycle(this.deps.onError);
    this.mounted = { pageId, panelId: panel.id, lifecycle };

    try {
      if (panel.builtin !== undefined) throw new Error(S.noBuiltinPanel(panel.builtin));
      const impl = await this.deps.loader.resolvePanel(pageId, panel.id, page.client);
      if (gen !== this.generation) return; // 等 import 的工夫用户已经走了

      slot.setAttribute(EXTENSION_PAGE_ATTR, pageId);
      const out = await impl.mount(
        this.panelContext(pageId, panel.id, slot, lifecycle, () => gen === this.generation, {}),
      );
      if (gen !== this.generation) {
        // mount 返回时已卸载，立即释放其 Disposable。
        if (out && typeof out.dispose === 'function') out.dispose();
        return;
      }
      if (out && typeof out.dispose === 'function') lifecycle.own(out);
    } catch (err) {
      if (gen !== this.generation) return;
      this.deps.onError(err);
      lifecycle.dispose();
      slot.replaceChildren();
      slot.removeAttribute(EXTENSION_PAGE_ATTR);
      this.renderErrorInto(
        slot,
        S.panelFailed(panel.title),
        errText(err),
      );
    }
  }

  /**
   * 面板上下文。插槽里的面板与页签面板走同一条路，区别只在 root、生命周期与 scope。
   * `alive` 在这块面板所属的那次挂载结束后返回 false，子插槽据此丢弃迟到的 mount。
   */
  private panelContext(
    pageId: string,
    panelId: string,
    root: HTMLElement,
    lifecycle: Lifecycle,
    alive: () => boolean,
    scope: Readonly<Record<string, string>>,
  ) {
    return createPanelContext({
      pageId,
      panelId,
      root,
      lifecycle,
      scope,
      mountSlot: (name, host, childScope) =>
        this.mountSlot(pageId, alive, lifecycle, name, host, childScope),
      overlayHost: this.deps.overlayHost,
      refresh: () => this.refresh(),
      addLeaveGuard: (fn) => this.deps.router.addLeaveGuard(fn),
      memo: namespacedMemo(this.deps.memo, pageId, panelId),
      createSocket: this.deps.createSocket,
      wsUrl: this.deps.wsUrl,
      onError: this.deps.onError,
      doc: this.deps.doc,
    });
  }

  /**
   * 把声明到该插槽的面板按声明顺序挂进 host。整组共用一个生命周期，返回的句柄结束它们；
   * 单块面板挂不上只把该块换成错误卡，页头插槽里的那一块留空。
   */
  private async mountSlot(
    pageId: string,
    alive: () => boolean,
    parent: Lifecycle,
    slot: string,
    host: HTMLElement,
    scope: Readonly<Record<string, string>>,
  ): Promise<Disposable> {
    const lifecycle = parent.own(new Lifecycle(this.deps.onError));
    const page = this.find(pageId);
    for (const decl of asArray(page?.panels).filter((p) => p.slot === slot)) {
      const box = this.deps.doc.createElement('div');
      host.appendChild(box);
      try {
        if (decl.builtin !== undefined) throw new Error(S.noBuiltinPanel(decl.builtin));
        const impl = await this.deps.loader.resolvePanel(pageId, decl.id, page?.client);
        if (!alive() || lifecycle.disposed) break;
        const out = await impl.mount(
          this.panelContext(pageId, decl.id, box, lifecycle, alive, scope),
        );
        if (out && typeof out.dispose === 'function') {
          if (!alive() || lifecycle.disposed) out.dispose();
          else lifecycle.own(out);
        }
      } catch (err) {
        this.deps.onError(err);
        box.replaceChildren();
        if (slot === HEADER_SLOT) continue;
        box.setAttribute(HOST_VIEW_ATTR, '');
        this.renderErrorInto(
          box,
          S.panelFailed(decl.title),
          errText(err),
        );
      }
    }
    return lifecycle;
  }

  /** 仅返回当前页认领且部署支持 config 能力的配置组。 */
  private configGroupsOf(page: WebUiPageManifest): readonly string[] {
    if (this.snapshot?.framework?.capabilities?.config === false) return [];
    return asArray(page.configGroups);
  }

  /** 仅返回当前页声明且部署支持 storage 能力的存储项。 */
  private storageOf(page: WebUiPageManifest): readonly WebUiStorageRef[] {
    if (this.snapshot?.framework?.capabilities?.storage === false) return [];
    return asArray(page.storageParts);
  }

  /**
   * 这一页的页签:扩展的面板按声明顺序在前,宿主的在后,依次是配置、提示词、数据清理、工具表,有内容的才列。
   * 宿主页签的名字由宿主定,提示词文档的标题只在页内显示。
   */
  private tabsOf(page: WebUiPageManifest): Array<{ value: string; label: string }> {
    const prompts = asArray(page.prompts);
    return [
      ...tabbed(page).map((p) => ({ value: p.id, label: p.title || p.id })),
      ...(this.configGroupsOf(page).length ? [{ value: PROVIDER_CONFIG_ROUTE, label: S.configTab }] : []),
      ...(prompts.length ? [{ value: PROVIDER_PROMPTS_ROUTE, label: page.kind === 'world' ? EXTENSIONS.promptsTabWorld : S.promptsTab }] : []),
      ...(this.storageOf(page).length ? [{ value: PROVIDER_STORAGE_ROUTE, label: S.storageTab }] : []),
      ...(this.toolsTabOf(page) ? [{ value: PROVIDER_TOOLS_ROUTE, label: S.toolsTab }] : []),
    ];
  }

  /** Persona 页才有工具表页签,且要部署挂着 /api/tool-schemas。 */
  private toolsTabOf(page: WebUiPageManifest): boolean {
    if (page.kind !== 'persona' || page.availability !== 'active') return false;
    return this.snapshot?.framework?.capabilities?.toolSchemas !== false;
  }

  /** 工具表是整份装配结果,不按页筛:模型看见的那一张表就是这一张。 */
  private async showTools(pageId: string, gen: number): Promise<void> {
    const { slot } = this.ensurePanes();
    const lifecycle = new Lifecycle(this.deps.onError);
    this.mounted = { pageId, panelId: PROVIDER_TOOLS_ROUTE, lifecycle };
    const ui = createWebUi({
      memo: namespacedMemo(this.deps.memo, pageId, PROVIDER_TOOLS_ROUTE),
      overlayHost: this.deps.overlayHost,
      signal: lifecycle.signal,
      doc: this.deps.doc,
    });
    const view = createToolsView(ui);
    slot.appendChild(view.el);
    const read = async (): Promise<void> => {
      try {
        const out = await get<{ tools?: ToolSchemaDoc[] }>('/api/tool-schemas', { signal: lifecycle.signal });
        reading.ok();
        view.render(out?.tools ?? []);
      } catch (err) {
        if (reading.failed(err)) this.deps.onError(err);
      }
    };
    const reading = readFeedback(this.deps.doc, { signal: lifecycle.signal, words: TOOLS.loadFailed, retry: read });
    view.feedback.append(reading.el);
    await read();
    if (gen !== this.generation) lifecycle.dispose();
  }

  /** 这一页声明的存储项走同一张 /api/storage 清单;这里按归属与 key 挑出自己的。 */
  private async showStorage(pageId: string, refs: readonly WebUiStorageRef[], gen: number): Promise<void> {
    const { slot } = this.ensurePanes();
    const lifecycle = new Lifecycle(this.deps.onError);
    this.mounted = { pageId, panelId: PROVIDER_STORAGE_ROUTE, lifecycle };
    const ui = createWebUi({
      memo: namespacedMemo(this.deps.memo, pageId, PROVIDER_STORAGE_ROUTE),
      overlayHost: this.deps.overlayHost,
      signal: lifecycle.signal,
      doc: this.deps.doc,
    });
    const view = createStorageView({
      ui,
      signal: lifecycle.signal,
      filter: (part) => refs.some((r) => r.owner === part.owner && r.key === part.key),
    });
    slot.appendChild(view.el);
    await view.load();
    if (gen !== this.generation) lifecycle.dispose();
  }

  /** manifest 提供组 id，schema 与当前值取自 /api/config；页内省略重复 owner 标签。 */
  private async showConfig(pageId: string, groupIds: readonly string[], gen: number): Promise<void> {
    const { slot } = this.ensurePanes();
    const lifecycle = new Lifecycle(this.deps.onError);
    this.mounted = { pageId, panelId: PROVIDER_CONFIG_ROUTE, lifecycle };
    const ui = createWebUi({
      memo: namespacedMemo(this.deps.memo, pageId, PROVIDER_CONFIG_ROUTE),
      overlayHost: this.deps.overlayHost,
      signal: lifecycle.signal,
      doc: this.deps.doc,
    });
    const wanted = new Set(groupIds);
    const page = this.find(pageId);
    const worldId = page?.kind === 'world' ? pageId.slice('world:'.length) : undefined;
    const view = createConfigView({
      ui,
      lifecycle,
      signal: lifecycle.signal,
      filter: (group) => wanted.has(group.id),
      page: pageId,
      showOwner: false,
      emptyText: S.configEmpty,
      onSaved: () => { void this.refresh(); },
      ...(worldId ? { restart: {
        label: WORLD.restartWorld,
        applied: this.restartApplied.get(pageId) ?? this.restartApplied.set(pageId, new Map()).get(pageId)!,
        run: async () => {
          if (!await ui.confirm({ title: WORLD.restartTitle(page?.label || worldId), body: WORLD.restartBody })) return false;
          await post('/api/worlds/restart', { id: worldId }, { signal: lifecycle.signal });
          void this.refresh();
          return true;
        },
      } } : {}),
    });
    slot.appendChild(view.el);
    await view.load();
    if (gen !== this.generation) lifecycle.dispose();
  }

  /** 这一页声明的提示词模板仍由框架通用编辑器承载，扩展无需重复文件读写 UI。 */
  private async showPrompts(pageId: string, keys: readonly string[], gen: number): Promise<void> {
    const { slot } = this.ensurePanes();
    const lifecycle = new Lifecycle(this.deps.onError);
    this.mounted = { pageId, panelId: PROVIDER_PROMPTS_ROUTE, lifecycle };
    const ui = createWebUi({
      memo: namespacedMemo(this.deps.memo, pageId, PROVIDER_PROMPTS_ROUTE),
      overlayHost: this.deps.overlayHost,
      signal: lifecycle.signal,
      doc: this.deps.doc,
    });
    // World 的环境提示词用「系统提示词」页的编辑器
    const page = this.find(pageId);
    if (page?.kind === 'world') {
      const configured = this.configGroupsOf(page).length > 0;
      const view = createTemplateView({
        ui,
        lifecycle,
        signal: lifecycle.signal,
        addLeaveGuard: (fn) => this.deps.router.addLeaveGuard(fn),
        onError: this.deps.onError,
        keys,
        capabilities: this.snapshot?.framework?.capabilities,
        ...(configured ? { openConfig: () => this.deps.router.navigate(this.routeOf(pageId, PROVIDER_CONFIG_ROUTE)) } : {}),
      });
      slot.appendChild(view.el);
      await view.load();
      if (gen !== this.generation) lifecycle.dispose();
      return;
    }
    // 已在系统提示词里的模板与「系统提示词」页编辑的是同一份文件：这里照常列出，卡片标题旁标出同步。
    let inPrefix = new Set<string>();
    try {
      const out = await get<{ segments?: Array<{ sourceKey?: string }> }>('/api/prompts/prefix', { signal: lifecycle.signal });
      inPrefix = new Set((out?.segments ?? []).flatMap((seg) => (seg.sourceKey ? [seg.sourceKey] : [])));
    } catch (err) {
      if ((err as { name?: string } | null)?.name === 'AbortError') return;
      this.deps.onError(err); // 取不到前缀就不标同步
    }
    if (gen !== this.generation) { lifecycle.dispose(); return; }
    const view = createPromptsView({
      ui,
      lifecycle,
      signal: lifecycle.signal,
      addLeaveGuard: (fn) => this.deps.router.addLeaveGuard(fn),
      onError: this.deps.onError,
      keys,
      shared: inPrefix,
    });
    slot.appendChild(view.el);
    await view.load();
    if (gen !== this.generation) lifecycle.dispose();
  }

  // -------------------------------------------------------------------------
  // 页头与错误卡。都只吃 manifest 的通用字段。
  // -------------------------------------------------------------------------

  private ui(): ReturnType<typeof createWebUi> {
    // 页头是 host 自己的 DOM，生命周期跟 host 走，不绑任何面板。
    return createWebUi({
      memo: this.deps.memo,
      overlayHost: this.deps.overlayHost,
      signal: new AbortController().signal,
      doc: this.deps.doc,
    });
  }

  private badgePills(ui: ReturnType<typeof createWebUi>, page: WebUiPageManifest): HTMLElement[] {
    const pills = asArray(page.badges).map((badge) => ui.pill(`${badge.label} ${badge.value}`, badge.tone));
    if (page.availability !== 'active') {
      pills.push(ui.pill(page.availability === 'missing' ? S.notInstalled : S.notActivated, 'off'));
    }
    if (page.agentVisible === false) pills.push(ui.pill(S.hidden, 'off'));
    return pills;
  }

  private renderChrome(pageId: string, activePanel?: string): void {
    const page = this.find(pageId);
    const { chrome } = this.ensurePanes();
    if (!page) {
      chrome.replaceChildren();
      this.chromeLife?.dispose();
      this.chromeLife = null;
      this.chrome = null;
      return;
    }

    const items = this.tabsOf(page);
    // 除徽标取值外画进页头的字段都没变时复用整个页头，只换徽标和页签的选中项。
    // The visit that came from the World list keeps its way back while it stays on this page.
    if (this.backFor !== pageId) this.backFor = page.kind === 'world' && takeReturn(this.deps.doc.defaultView!, pageId) ? pageId : null;
    const back = this.backFor === pageId;
    const capabilities = this.snapshot?.framework?.capabilities ?? {};
    const extensionDetails = page.kind === 'world' && capabilities.extensions === true;
    const badges = asArray(page.badges);
    const key = JSON.stringify([items, page.label, page.kind, page.availability, badges.length > 0, page.agentVisible, page.prefixDrifted, page.reason, page.links, page.undeclared, back, extensionDetails]);
    const badgesKey = JSON.stringify(badges);
    if (this.chrome && this.chrome.pageId === pageId && this.chrome.key === key) {
      this.chrome.activePanel = activePanel;
      this.chrome.tabs?.setValue(activePanel ?? '');
      if (this.chrome.badgesKey !== badgesKey) {
        this.chrome.badgesKey = badgesKey;
        this.chrome.setBadges(page);
      }
      return;
    }
    chrome.replaceChildren();
    this.chromeLife?.dispose();
    const lifecycle = this.chromeLife = new Lifecycle(this.deps.onError);
    const { signal } = lifecycle;
    this.chrome = null;
    const ui = this.ui();
    const head = ui.h('header', 'featureintro providerintro');
    head.classList.toggle('is-world', page.kind === 'world');
    const row = ui.h('div', 'pagetitle-row');
    // 人格与记忆页以用途作标题，实现名作小注；其余页仍用声明的名字。
    const purpose = page.kind === 'persona' ? S.personaTitle : page.kind === 'memory' ? S.memoryTitle : null;
    const title = ui.h('h1', 'pagetitle', purpose ?? page.label);
    if (purpose) title.appendChild(ui.h('span', 'pagetitle-name', page.label));
    // A World page opened from the World list leads back to it.
    if (back) {
      const button = ui.h('button', 'pagetitle-back') as HTMLButtonElement; button.type = 'button';
      button.title = S.backToWorlds; button.setAttribute('aria-label', S.backToWorlds); button.append(icon(this.deps.doc, 'arrow-left'));
      button.addEventListener('click', () => { this.backFor = null; this.deps.router.navigate(['world']); }, { signal: signal });
      row.appendChild(button);
    }
    if (extensionDetails) {
      const identity = ui.h('div', 'pagetitle-identity');
      const button = ui.h('button', 'iobtn') as HTMLButtonElement;
      button.type = 'button';
      button.title = EXTENSIONS.detailInfoTab;
      button.setAttribute('aria-label', EXTENSIONS.detailInfoTab);
      button.append(icon(this.deps.doc, 'info'));
      let showDetails: ReturnType<typeof mountWorldExtensionDetails> | undefined;
      button.addEventListener('click', () => {
        // The details take the panels' place under the title and the tabs; the back button there, or any route
        // change (a tab included), brings the panels back.
        if (!showDetails) {
          const root = this.deps.root;
          const sheet = pageSheet(this.deps.doc, signal, root, 'world-page-detail', { onToggle: (open) => root.toggleAttribute('data-extension-detail', open) });
          signal.addEventListener('abort', () => root.removeAttribute('data-extension-detail'), { once: true });
          lifecycle.own(this.deps.router.onChange(() => sheet.close()));
          showDetails = mountWorldExtensionDetails({ ui, doc: this.deps.doc, lifecycle, capabilities }, sheet.page);
        }
        void showDetails(pageId.slice('world:'.length)).catch(this.deps.onError);
      }, { signal });
      identity.append(title, button);
      row.appendChild(identity);
    } else row.appendChild(title);

    // A World page's badges take their own line below the title; the other pages' sit beside it.
    const pills = this.badgePills(ui, page);
    const beside = ui.h('div', 'pagetitle-badges');
    if (pills.length && page.kind !== 'world') { beside.append(...pills); row.appendChild(beside); }

    const actions = ui.h('div', 'pagetitle-actions');
    const textButton = (label: string, onClick: (button: HTMLButtonElement) => void): HTMLButtonElement => {
      const button = ui.h('button', 'pagetitle-link', label);
      button.type = 'button';
      button.addEventListener('click', () => onClick(button));
      return button;
    };
    if (page.prefixDrifted) actions.appendChild(textButton(S.reloadPrefix, (button) => { void this.reloadPrefix(ui, button, signal); }));
    for (const link of asArray(page.links)) {
      actions.appendChild(textButton(link.label || S.open, () => {
        this.deps.doc.defaultView?.open(resolveWebUiLinkHref(this.deps.doc, link), '_blank', 'noopener');
      }));
    }
    if (actions.children.length) row.appendChild(actions);
    const slot = this.headerSlot(page);
    if (slot) row.appendChild(slot);
    head.appendChild(row);
    const below = page.kind === 'world' && pills.length ? pageBadges(this.deps.doc, this.deps.overlayHost, signal, pills) : null;
    if (below) head.append(below.el);
    // 有没有徽标算在 key 里：调到这里时换前换后都有徽标。
    const setBadges = (next: WebUiPageManifest): void => {
      const now = this.badgePills(ui, next);
      if (below) below.update(now);
      else beside.replaceChildren(...now);
    };
    chrome.append(head);

    let bar: PageTabs | undefined;
    if (items.length > 1) {
      bar = pageTabs(this.deps.doc, signal, items, {
        value: activePanel ?? '',
        onSelect: (panelId) => this.deps.router.navigate(this.routeOf(page.id, panelId)),
      });
      bar.el.classList.add('providertabs');
      chrome.appendChild(bar.el);
    }
    this.chrome = { pageId, activePanel, key, badgesKey, setBadges, ...(bar ? { tabs: bar } : {}) };
    if (page.reason) chrome.appendChild(ui.msgline(page.reason, true));
    const undeclared = [
      page.undeclared?.tools.length ? S.undeclaredTools(joined(...page.undeclared.tools)) : '',
      page.undeclared?.events.length ? S.undeclaredEvents(joined(...page.undeclared.events)) : '',
    ].filter(Boolean);
    if (undeclared.length) chrome.appendChild(ui.msgline(joined(...undeclared)));
  }

  /** 标题行里的扩展区域，第一次画页头时挂上声明到 `header` 的面板。 */
  private headerSlot(page: WebUiPageManifest): HTMLElement | null {
    if (this.header) return this.header.el;
    if (!asArray(page.panels).some((p) => p.slot === HEADER_SLOT)) return null;
    const el = this.deps.doc.createElement('div');
    el.className = 'pagetitle-slot';
    el.setAttribute(EXTENSION_PAGE_ATTR, page.id);
    const lifecycle = new Lifecycle(this.deps.onError);
    this.header = { el, lifecycle };
    void this.mountSlot(page.id, () => !lifecycle.disposed, lifecycle, HEADER_SLOT, el, {});
    return el;
  }

  /** 重载前缀后重新读取 manifest 中的漂移状态。 */
  private async reloadPrefix(ui: ReturnType<typeof createWebUi>, button: HTMLButtonElement, signal: AbortSignal): Promise<void> {
    const ok = await ui.confirm({
      title: S.reloadTitle,
      body: S.reloadBody,
    });
    if (!ok || button.disabled || signal.aborted) return;
    button.disabled = true;
    try {
      const out = await post<{ result?: string }>('/api/session/reload-prefix');
      button.textContent = out?.result || S.prefixReloaded;
      await this.refresh();
    } catch (err) {
      actionProblem(ui, this.deps.doc, signal)(button, errText(err));
    } finally { button.disabled = false; }
  }

  private appendNote(text: string): void {
    this.ensurePanes().slot.appendChild(this.ui().placeholder(text));
  }

  private renderError(title: string, detail: string): void {
    this.renderErrorInto(this.ensurePanes().slot, title, detail);
  }

  private renderErrorInto(target: HTMLElement, title: string, detail: string): void {
    const ui = this.ui();
    const card = ui.sheet({ title });
    card.body.appendChild(ui.msgline(detail, true));
    target.appendChild(card.el);
  }
}
