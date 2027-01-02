/** Persona 的服务端 Memory 分层面板与人格文本声明。工作区与版本历史两块在 bots/cormini/persona/webUiSurface.ts;浏览器实现位于 webui/;部署级操作由 webui-page.ts 提供。 */
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { memoryVarDecls } from './memory.ts';
import { panelText } from '../../cormini/persona/strings.ts';
import { soulmateText, type SoulmateText } from './strings.ts';

/** 前缀与记忆模板由软件包提供。 */
const CORE_DIR = dirname(fileURLToPath(import.meta.url));

import type { Language } from 'cortico/core/language.ts';
import type { WorldPanelDecl, PersonaWebUiDecl, PromptDocDecl } from 'cortico/core/types.ts';
import {
  historyPanelDecl,
  workspaceInvoke,
  workspacePanelDecl,
} from '../../cormini/persona/webUiSurface.ts';
import type { GitWorkspaceMemory } from '../../cormini/persona/memory.ts';
import { MemoTiers } from './memoTiers.ts';
import {
  PERSONA_ROLES, checkAccess,
  type FileOp, type PersonaRole, type Zone,
} from './permissions.ts';

// ---------------------------------------------------------------------------
// 面板声明
// ---------------------------------------------------------------------------

export function personaPanels(language: Language = 'zh'): WorldPanelDecl[] {
  return [workspacePanelDecl(language), { id: 'memory', title: soulmateText(language).memoryTitle }, historyPanelDecl(language)];
}

/** 一格权限:允许哪些操作,拒绝的各给一句理由(理由就是 agent 会看到的那句)。 */
export interface PermissionCell {
  allowed: FileOp[];
  denied: Array<{ op: FileOp; reason: string }>;
}

export interface PermissionRow {
  zone: Zone;
  label: string;
  /** 与 `roles` 同序 */
  cells: PermissionCell[];
}

export interface MemoryTier {
  id: string;
  title: string;
  /** 不随当前数据变化的结构说明。 */
  detail: string;
  /** 当前数据统计。 */
  live: string;
}

export interface MemoryState {
  tiers: MemoryTier[];
  memo: {
    residentCap: number;
    activeCap: number;
    resident: string[];
    active: string[];
    archived: number;
  };
  matrix: {
    roles: PersonaRole[];
    rows: PermissionRow[];
  };
}

// ---------------------------------------------------------------------------
// 权限矩阵:**算出来的,不是抄下来的**
// ---------------------------------------------------------------------------

/**
 * 每个区域取一个代表路径，逐角色和操作调用 checkAccess 生成权限矩阵。
 */
const zoneSamples = (t: SoulmateText): Array<{ zone: Zone; label: string; path: string }> => [
  { zone: 'note', label: t.zoneNote, path: 'note/sample.md' },
  { zone: 'memo', label: t.zoneMemo, path: 'memo/sample.md' },
  { zone: 'people', label: t.zonePeople, path: 'people/sample.md' },
  { zone: 'worldview', label: t.zoneWorldview, path: 'WORLDVIEW.md' },
  { zone: 'constitution', label: t.zoneConstitution, path: 'CONSTITUTION.md' },
  { zone: 'external', label: t.zoneExternal, path: 'external/qq/sample.md' },
  { zone: 'other', label: t.zoneOther, path: 'sample.md' },
];

const FILE_OPS: FileOp[] = ['read', 'write', 'append', 'rename', 'delete'];

function permissionMatrix(t: SoulmateText): MemoryState['matrix'] {
  const rows: PermissionRow[] = zoneSamples(t).map((z) => ({
    zone: z.zone,
    label: z.label,
    cells: PERSONA_ROLES.map((role) => {
      const cell: PermissionCell = { allowed: [], denied: [] };
      for (const op of FILE_OPS) {
        const r = checkAccess(role, op, z.path);
        if (r.ok) cell.allowed.push(op);
        else cell.denied.push({ op, reason: r.reason });
      }
      return cell;
    }),
  }));
  return { roles: [...PERSONA_ROLES], rows };
}

// ---------------------------------------------------------------------------
// 面板实现
// ---------------------------------------------------------------------------

