/** 其他设备:允许别的设备经 Cortico Link 连接的开关、配对码与已配对的设备。 */
import { get, post } from '../../core/api.ts';
import { deviceName, watchLink, type LinkHubView, type LinkStateView } from '../../core/link.ts';
import { qrCode } from '../../ui/qr.ts';
import type { FeatureContext } from '../feature.ts';
import { S } from './strings.ts';

/** `POST /api/link/code` 的回应;没有可填的地址时 `uri` 为 null。 */
interface PairingCodeView { code: string; expiresAt: string; addresses: string[]; uri: string | null }

const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const nameOf = (hub: LinkHubView): string => deviceName({ id: hub.id, device: hub.device, app: hub.app.name });

/** `shown`:这一分区现在显示着;不显示时不轮询。 */
export function mountDevices(ctx: FeatureContext, shown: () => boolean): void {
  const { ui, root, signal, lifecycle } = ctx;
  const doc = root.ownerDocument;

  const toggle = ui.checkbox('', { onChange: (on) => void setEnabled(on) });
  toggle.input.setAttribute('aria-label', S.allowDevices);
  toggle.input.disabled = true;
  const access = ui.h('div', 'setrow');
  const control = ui.h('div', 'setcontrol');
  const problem = ui.msgline('', true);
  problem.setAttribute('role', 'alert');
  problem.hidden = true;
  control.append(toggle.el, ui.h('p', 'setnote', S.allowDevicesNote), problem);
  access.append(ui.h('div', 'setlabel', S.allowDevices), control);

  const adding = ui.sheet({ title: S.addDevice, desc: S.remoteNote });
  const create = ui.button(S.createCode, { variant: 'primary', onClick: () => void createCode() });
  const pairNote = ui.h('p', 'muted');
  pairNote.setAttribute('role', 'status');
  const createRow = ui.rowbar();
  createRow.append(create, pairNote);
  const card = ui.h('div', 'device-pairing');
  card.hidden = true;
  const countdown = ui.h('p', 'setnote');
  adding.body.append(createRow, card);

  const paired = ui.sheet({ title: S.pairedDevices });
  const list = ui.h('div', 'device-list');
  paired.body.append(list);

  const opened = ui.h('div');
  opened.hidden = true;
  opened.append(adding.el, paired.el);
  root.append(access, opened);

  let state: LinkStateView | null = null;
  /** 显示着的配对码,以及生成它时已经配对过的设备。 */
  let pairing: { expiresAtMs: number; known: ReadonlySet<string> } | null = null;
  let switching = false;
  /** World 的显示名;`/api/link` 里只有 id。 */
  const labels = new Map<string, string>();

  const link = watchLink(doc, lifecycle, {
    wanted: () => shown() && !switching,
    onState: (next) => { setProblem(''); render(next); },
    onError: (err) => setProblem(S.devicesLoadFailed(errText(err))),
  });
  lifecycle.interval(paintCountdown, 1000);
  void link.refresh();

  function setProblem(text: string): void {
    problem.textContent = text;
    problem.hidden = !text;
  }

  function render(next: LinkStateView): void {
    state = next;
    toggle.input.disabled = false;
    toggle.setChecked(next.enabled);
    opened.hidden = !next.enabled;
    if (next.enabled && !next.listening) setProblem(S.portClosed(next.port));
    create.disabled = !next.listening;
    if (pairing && !next.pairing) {
      const added = next.hubs.find((hub) => !pairing!.known.has(hub.id));
      closePairing();
      if (added) ui.toast(S.pairDone(nameOf(added)), 'ok');
      else if (next.enabled) pairNote.textContent = S.pairEnded;
    }
    list.replaceChildren(...next.hubs.map(deviceRow));
    if (!next.hubs.length) list.append(ui.h('p', 'setnote', S.noDevices));
    void readLabels(next.hubs.flatMap((hub) => hub.worlds));
  }

  async function readLabels(ids: readonly string[]): Promise<void> {
    if (!ctx.capabilities.worlds || ids.every((id) => labels.has(id))) return;
    try {
      const { worlds } = await get<{ worlds: Array<{ id: string; label?: string }> }>('/api/worlds', { signal });
      for (const world of worlds) if (world.label) labels.set(world.id, world.label);
      if (state && !signal.aborted) list.replaceChildren(...state.hubs.map(deviceRow));
    } catch { /* 取不到名字时显示 id */ }
  }

  function deviceRow(hub: LinkHubView): HTMLElement {
    const row = ui.h('div', 'strow');
    const info = ui.h('div', 'stinfo');
    const app = [hub.app.name, hub.app.version].filter(Boolean).join(' ');
    info.append(
      ui.h('div', 'stlabel', nameOf(hub)),
      ui.h('div', 'stnote', [app, S.devicePaired(new Date(hub.pairedAt).toLocaleDateString(doc.documentElement.lang || undefined))].filter(Boolean).join(' · ')),
    );
    const names = worldNames(hub);
    if (names) info.append(ui.h('div', 'stnote', S.deviceWorlds(names)));
    const remove = ui.button(S.removeDevice, { size: 'sm', variant: 'danger', onClick: () => void removeDevice(hub, remove) });
    const status = ui.h('div', 'ststat');
    // 连接属于 World;一个 World 都没带来的设备(比如只用来打开 WebUI 的)没有连没连着可说。
    if (hub.worlds.length) status.append(ui.pill(hub.connected ? S.deviceOnline : S.deviceOffline, hub.connected ? 'on' : 'off'));
    row.append(info, status, remove);
    return row;
  }

  const worldNames = (hub: LinkHubView): string =>
    new Intl.ListFormat(doc.documentElement.lang || undefined, { type: 'conjunction', style: 'narrow' }).format(hub.worlds.map((id) => labels.get(id) ?? id));

  async function setEnabled(enabled: boolean): Promise<void> {
    const lock = ui.disable(toggle.input);
    switching = true;
    setProblem('');
    pairNote.textContent = '';
    try {
      const next = await post<LinkStateView>('/api/link/settings', { enabled }, { signal });
      link.invalidate();
      render(next);
    } catch (err) {
      if (signal.aborted) return;
      toggle.setChecked(!enabled);
      setProblem(S.deviceActionFailed(errText(err)));
    } finally {
      switching = false;
      lock.dispose();
    }
  }

  async function createCode(): Promise<void> {
    const lock = ui.disable(create);
    pairNote.textContent = '';
    try {
      const known = new Set(state!.hubs.map((hub) => hub.id));
      const code = await post<PairingCodeView>('/api/link/code', undefined, { signal });
      // 生成之前发出的读取会说「没有有效的配对码」,不能让它把新的码收起来
      link.invalidate();
      pairing = { expiresAtMs: Date.parse(code.expiresAt), known };
      showPairing(code);
    } catch (err) {
      if (!signal.aborted) setProblem(S.deviceActionFailed(errText(err)));
    } finally {
      lock.dispose();
    }
  }

  function showPairing({ code, addresses, uri }: PairingCodeView): void {
    const digits = ui.h('span', 'device-code');
    digits.append(ui.h('span', '', code.slice(0, 3)), ui.h('span', '', code.slice(3)));
    const codeRow = ui.h('div', 'device-copy');
    codeRow.append(digits, ui.copyButton(code));
    const places = ui.h('div');
    for (const address of addresses) {
      const line = ui.h('div', 'device-copy');
      line.append(ui.h('code', '', address), ui.copyButton(address));
      places.append(line);
    }
    if (!addresses.length) places.append(ui.msgline(S.pairNoAddress, true));
    const details = ui.h('div', 'device-pairing-details');
    details.append(ui.h('p', '', S.pairHelp), ui.kv([{ k: S.pairCode, v: codeRow }, { k: S.pairAddress, v: places }]), countdown);
    card.replaceChildren(...(uri ? [qrCode(doc, uri, S.pairQr)] : []), details);
    paintCountdown();
    card.hidden = false;
    createRow.hidden = true;
  }

  /** 只管显示还剩多久。收起来由服务端说了算:这台设备的钟和 Core 的可能差几分钟。 */
  function paintCountdown(): void {
    if (!pairing) return;
    const left = Math.max(0, Math.ceil((pairing.expiresAtMs - Date.now()) / 1000));
    countdown.textContent = S.pairExpiresIn(`${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`);
  }

  function closePairing(): void {
    pairing = null;
    card.hidden = true;
    card.replaceChildren();
    createRow.hidden = false;
  }

  async function removeDevice(hub: LinkHubView, button: HTMLButtonElement): Promise<void> {
    if (!await ui.confirm({ title: S.removeDeviceTitle(nameOf(hub)), body: S.removeDeviceBody(worldNames(hub)), danger: true }) || signal.aborted) return;
    const lock = ui.disable(button);
    try {
      await post(`/api/link/hubs/${encodeURIComponent(hub.id)}/remove`, undefined, { signal });
      if (hub.worlds.length) void ctx.refreshNav?.().catch(ctx.onError);
    } catch (err) {
      if (!signal.aborted) setProblem(S.deviceActionFailed(errText(err)));
      lock.dispose();
      return;
    }
    link.invalidate();
    await link.refresh();
  }
}
