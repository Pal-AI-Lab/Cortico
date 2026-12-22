import { pageIntro } from '../../ui/page.ts';
import { mountAppearance } from '../appearance/index.ts';
import type { FeatureContext, FrameworkFeature } from '../feature.ts';
import { mountDevices } from './devices.ts';
import { mountGeneral } from './general.ts';
import { S } from './strings.ts';

interface SettingSection {
  id: string;
  label: string;
  description?: string;
  need?: string;
  /** `shown`:这一分区现在选中着。 */
  mount(ctx: FeatureContext, shown: () => boolean): void | Promise<void>;
}

const SECTIONS: readonly SettingSection[] = [
  {
    id: 'general',
    label: S.general,
    description: S.generalDesc,
    mount: mountGeneral,
  },
  {
    id: 'appearance',
    label: S.appearance,
    description: S.appearanceDesc,
    mount: (ctx) => mountAppearance(ctx, { embedded: true }),
  },
  {
    id: 'devices',
    label: S.devices,
    need: 'link',
    mount: mountDevices,
  },
];

export function mountSettings(ctx: FeatureContext): void {
  const { ui } = ctx;
  const intro = pageIntro(ui, S.pageTitle);
  const layout = ui.h('div', 'settings-layout');
  const index = ui.h('nav', 'settings-index');
  index.setAttribute('aria-label', S.sectionsAria);
  index.setAttribute('role', 'tablist');
  const content = ui.h('div', 'settings-content');
  const visible = SECTIONS.filter((section) => !section.need || ctx.capabilities[section.need] === true);
  const mounted: Array<{ button: HTMLButtonElement; section: HTMLElement }> = [];
  let current = '';

  const select = (id: string): void => {
    current = id;
    for (const item of mounted) {
      const active = item.section.id === `settings-${id}`;
      item.section.classList.toggle('active', active);
      item.button.classList.toggle('active', active);
      item.button.setAttribute('aria-selected', String(active));
    }
  };

  for (const spec of visible) {
    const section = ui.h('section', 'settings-section');
    section.id = `settings-${spec.id}`;
    const heading = ui.h('div', 'settings-section-head');
    heading.append(ui.h('h2', null, spec.label), ...(spec.description ? [ui.h('p', null, spec.description)] : []));
    const body = ui.h('div', 'settings-section-body');
    section.append(heading, body);
    content.appendChild(section);

    const jump = ui.h('button', 'settings-jump', spec.label);
    jump.type = 'button';
    jump.setAttribute('role', 'tab');
    jump.setAttribute('aria-controls', section.id);
    jump.addEventListener('click', () => select(spec.id), { signal: ctx.signal });
    index.appendChild(jump);
    mounted.push({ button: jump, section });

    const child = { ...ctx, root: body };
    void Promise.resolve(spec.mount(child, () => current === spec.id)).catch(ctx.onError);
  }

  layout.append(index, content);
  ctx.root.append(intro, layout);
  if (visible[0]) select(visible[0].id);
}

// 入口是底栏那颗齿轮,不占左栏一行;`hidden` 只保留路由。
export const settingsFeature: FrameworkFeature = {
  route: 'settings',
  label: S.navLabel,
  icon: 'settings',
  navMode: 'hidden',
  mount: mountSettings,
};
