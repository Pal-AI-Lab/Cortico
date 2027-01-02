/**
 * Persona WebUI 的浏览器入口；面板声明见 ../persona/webUiSurface.ts。
 * 工作区与版本历史两块来自 Cormini，人物档案概览是这一层自己的。
 */

import type { WebUiClientBundle } from 'cortico/web/shared/client-panel.ts';
import '../../cormini/webui/style.css';
import { historyPanel } from '../../cormini/webui/history.ts';
import { createWorkspacePanel } from '../../cormini/webui/workspace.ts';
import { memoryPanel } from './memory.ts';
import { memoryText } from './strings.ts';

const bundle: WebUiClientBundle = {
  panels: {
    workspace: createWorkspacePanel({
      templates: (language) => {
        const T = memoryText(language);
        return [
          { value: 'blank', label: T.templateBlank },
          { value: 'note', label: T.templateNote, body: (title) => `# ${title}\n\n` },
          { value: 'viewer', label: T.templateViewer, body: (title) => `${title}\n\n` },
        ];
      },
      defaultDir: 'viewers',
    }),
    memory: memoryPanel,
    history: historyPanel,
  },
};

export default bundle;
