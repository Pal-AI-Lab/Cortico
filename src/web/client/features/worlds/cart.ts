/**
 * The cart at the right end of the World page's tabs: the Worlds downloaded since the process started, which wait for
 * its restart. The count sits in a small grey circle right of the icon; pointing at it opens the list, and a click keeps it open until the
 * pointer goes elsewhere and is pressed, or Escape. Each card has the package's icon, its name, its description and
 * a trash button that removes the download at once (nothing of it runs yet, so there is nothing to confirm).
 */
import { noted } from '../../core/punctuation.ts';
import type { FeatureContext } from '../feature.ts';
import { icon } from '../../ui/icons.ts';
import { overflowPopover } from '../../ui/overflow-popover.ts';
import { S } from './strings.ts';

export interface CartItem {
  name: string;
  label: string;
  description: string;
  avatar(): HTMLElement;
}

export interface PendingCart {
  el: HTMLElement;
  update(items: readonly CartItem[]): void;
  /** Shows or hides the cart; hiding closes its list too (Back, say, can leave the market with the list kept open). */
  showIn(shown: boolean): void;
}

export function pendingCart(
  { ui, signal, lifecycle }: Pick<FeatureContext, 'ui' | 'signal' | 'lifecycle'>,
  doc: Document,
  actions: { remove(name: string, anchor: () => Element | null): Promise<void>; details(name: string): void },
): PendingCart {
  const el = ui.h('div', 'world-cart');
  const button = ui.h('button', 'world-cart-button') as HTMLButtonElement; button.type = 'button';
  const count = ui.h('span', 'world-cart-count'); count.setAttribute('aria-hidden', 'true');
  button.append(icon(doc, 'cart'), count);
  button.setAttribute('aria-haspopup', 'dialog');
  el.append(button);
  const pop = ui.h('div', 'world-cart-pop'); pop.setAttribute('role', 'dialog'); pop.setAttribute('aria-label', S.cartTitle); pop.hidden = true;
  const title = ui.h('div', 'world-cart-title');
  const list = ui.h('div', 'world-cart-list');
  pop.append(title, list);
  // Over the page, outside the header's stacking context: the market's pages would cover it.
  doc.body.append(pop); lifecycle.add(() => pop.remove());
  const popover = overflowPopover({ trigger: button, pop, parts: [button, pop], signal });

  let shown: readonly CartItem[] = [];
  const cards = new Map<string, HTMLElement>();
  function card(item: CartItem): HTMLElement {
    const row = ui.h('div', 'world-cart-item'); row.dataset.name = item.name;
    const open = ui.h('button', 'world-cart-open') as HTMLButtonElement; open.type = 'button';
    const text = ui.h('span', 'world-cart-text');
    text.append(ui.h('span', 'world-cart-name', item.label), ui.h('span', 'world-cart-desc', item.description || item.name));
    open.append(item.avatar(), text); open.setAttribute('aria-label', item.label);
    open.addEventListener('click', () => { popover.hide(); actions.details(item.name); }, { signal });
    const trash = ui.h('button', 'world-cart-remove') as HTMLButtonElement; trash.type = 'button';
    // The trash button's hint says what it does; the cards and the cart button have none.
    trash.setAttribute('aria-label', `${S.cartRemove} ${item.label}`); trash.title = S.cartRemove; trash.append(icon(doc, 'trash'));
    let busy = false;
    trash.addEventListener('click', async () => {
      if (busy) return;
      busy = true; trash.setAttribute('aria-busy', 'true');
      try { await actions.remove(item.name, () => pop.querySelector(`.world-cart-item[data-name="${CSS.escape(item.name)}"] .world-cart-remove`) ?? button); }
      finally { busy = false; trash.removeAttribute('aria-busy'); }
    }, { signal });
    row.append(open, trash);
    return row;
  }
  pop.tabIndex = -1;

  function update(items: readonly CartItem[]): void {
    const same = items.length === shown.length && items.every((item, i) => item.name === shown[i]!.name && item.label === shown[i]!.label && item.description === shown[i]!.description);
    shown = items;
    count.textContent = items.length > 99 ? '99+' : String(items.length);
    count.hidden = !items.length;
    button.classList.toggle('has-items', items.length > 0);
    button.setAttribute('aria-label', S.cartLabel(items.length));
    title.textContent = items.length ? noted(S.cartTitle, String(items.length)) : S.cartTitle;
    if (same && list.childElementCount) return;
    // A card that goes with focus in it hands focus on first, to the next card's trash button or the list: a focused
    // element that leaves the page takes focus out of the popup, which closes it.
    for (const [name, node] of cards) if (!items.some(item => item.name === name)) {
      if (node.contains(doc.activeElement)) {
        const next = [...list.querySelectorAll<HTMLElement>('.world-cart-item')].find(other => other !== node && items.some(item => item.name === other.dataset.name) && (node.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING))
          ?? [...list.querySelectorAll<HTMLElement>('.world-cart-item')].reverse().find(other => other !== node && items.some(item => item.name === other.dataset.name));
        (next?.querySelector<HTMLElement>('.world-cart-remove') ?? pop).focus({ preventScroll: true });
      }
      node.remove(); cards.delete(name);
    }
    const nodes = items.map(item => { let node = cards.get(item.name); if (!node || node.querySelector('.world-cart-name')!.textContent !== item.label) { node?.remove(); node = card(item); cards.set(item.name, node); } return node; });
    // Cards in place stay put: taking a focused one out of the page, even for a moment, closes the popup.
    if (!nodes.length) list.replaceChildren(ui.h('p', 'empty-line world-cart-empty', S.cartEmpty));
    else {
      list.querySelector('.world-cart-empty')?.remove();
      nodes.forEach((node, i) => { if (list.children[i] !== node) list.insertBefore(node, list.children[i] ?? null); });
    }
    if (!pop.hidden) popover.show();
  }
  update([]);
  return { el, update, showIn: shown => { el.hidden = !shown; if (!shown && !pop.hidden) popover.hide(); } };
}