export interface PersonaWebUiDeps {
  /** Persona持有的那份记忆(版本历史在 `memory.git`) */
  memory: GitWorkspaceMemory;
  memo: MemoTiers;
  /** MEMORY 3 此刻的浮现(Persona持有) */
  emergences(): string[];
  /** 首轮对话三份源的声明,由基类按部署目录给出;不给或为空 = 没有首轮对话。 */
  firstTurnDocs?: PromptDocDecl[];
  /**
   * 人格文本(PREFIX / ENV_SECTION / MEMORY)此刻该读的路径与保存路径,由Persona按
   * "部署 prompts/ 覆盖 > 包内默认"解析。不给 = 读写都是包内那份。
   */
  texts?: { path(name: string): string; writePath(name: string): string };
}

function memoryState(deps: PersonaWebUiDeps, t: SoulmateText): MemoryState {
  const { memory: ws, memo } = deps;
  const resident = memo.residentFiles();
  const active = memo.activeFiles();
  const archived = memo.archivedCount();
  let topLevel = 0;
  try {
    topLevel = ws.listDir('').length;
  } catch {
    topLevel = 0;
  }
  let worldview = '';
  try {
    worldview = ws.readFile('WORLDVIEW.md');
  } catch {
    worldview = '';
  }
  const emergences = deps.emergences();
  return {
    tiers: [
      {
        id: 'MEMORY 0',
        title: t.tier0,
        detail: t.tier0Holds,
        live: t.tier0Now(topLevel),
      },
      {
        id: 'MEMORY 1',
        title: t.tier1,
        detail: t.tier1Holds,
        live: worldview.trim() ? t.tier1Now(worldview.length) : t.tier1None,
      },
      {
        id: 'MEMORY 2',
        title: t.tier2,
        detail: t.tier2Holds,
        live: t.tier2Now(`${resident.length}/${memo.caps.residentCap}`, `${active.length}/${memo.caps.activeCap}`, archived),
      },
      {
        id: 'MEMORY 3',
        title: t.tier3,
        detail: t.tier3Holds,
        live: emergences.length ? t.tier3Now(emergences.length) : t.tier3None,
      },
      {
        id: 'MEMORY 4',
        title: t.tier4,
        detail: t.tier4Holds,
        live: t.tier4Now,
      },
    ],
    memo: {
      residentCap: memo.caps.residentCap,
      activeCap: memo.caps.activeCap,
      resident,
      active,
      archived,
    },
    matrix: permissionMatrix(t),
  };
}

/**
 * 组装Persona的 `PersonaWebUiDecl`。
 *
 * `invoke` 按 (面板, 方法) 分派,不认识的一律抛——WebUI 把抛出的错原样显示,
 * 所以措辞要写给人看。
 */
export function personaWebUiDecl(
  deps: PersonaWebUiDeps,
  language: Language = 'zh',
): PersonaWebUiDecl {
  const ws = deps.memory;
  const workspace = workspaceInvoke(ws, language);
  const t = soulmateText(language);
  const text = (name: string): { path: string; deploymentPath?: string } => deps.texts
    ? { path: deps.texts.path(name), deploymentPath: deps.texts.writePath(name) }
    : { path: join(CORE_DIR, name) };
  return {
    panels: personaPanels(language),
    promptDocs: [{
      key: 'constitution',
      title: t.constitution,
      description: t.constitutionDesc,
      path: ws.resolveSafe('CONSTITUTION.md'),
    }, {
      key: 'persona.prefix',
      title: t.prefix,
      description: t.prefixDesc,
      ...text('PREFIX.md'),
      role: 'prefix',
      vars: [
        { name: 'persona.orientation', description: t.varOrientation, multiline: true },
        { name: 'persona.constitution', description: t.varConstitution, multiline: true },
        { name: 'worlds.envPrompts', description: t.varEnvPrompts, multiline: true },
        { name: 'persona.toolUsage', description: t.varToolUsage, multiline: true },
        { name: 'memory.all', description: t.varMemory, multiline: true },
      ],
    }, {
      key: 'persona.envSection',
      title: t.envSection,
      description: t.envSectionDesc,
      ...text('ENV_SECTION.md'),
      vars: [
        { name: 'world.id', description: t.varWorldId },
        { name: 'world.envPrompt', description: t.varWorldPrompt, multiline: true },
      ],
    }, {
      key: 'persona.memory',
      title: t.memory,
      description: t.memoryDesc,
      ...text('MEMORY.md'),
      vars: memoryVarDecls(language),
    }, ...(deps.firstTurnDocs ?? [])],
    invoke: async (panel: string, method: string, args: unknown[]): Promise<unknown> => {
      if (panel === 'memory') {
        if (method === 'state') return memoryState(deps, t);
        throw new Error(panelText(language).unknownMethod(panel, method));
      }
      return workspace(panel, method, args);
    },
  };
}
