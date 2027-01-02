import type { WebUi } from '../../shared/client-panel.ts';

/** A page's heading: the title, the description under it when there is one, and the page's own controls at the right of the title row. */
export function pageIntro(ui: Pick<WebUi, 'h'>, title: string, description?: string, actions?: readonly HTMLElement[]): HTMLElement {
  const intro = ui.h('header', 'featureintro');
  intro.appendChild(ui.h('h1', 'pagetitle', title));
  if (description) intro.appendChild(ui.h('p', 'pagedesc', description));
  if (actions?.length) {
    const acts = ui.h('div', 'introacts');
    acts.append(...actions);
    intro.appendChild(acts);
  }
  return intro;
}
