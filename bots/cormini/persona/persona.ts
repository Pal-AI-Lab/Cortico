/**
 * 文件式工作区 Persona：声明 session 与工具，装配前缀，管理心跳、上下文压力和交接。
 * memory.ts 提供存储，workspaceTools.ts 与 blobs.ts 提供工具，handoffNote.ts 渲染交接笔记。
 * protected 成员供变体继承，不属于公共 API。
 */
import { existsSync, writeFileSync, rmSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderSections, renderTemplate } from 'cortico/core/template.ts';
import type { Language } from 'cortico/core/language.ts';
import { historyPanelDecl, workspaceInvoke, workspacePanelDecl } from './webUiSurface.ts';
import { webUiText } from './strings.ts';
import { HANDOFF_NOTE_TYPE, deliveryNotice, handoffNoteStamp, renderHandoffNote } from './handoffNote.ts';
import { SAVE_BLOB_DECL, saveBlobTool } from './blobs.ts';
import { BLOBS_DIR, GitWorkspaceMemory, LIST_DIR_CAP, type WorkspaceBlobStore } from './memory.ts';
import { WORKSPACE_TOOL_DECLS, workspaceTools } from './workspaceTools.ts';
import { Heartbeat, quietLine } from './heartbeat.ts';
import type { ContextRecord, Item } from 'cortico/protocol/open-responses/context.ts';
import type {
  ContextHandoffResult,
  DescribeText,
  EventEnvelope,
  CoreApi,
  World,
  WorldLifecycleEvent,
  OutputTap,
  PersonaWebUiDecl,
  Persona,
  PrefixSegment,
  PromptDocDecl,
  SessionDecl,
  SessionOpeningReason,
  SystemPrefixContext,
  ToolDef,
  ToolTag,
} from 'cortico/core/types.ts';
import { defaultExternalizes } from 'cortico/core/types.ts';
import { readTextFile } from 'cortico/core/util.ts';

/** 默认的存在方式自述源文件;bot 不覆盖 orientation 时读它,WebUI 可编辑同一份。 */
/** 前缀装配模板与 World 段模板住在软件包里(跟着代码走),不在人格工作区。 */
export const CORE_DIR = dirname(fileURLToPath(import.meta.url));
export const CORMINI_ORIENTATION_FILE = join(CORE_DIR, 'ORIENTATION.md');

/**
 * 合成首轮对话(风格锚)三段的源文件名,住在部署目录的 `prompts/` 下。
 * 内容是部署者手写的私有文本,代码包不带默认;文件缺失或为空 = 不注入。
 */
export const FIRST_TURN_FILES = {
  user: 'FIRST_TURN_USER.md',
  thinking: 'FIRST_TURN_THINKING.md',
  reply: 'FIRST_TURN_REPLY.md',
} as const;

/** WebUI 段名与可编辑源映射，不写入前缀。 */
const CORMINI_SEGMENT_TITLES: Record<string, string> = {
  'persona.orientation': 'ORIENTATION',
  'persona.constitution': 'CONSTITUTION',
  'persona.partner': 'PARTNER',
  'persona.memoryNote': 'MEMORY',
  'persona.workspace': 'WORKSPACE',
};

const CORMINI_SEGMENT_SOURCES: Record<string, string> = {
  'persona.orientation': 'orientation',
  'persona.constitution': 'constitution',
};

const CONSTITUTION_FILE = 'CONSTITUTION.md';
/** 主 session 声明 id(子类的 sessionInfo 查询也用它) */
export const MAIN = 'main';
/** 交接笔记目录:每次交接一份,文件名是 UTC 时间戳(见 handoffNoteStamp) */
export const HANDOFF_DIR = 'handoffs/';

export const END_TURN_DECL: Omit<ToolDef, 'handler'> = {
  name: 'end_turn',
  description:
    'End this turn: nothing more you want to say or do right now. ' +
    'New events or the heartbeat will wake you again. ' +
    'This is the normal way to finish a turn — do not idle with empty actions.',
  tags: ['flow'],
  barrierAfter: true,
  endsTurn: true,
  parameters: { type: 'object', properties: {}, required: [] },
};

export const DISCOVER_TOOLS_DECL: Omit<ToolDef, 'handler'> = {
  name: 'discover_tools',
  description: 'Find World tools by name or description and load selected tools for subsequent calls. Omit query to list all available tools.',
  parameters: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Text to find in tool names and descriptions.' },
      names: { type: 'array', items: { type: 'string' }, description: 'Exact tool names to load.' },
    },
    additionalProperties: false,
  },
  tags: ['flow'],
  barrierAfter: true,
};

/**
 * 显式结束本次唤醒的 yield 工具，仅挂在主 session。fork 以最后一段文本作为返回值，不挂终止工具。
 */
export function endTurnTool(): ToolDef {
  return {
    ...END_TURN_DECL,
    handler: async () => '[turn ended]',
  };
}

/** Cormini 自有工具的声明;变体在其上追加自己的。 */
export const CORMINI_TOOL_DECLS: ReadonlyArray<Omit<ToolDef, 'handler'>> = [
  ...WORKSPACE_TOOL_DECLS,
  SAVE_BLOB_DECL,
  END_TURN_DECL,
  DISCOVER_TOOLS_DECL,
];

/** Cormini 自有工具给人看的一句话,进 bot 的自描述。 */
export const CORMINI_TOOL_SUMMARIES: Readonly<Record<string, DescribeText>> = {
  read_file: { zh: '读工作区里的一个文件,可以只读一段行。', en: 'Reads a workspace file, whole or a range of lines.' },
  write_file: { zh: '新建或整份重写工作区里的一个文件。', en: 'Creates or fully rewrites a workspace file.' },
  edit_file: { zh: '把文件里一段原文换成新文字,其余不动。', en: 'Replaces one exact passage in a file and leaves the rest as is.' },
  append_file: { zh: '在文件末尾追加文字,文件不存在就新建。', en: 'Appends text to the end of a file, creating it if missing.' },
  delete_file: { zh: '删除工作区里的一个文件;进系统前缀的文件不能删。', en: 'Deletes a workspace file; files in the system prefix cannot be deleted.' },
  move_file: {
    zh: '移动或改名一个文件或文件夹,或把一份文件的几行剪到另一份里。',
    en: 'Moves or renames a file or a folder, or cuts lines from one file into another.',
  },
  list_files: { zh: '列出工作区里的文件和各自的大小、修改日期,点名的目录列全。', en: 'Lists workspace files with size and modified date; a named directory is listed in full.' },
  glob_files: { zh: '按文件名模式找文件,最近改过的在前。', en: 'Finds files by name pattern, most recently modified first.' },
  grep_files: { zh: '用正则搜工作区文件的内容。', en: 'Searches workspace file contents with a regular expression.' },
  save_blob: {
    zh: '把看到过的图片等二进制附件存进工作区,换来长期可用的句柄。',
    en: 'Saves an image or other binary attachment it has seen into the workspace and gets a lasting handle.',
  },
  end_turn: { zh: '结束这一轮,等新事件或心跳再醒。', en: 'Ends the turn until a new event or the heartbeat wakes the bot.' },
  discover_tools: { zh: '查找并加载 World 工具。', en: 'Finds and loads World tools.' },
};

/** 目录在前缀清单里折成的那一行。 */
function foldLine(dir: string, n: number): string {
  return `${dir} (${n} 份;list_files 指定 dir 为 ${dir.slice(0, -1)} 可列出全部)`;
}

/** `f` 的各级上级目录(带末尾 `/`),由浅到深。 */
function ancestorDirs(f: string): string[] {
  const out: string[] = [];
  for (let i = f.indexOf('/'); i >= 0; i = f.indexOf('/', i + 1)) out.push(f.slice(0, i + 1));
  return out;
}

/**
 * 前缀清单的常规形态:根下文件逐行列出;路径总字符数超过 `subtreeChars` 的子树取最浅的一层
 * 折成一行,直属文件超过 LIST_DIR_CAP 份的目录把这些文件折成一行。
 */
function foldedLines(files: string[], subtreeChars: number): string[] {
  const subtree = new Map<string, { files: number; chars: number }>();
  const direct = new Map<string, number>();
  for (const f of files) {
    const dirs = ancestorDirs(f);
    for (const d of dirs) {
      const s = subtree.get(d) ?? { files: 0, chars: 0 };
      s.files++;
      s.chars += f.length;
      subtree.set(d, s);
    }
    const own = dirs.at(-1) ?? '';
    direct.set(own, (direct.get(own) ?? 0) + 1);
  }
  const shown: string[] = [];
  const folded = new Set<string>();
  for (const f of files) {
    const deep = ancestorDirs(f).find((d) => subtree.get(d)!.chars > subtreeChars);
    const dir = deep ?? f.slice(0, f.lastIndexOf('/') + 1);
    const n = deep ? subtree.get(deep)!.files : direct.get(dir)!;
    if (!deep && (dir === '' || n <= LIST_DIR_CAP)) shown.push(f);
    else if (!folded.has(dir)) {
      folded.add(dir);
      shown.push(foldLine(dir, n));
    }
  }
  return shown;
}

/** 前缀清单的最简形态:根下文件逐行列出,每个顶层目录一行计数。 */
function topLevelLines(files: string[]): string[] {
  const counts = new Map<string, number>();
  for (const f of files) {
    const top = ancestorDirs(f)[0];
    if (top) counts.set(top, (counts.get(top) ?? 0) + 1);
  }
  const shown: string[] = [];
  for (const f of files) {
    const top = ancestorDirs(f)[0];
    if (!top) shown.push(f);
    else if (counts.has(top)) {
      shown.push(foldLine(top, counts.get(top)!));
      counts.delete(top);
    }
  }
  return shown;
}

/** 阶段预算、软阈值比例和交接笔记预算比例。 */
export interface ContextStagePolicy {
  maxTokens: number;
  softRatio: number;
  keepRatio: number;
  /** 是否把部署 prompts/ 里的首轮对话作为合成开头送进请求;内容为空时不送。 */
  firstTurn: boolean;
}

export const CORMINI_CONTEXT_DEFAULTS: ContextStagePolicy = { maxTokens: 64000, softRatio: 0.85, keepRatio: 1 / 3, firstTurn: false };

export interface CorminiOptions {
  /** 工作区目录 = 记忆。不存在则创建。 */
  memoryDir: string;
  /** 上下文阶段裁量。每次现读,WebUI 改了即生效;不给=CORMINI_CONTEXT_DEFAULTS。 */
  context?: () => ContextStagePolicy;
  /**
   * 工作区还没有宪法时写进去的初始文本(出厂内容)。
   * 只在首次创建时用一次;之后这份文件归 bot 与运维,种子不再覆盖它。
   */
  seedConstitution?: string;
  /** 单次唤醒的工具循环上限 */
  rounds?: { soft: number; hard: number };
  /**
   * 已挂载 World。工具表由Persona声明(schema/handler 归人格),
   * core 只按可见性摘掉隐藏 World 的那些名字。
   */
  worlds?: World[];
  /**
   * 覆盖默认的存在方式自述(direct 投递的分叉换成直投口径)。不给=读
   * orientationFile。传函数则每次拼系统前缀时重取——源文件在 WebUI
   * 改过后,重载前缀即生效。
   */
  orientation?: string | (() => string);
  /**
   * 存在方式自述的源文件。Persona把它自报为可编辑的静态前缀源(Persona卡
   * 与「设置 → 静态前缀」共用同一份);不给=包内默认 CORMINI_ORIENTATION_FILE。
   * 没给 orientation 覆盖时,前缀也从它现读。
   */
  orientationFile?: string;
  /**
   * 这份自述在**部署侧**的覆盖文件。存在就用它(前缀与 WebUI 读同一份),不存在则用
   * 包里那份;WebUI 保存一律写到这里——部署者微调出来的提示词是私有资产,不进代码包。
   */
  orientationOverrideFile?: string;
  /**
   * 首轮对话(风格锚)三份源文件所在目录,即这份部署的 `prompts/`。
   * 不给 = 这个Persona没有首轮对话(不注入,WebUI 也不列源)。
   */
  firstTurnDir?: string;
  /**
   * 心跳基线:距下次主动 tick 的毫秒数,null=现在不心跳。不给=从不心跳,
   * 纯被动人格。连着空拍时基线逐次翻倍(见 heartbeat.ts);World 要更密的
   * 唤醒就自己投 flush 事件。
   */
  tickDelayMs?: (now: Date) => number | null;
  /** save_blob 不带目录的名字提示落进哪个工作区子目录。不给=blobs/。 */
  blobsDir?: string;
}

export class Cormini implements Persona {
  readonly memoryDir: string;
  protected readonly caps: { soft: number; hard: number };
  /** 挂载表的活引用(装配层与 core 共用);用时按 id 排序,顺序决定前缀缓存命中。 */
  private readonly worlds: World[];
  private readonly orientationFile: string;
  private readonly orientationOverrideFile: string | null;
  protected readonly firstTurnDir: string | null;
  private readonly orientation: () => string;
  private readonly heartbeat: Heartbeat;
  protected core: CoreApi | null = null;
  protected readonly context: () => ContextStagePolicy;
  /** 软压力速记提醒已注入(交接时重置) */
  protected pressureWarned = false;
  /** 这一批第一次投递的时刻(epoch ms);批末清空 */
  protected batchOpenedAt: number | null = null;
  /** 越过软阈值的那一批开始投递的时刻(epoch ms);null=这一窗还没越过软阈值。交接后重置 */
  protected pressureSplitAt: number | null = null;
  /** 最近一份交接笔记的工作区路径;醒来那句话用它指路 */
  protected lastHandoffFile: string | null = null;
  /** 交接之后还没投递过 */
  private handedOff = false;
  /** 交接后还没判断过它有没有把计数压回软阈值;等 openingTokens 有值的那个批末判断 */
  private floorPending = false;
  /** 在这个软阈值下前缀清单只列顶层;计数回到软阈值内即恢复常规清单 */
  private compactListingAt: number | null = null;
  /** 在这个软阈值下交接已压不回计数:不再提醒、不再请求交接;计数回到软阈值内即恢复 */
  private handoffUnreachableAt: number | null = null;
  /** 已就这个软阈值请 bot 整理过记忆 */
  private tidyAskedAt: number | null = null;
  readonly memory: GitWorkspaceMemory;
  /** 工作区二进制附件；mem: 句柄保存相对路径。 */
  readonly blobs: WorkspaceBlobStore;

  constructor(opts: CorminiOptions) {
    this.memory = new GitWorkspaceMemory({
      memoryDir: opts.memoryDir,
      ...(opts.blobsDir !== undefined ? { blobsDir: opts.blobsDir } : {}),
      // attach 前使用 WebUI；闭包在调用时选择当前日志入口。
      warn: (msg, data) => {
        if (this.core) this.core.log.warn(msg, data);
        else console.warn(`[workspaceGit] ${msg}`, data ?? '');
      },
    });
    this.memoryDir = this.memory.memoryDir;
    this.blobs = this.memory.blobs;
    this.context = opts.context ?? ((): ContextStagePolicy => CORMINI_CONTEXT_DEFAULTS);
    this.caps = opts.rounds ?? { soft: 6, hard: 12 };
    this.orientationFile = opts.orientationFile ?? CORMINI_ORIENTATION_FILE;
    this.orientationOverrideFile = opts.orientationOverrideFile ?? null;
    this.firstTurnDir = opts.firstTurnDir ?? null;
    const orientation = opts.orientation;
    this.orientation = typeof orientation === 'function'
      ? orientation
      : () => orientation ?? readTextFile(this.orientationSource()).trim();
    this.worlds = opts.worlds ?? [];
    const baseline = opts.tickDelayMs ?? ((): null => null);
    this.heartbeat = new Heartbeat(
      baseline,
      () => {
        // 心跳文本在投递时按当前安静时长生成，并以同一文本入库。
        this.core?.injectDeferred('tick', () => this.tickText(this.heartbeat.quietSeconds()));
      },
    );
    this.memory.seed([[
      CONSTITUTION_FILE,
      opts.seedConstitution ?? '# Who I am\n\n(Write here, or let the bot write here.)\n',
    ]]);
  }

  attach(core: CoreApi): void {
    this.core = core;
  }

  /** 心跳那一行的文本(投递刻渲染);变体覆写(如带上时刻)。 */
  protected tickText(quietSeconds: number): string {
    return quietLine(quietSeconds);
  }

  /** 此刻该读哪份自述:部署侧有覆盖就是它,否则是包里那份。 */
  protected orientationSource(): string {
    return this.orientationOverrideFile && existsSync(this.orientationOverrideFile)
      ? this.orientationOverrideFile
      : this.orientationFile;
  }

  /** 按界面语言声明 WebUI 文案；源 key、路径与清除动作保持一致。 */
  webUi(language: Language = 'zh'): PersonaWebUiDecl {
    const t = webUiText(language);
    return {
      promptDocs: [
        {
          key: 'orientation',
          title: 'ORIENTATION',
          description: t.orientation,
          path: this.orientationSource(),
          ...(this.orientationOverrideFile ? { deploymentPath: this.orientationOverrideFile } : {}),
        },
        {
          key: 'constitution',
          title: 'CONSTITUTION',
          description: t.constitution,
          path: join(this.memoryDir, CONSTITUTION_FILE),
        },
        ...(this.memoryNoteFile()
          ? [{
              key: 'memoryNote',
              title: 'MEMORY',
              description: t.memoryNote,
              path: this.memoryNoteFile() as string,
            }]
          : []),
        ...this.firstTurnDocs(language),
      ],
      memory: {
        panels: [workspacePanelDecl(language), historyPanelDecl(language)],
        // 工作区记忆跨场保留，但属于“清除所有数据”的范围。宪法由人格检查点管理，不随数据清除。
        storage: [
          {
            key: 'workspace',
            label: t.workspaceLabel,
            kind: 'disk',
            location: 'workspace/',
            danger: true,
            note: t.workspaceNote,
            stat: () => t.workspaceStat(this.workspaceFiles().length),
            clear: () => {
              const files = this.workspaceFiles();
              for (const f of files) rmSync(join(this.memoryDir, f), { force: true });
              return t.workspaceCleared(files.length);
            },
          },
        ],
      },
      invoke: workspaceInvoke(this.memory, language),
    };
  }

  /** 工作区里可清除的文件:宪法之外的全部(walk 本就跳过点开头,.git 不在其中) */
  private workspaceFiles(): string[] {
    return this.memory.walkFiles().filter((f) => f !== CONSTITUTION_FILE);
  }

  startRhythm(): void {
    this.heartbeat.start();
  }

  stopRhythm(): void {
    this.heartbeat.stop();
  }


  /**
   * 前缀 = 一份顶层装配模板 + 若干段模板,全部可编辑。段的数量、顺序、标题与
   * 分隔样式都在 `PREFIX.md` 里,代码只负责把值算出来。
   */
  async systemSegments(ctx: SystemPrefixContext): Promise<PrefixSegment[]> {
    // 每个 World 独占前缀段,使可见性变更保持原子性;段的外壳套同一份模板。
    const envSection = readTextFile(this.templateFile('ENV_SECTION.md'));
    const moduleSections = ctx.worlds
      .filter((m) => m.envPrompt.trim())
      .map((m) => ({
        id: m.id,
        sourceKey: m.sourceKey,
        text: renderTemplate(envSection, {
          'world.id': m.id,
          'world.envPrompt': m.envPrompt.trim(),
        }).trimEnd(),
      }));

    const rendered = renderSections(readTextFile(this.templateFile('PREFIX.md')), {
      ...this.prefixVars(ctx),
      'worlds.envPrompts': moduleSections.map((s) => s.text).join('\n'),
    });

    const sources = this.segmentSources();
    const titles = this.segmentTitles();

    return rendered.sections.flatMap((section): PrefixSegment[] => {
      if (section.name !== 'worlds.envPrompts') {
        return [{
          title: titles[section.name] ?? section.name,
          text: section.text,
          ...(sources[section.name] ? { sourceKey: sources[section.name] } : {}),
        }];
      }
      if (moduleSections.length === 0) return [{ title: 'ENVIRONMENT(无)', text: section.text }];
      const joined = moduleSections.map((s) => s.text).join('\n');
      const lead = section.text.slice(0, section.text.length - joined.length);
      return moduleSections.map((s, i) => ({
        title: `ENVIRONMENT · ${s.id}`,
        text: (i === 0 ? lead : '\n') + s.text,
        ...(s.sourceKey ? { sourceKey: s.sourceKey } : {}),
      }));
    });
  }

  /** PREFIX.md、ENV_SECTION.md 等模板路径；变体可按文件名覆盖。 */
  protected templateFile(name: string): string {
    return join(CORE_DIR, name);
  }

  /** 前缀模板各占位符的值(`worlds.envPrompts` 由 systemSegments 自己算);变体覆写成自己的那组。 */
  protected prefixVars(_ctx: SystemPrefixContext): Record<string, string> {
    return {
      'persona.orientation': this.orientation(),
      'persona.constitution': readTextFile(join(this.memoryDir, CONSTITUTION_FILE)).trim(),
      'persona.partner': this.partnerDoc(),
      'persona.memoryNote': this.memoryNote(),
      'persona.workspace': this.prefixWorkspaceListing(),
    };
  }

  /** 段名 → WebUI 标签(不进前缀)。 */
  protected segmentTitles(): Record<string, string> {
    return CORMINI_SEGMENT_TITLES;
  }

  /** 段名 → 可编辑源的 promptDoc key。记忆段有源可指只在变体给了模板文件时成立。 */
  protected segmentSources(): Record<string, string> {
    return {
      ...CORMINI_SEGMENT_SOURCES,
      ...(this.memoryNoteFile() ? { 'persona.memoryNote': 'memoryNote' } : {}),
    };
  }

  /**
   * 记忆约定说明的源文件(CortiV 的观众档案约定);基类没有这一段,返回 null
   * 走模板缺省。给了路径就自动成为一份可编辑的 promptDoc,段能指回源。
   */
  protected memoryNoteFile(): string | null {
    return null;
  }

  /**
   * 搭档主档的源文件(一对一关系记忆,如 CortiV 的 PHANT.md);基类没有这一段,
   * 返回 null 展开成空串。文件通常住工作区(她与梦都会改),所以读取要容错:
   * 「清除所有数据」会把它删掉,前缀装配不能因此炸掉。
   */
  protected partnerDocFile(): string | null {
    return null;
  }

  /** 前缀 PARTNER 段此刻的文本;现读,编辑即生效(与 ORIENTATION 同)。 */
  protected partnerDoc(): string {
    const file = this.partnerDocFile();
    if (!file) return '';
    try {
      return readTextFile(file).trim();
    } catch {
      return '';
    }
  }

  /** 前缀 MEMORY 段此刻的文本;现读,编辑即生效(与 ORIENTATION 同)。 */
  protected memoryNote(): string {
    const file = this.memoryNoteFile();
    return file ? readTextFile(file).trim() : '';
  }

  /**
   * 合成开头 = 首轮对话(风格锚):三份源文件各一段,开关 context.firstTurn。user 或 reply
   * 为空白时整轮不送,文件缺失当空。item id 固定:内容不变时每次请求的前缀逐字相同。
   */
  sessionHead(): Item[] {
    const dir = this.firstTurnDir;
    if (!dir || !this.context().firstTurn) return [];
    const read = (name: string): string => {
      try {
        return readTextFile(join(dir, name)).trim();
      } catch {
        return '';
      }
    };
    const user = read(FIRST_TURN_FILES.user);
    const reply = read(FIRST_TURN_FILES.reply);
    if (!user || !reply) return [];
    const thinking = read(FIRST_TURN_FILES.thinking);
    const items: Item[] = [
      { type: 'message', id: 'msg_first_turn_user', status: 'completed', role: 'user', content: [{ type: 'input_text', text: user }] },
    ];
    if (thinking) items.push({ type: 'reasoning', id: 'rs_first_turn', summary: [], content: [{ type: 'reasoning_text', text: thinking }] });
    items.push({ type: 'message', id: 'msg_first_turn_reply', status: 'completed', role: 'assistant', content: [{ type: 'output_text', text: reply, annotations: [] }] });
    return items;
  }

  /** 首轮对话三份源文件的 WebUI 声明(Persona 页提示词页签经 /api/prompts 读写)。 */
  protected firstTurnDocs(language: Language = 'zh'): PromptDocDecl[] {
    const dir = this.firstTurnDir;
    if (!dir) return [];
    const t = webUiText(language);
    return [
      {
        key: 'firstTurn.user',
        title: t.firstTurnUser,
        description: t.firstTurnUserDesc,
        path: join(dir, FIRST_TURN_FILES.user),
      },
      {
        key: 'firstTurn.thinking',
        title: t.firstTurnThinking,
        description: t.firstTurnThinkingDesc,
        path: join(dir, FIRST_TURN_FILES.thinking),
      },
      {
        key: 'firstTurn.reply',
        title: t.firstTurnReply,
        description: t.firstTurnReplyDesc,
        path: join(dir, FIRST_TURN_FILES.reply),
      },
    ];
  }

  /** 各模板占位符此刻的值(纯展示,WebUI 旁注用)。 */
  promptVarValues(_ctx?: { now: Date; timezone: string }): Record<string, string> {
    return {
      'persona.orientation': this.orientation(),
      'persona.constitution': readTextFile(join(this.memoryDir, CONSTITUTION_FILE)).trim(),
      'persona.memoryNote': this.memoryNote(),
      'persona.workspace': this.prefixWorkspaceListing(),
    };
  }

  /**
   * 前缀里的工作区清单。大目录折叠为一行计数(每场几十份交接笔记会撑爆缓存前缀);
   * list_files 指定目录时全量。变体经 prefixFolds() 追加自己的折叠目录。
   * 其余目录直属文件超过 LIST_DIR_CAP 份的,同样折叠为一行计数(场次蒸馏一场几份,会越攒越多)。
   * Fallback:一棵子树逐行列出的路径总字符数超过 wholeReadFallbackChars() 时,整棵折成一行计数
   * (每层只有几份、总数上万的深树)。点名这个目录的 list_files 能看到全部,常驻前缀里的一棵子树
   * 不比一次整份读取能交回的更大。交接没能把计数压回软阈值(见 handoffFellShort)后,只列顶层各项与计数。
   */
  protected prefixWorkspaceListing(): string {
    const files = this.memory.walkFiles();
    if (files.length === 0) return 'Your workspace is empty.';
    const folds = this.prefixFolds();
    const rest = files.filter((f) => !folds.some((d) => f.startsWith(d.prefix)));
    const shown = this.compactListingAt === this.softThreshold()
      ? topLevelLines(rest)
      : foldedLines(rest, this.wholeReadFallbackChars());
    for (const d of folds) {
      const n = files.filter((f) => f.startsWith(d.prefix)).length;
      if (n > 0) shown.push(d.line(n));
    }
    return `Files in your workspace:\n${shown.map((f) => `- ${f}`).join('\n')}`;
  }

  /** 前缀清单里折叠为计数的目录;变体覆写时先取 super 再追加。 */
  protected prefixFolds(): Array<{ prefix: string; line: (n: number) => string }> {
    return [
      {
        prefix: HANDOFF_DIR,
        line: (n) => `${HANDOFF_DIR} (${n} 份交接笔记;list_files 指定 dir 为 ${HANDOFF_DIR.replace(/\/$/, '')} 可列出全部)`,
      },
      {
        prefix: BLOBS_DIR,
        line: (n) => `${BLOBS_DIR} (${n} 份二进制;list_files 指定 dir 为 ${BLOBS_DIR.replace(/\/$/, '')} 可列出全部,read_file 看图)`,
      },
    ];
  }

  onOpening(ctx: { reason: SessionOpeningReason }): void {
    this.core?.injectInternal(this.openingNotice(ctx.reason), 'opening');
  }

  protected openingNotice(reason: SessionOpeningReason): string {
    return reason === 'restarted' ? '[system] 进程重启,session 已续上。' : '[system] session 已开始。';
  }

  /** World 装卸、可见性变化、启动失败与运行中出错只报一句;工具与环境提示词的增减随前缀重载自然体现。 */
  onWorldLifecycle(event: WorldLifecycleEvent): void {
    this.core?.injectInternal(this.worldLifecycleNotice(event), 'notice');
  }

  protected worldLifecycleNotice(event: WorldLifecycleEvent): string {
    if (event.kind === 'start-failed') return `[system] World 「${event.label}」启动失败,本次运行里没有它:${event.reason}`;
    if (event.kind === 'failed') return `[system] World 「${event.label}」运行中出错,已卸载,本次运行里没有它:${event.reason}`;
    const what = event.kind === 'visibility'
      ? (event.visible ? '重新对你可见' : '已对你隐藏,它的事件不再送到你这里')
      : event.kind === 'mounted' ? '已激活'
        : event.kind === 'unmounted' ? '已停用' : '已重启';
    return `[system] World 「${event.label}」${what}。`;
  }

  onDelivery(ctx: { events: EventEnvelope[] }): void {
    // 批内轮间的投递也走这里,只记第一次
    this.batchOpenedAt ??= Date.now();
    if (this.handedOff) {
      this.handedOff = false;
      this.floorPending = true;
    }
    const externals = ctx.events.filter((e) => e.origin === 'external');
    if (externals.length === 0) return;
    // 外部事件投递复位静默时长。
    this.heartbeat.noteActivity();
    this.core?.injectInternal(this.deliveryNotice(externals), 'notice');
  }

  /**
   * 每批外部事件的投递计数通知。覆写时保留「[system] N 条新事件」的开头,补充接在逗号之后、以句号收尾,
   * 交接笔记按这个形状剔除它。
   */
  protected deliveryNotice(externals: EventEnvelope[]): string {
    return deliveryNotice(externals.length);
  }

  /**
   * 批末压力裁量:超软阈值先注入速记提醒(她拿到一轮落笔时间——提醒项挂 flush,
   * 下一批必含它),再超就请求交接。阶段预算是自己的裁量;越过模型物理上限的
   * 强制交接在 core。
   * 交接后先看交接有没有把计数压回软阈值,见 handoffFellShort。
   */
  onBatchEnd(): void {
    const openedAt = this.batchOpenedAt;
    this.batchOpenedAt = null;
    const core = this.core;
    if (!core) return;
    const info = core.sessionInfo(MAIN);
    if (info.estTokens === null) return;
    const opening = this.floorPending ? info.openingTokens : null;
    if (opening !== null) this.floorPending = false;
    const soft = this.softThreshold();
    if (info.estTokens <= soft) {
      this.compactListingAt = null;
      this.handoffUnreachableAt = null;
      return;
    }
    // 这一批里登记的交接刚兑现:读到的是新 session,它压没压回计数由下一批的批末判断
    if (this.handedOff) return;
    if (this.handoffUnreachableAt === soft) return;
    // 交接后还没有成功的请求:下限未知,先不提醒也不交接
    if (this.floorPending) return;
    if (opening !== null && opening > soft) {
      this.handoffFellShort(core, soft, opening);
      return;
    }
    if (!this.pressureWarned) {
      this.pressureWarned = true;
      // 越过软阈值的这一批是"当前语境"的起点:交接笔记按它把上一窗切成更早的历史与最近的一段。
      // 取批末的话,这一批刚回过的话落进早段被省略,只剩提问,新 session 会再答一遍(#242)。
      this.pressureSplitAt = openedAt ?? Date.now();
      core.injectInternal(this.pressureNote(), 'notice');
      return;
    }
    core.requestContextHandoff();
  }

  /** 阶段预算 × 软阈值比例;压力裁量和 fallback 状态都按这个数记。 */
  private softThreshold(): number {
    const { maxTokens, softRatio } = this.context();
    return maxTokens * softRatio;
  }

  /**
   * 交接后第一次请求的输入是新 session 的下限:重建的前缀、工具表、交接笔记与第一批投递,不含这一批之后的
   * 工具调用与回执(批末计数含它们,批长时会越过软阈值,不能用来判断交接有没有用)。下限仍超软阈值时,
   * 改列最简清单再交接一次,请 bot 整理记忆(每个软阈值一次);已是最简清单就记下这个软阈值不可达,
   * 不再提醒与交接,照常运行。交接笔记与提醒各自唤醒一批,下限超阈值时不停下就会接连交接。
   * 两步的日志都写明操作者能做什么。
   */
  private handoffFellShort(core: CoreApi, soft: number, openingTokens: number): void {
    const { maxTokens, softRatio } = this.context();
    const remedy = '调大上下文阶段预算可以抬高软阈值;精简常驻的提示词与记忆文件、停用不需要的 World 可以减小交接后的上下文';
    if (this.compactListingAt !== soft) {
      this.compactListingAt = soft;
      core.log.warn(`交接后第一次请求的输入仍越过软阈值,前缀工作区清单改为只列顶层,再交接一次。${remedy}`, { openingTokens, maxTokens, softRatio });
      if (this.tidyAskedAt !== soft) {
        this.tidyAskedAt = soft;
        core.injectInternal(this.tidyMemoryNote(), 'notice');
      }
      core.requestContextHandoff();
      return;
    }
    this.handoffUnreachableAt = soft;
    core.log.error(`只列顶层的前缀交接后第一次请求的输入仍越过软阈值,这个软阈值下不再提醒与请求交接;计数回到软阈值内或软阈值改变后恢复。${remedy}`, {
      openingTokens, maxTokens, softRatio,
    });
  }

  /** 软阈值那一轮的速记提醒。 */
  protected pressureNote(): string {
    return (
      '[system] 交接快来了。交接会把上文全部清空,清空前最近的一段会写成交接笔记送到新会话。' +
      '很早以前的事里,你还在跟的、还想做的,现在就写进文件,再过一会儿上下文就没了。'
    );
  }

  /** 交接压不回计数时请 bot 整理记忆;只说要做什么,不提计数、前缀这些内部的东西。 */
  protected tidyMemoryNote(): string {
    return '[system] 记忆有点乱了,找个时间整理一下记忆:用不上的大批文件收进一个文件夹,过时、重复的内容精简掉。';
  }

  /**
   * 卡住恢复的成文:core 只报 {count, quietMs} 机械事实。一次抖动不值得占一条上下文。
   */
  onStallsRecovered({ count, quietMs }: { count: number; quietMs: number }): string | null {
    if (count < 2) return null;
    const span = quietMs >= 60_000
      ? `约 ${Math.round(quietMs / 60_000)} 分钟`
      : `约 ${Math.round(quietMs / 1000)} 秒`;
    return `[系统] 你刚才卡住了 ${count} 次,${span}没能说出话——不是你选择不说。现在恢复了。`;
  }

  /**
   * 交接:交回空尾,上一窗的 assistant 消息与思维链签名不回灌。清空前的一段按越过软阈值那一批的
   * 开头切成"更早"与"最近"两段渲染成交接笔记,写进 handoffs/,再各以外部事件投递进新 session
   * 第一批;醒来那句话经 injectInternal 同批到达。事务期间总线不投递。
   */
  async onHandoff(snapshot: ContextRecord[], _ctx: { hardTokens: number | null }): Promise<ContextHandoffResult> {
    const tagged = (tag: ToolTag): ReadonlySet<string> => this.core?.toolsTagged(tag) ?? new Set<string>();
    const now = new Date();
    const { maxTokens, keepRatio } = this.context();
    const note = renderHandoffNote(snapshot, {
      speechTools: tagged('speak'),
      flowTools: tagged('flow'),
      snapshotTools: tagged('snapshot'),
      now,
      // 笔记预算 = 阶段预算 × keepRatio:清空前最近的一段按它装进笔记
      budgetTokens: Math.floor(maxTokens * keepRatio),
      // 越过软阈值那一批起的是"当前语境",之前的是"更早的历史";分两条投递。
      splitAtMs: this.pressureSplitAt,
    });
    const file = `${HANDOFF_DIR}${handoffNoteStamp(now)}.md`;
    const abs = join(this.memoryDir, file);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, note.text, 'utf8');
    this.lastHandoffFile = file;
    this.pressureWarned = false;
    this.pressureSplitAt = null;
    this.handedOff = true;
    // 醒来那句话读 lastHandoffFile,所以先写文件。
    this.core?.injectInternal(this.handoffNote(), 'handoff');
    // 两段各是一条事件,同批投递(渲染进同一帧);远近之分靠各自的抬头与时间范围。
    for (const part of note.parts) this.core?.injectExternal(part.text, HANDOFF_NOTE_TYPE);
    return { tail: this.handoffTail(snapshot) };
  }

  /** 交接后带进新 session 的尾巴。空:新 session 只有前缀、醒来那句话和交接笔记。 */
  protected handoffTail(_snapshot: ContextRecord[]): ContextRecord[] {
    return [];
  }

  /** 交接醒来那句话:各句由 handoffNoteLines() 给,变体在其间插自己的句子。 */
  protected handoffNote(): string {
    return this.handoffNoteLines().join('');
  }

  /**
   * 交接告知使用中文以保持上下文语种。先说明空台词不能播出，再给出可执行的后续动作。
   */
  protected handoffNoteLines(): string[] {
    return [
      '[system] 交接完了。之前的上下文已经全部清空,工作区的文件都还在。',
      `清空前的一段写成了交接笔记,随这一批送到,也存在 ${this.lastHandoffFile ?? HANDOFF_DIR} 里:`,
      '按时间分段,有内容的段才送到;「最近的一段」接着现在,「更早的一段」只作参考。',
      '只有最近段保留对外发言的具体入参与实际回执,更早段整条省略这类调用。',
      '入参是当时拟发出的内容,对方是否收到、收到多少要看回执和后续事件;已受理不代表已经送达。',
      '自然接续当前话题或动作,不必口头表示意识到暂停、清空或交接。旧发言和折叠后的片段不作句式或长短的范本。',
      '对外交流的工具不要输出空内容,空的一个字也发不出去。',
      '想说话就把话直接写进调用里。这轮不想说,就调 end_turn。',
    ];
  }


  declareSessions(): SessionDecl[] {
    const self = this;
    return [
      {
        id: MAIN,
        label: 'main',
        rounds: () => ({ soft: this.caps.soft, hard: this.caps.hard, softHint: () => this.softCapHint() }),
        persistent: true,
        receivesEvents: true,
        get outputTap() { return self.outputTap(); },
        // 自有尾巴排在 World 工具之后:工具表顺序直接影响请求前缀的缓存命中
        tools: () => [...this.tools(), ...this.ioTools(), ...this.mainTailTools()],
        deferredTools: {
          names: () => this.ioTools().map((tool) => tool.name),
          discovery: (available, load) => ({
            ...DISCOVER_TOOLS_DECL,
            handler: async (args) => {
              const query = typeof args.query === 'string' ? args.query.toLowerCase() : '';
              const names = Array.isArray(args.names) ? args.names.filter((name): name is string => typeof name === 'string') : [];
              const loaded = load(names);
              const matches = available().filter((tool) => `${tool.name} ${tool.description}`.toLowerCase().includes(query));
              return JSON.stringify({ loaded, tools: matches.map(({ name, description }) => ({ name, description })) });
            },
          }),
        },
      },
    ];
  }

  /** 主 session 排在 World 工具之后的自有工具;变体追加自己的(闹钟)。 */
  protected mainTailTools(): ToolDef[] {
    return [endTurnTool()];
  }

  ownToolNames(): string[] {
    return [...new Set([...this.tools(), ...this.mainTailTools(), DISCOVER_TOOLS_DECL].map(tool => tool.name))];
  }

  private sortedWorlds(): World[] {
    return [...this.worlds].sort((a, b) => a.id.localeCompare(b.id));
  }

  /** 软轮数上限那一轮拼在回执末尾的提醒;变体可改措辞或返回 null 不提醒。 */
  protected softCapHint(): string | null {
    return '[system] 这一轮已经连续行动很多步。手上的事做完就调 end_turn 结束这一轮。';
  }

  /** 挂载 World 的工具(可给 tag 只取一类,如 fork 只拿 read 类);World 可见性由 core 在工具装配后过滤。 */
  protected ioTools(tag?: ToolTag): ToolDef[] {
    const all = this.sortedWorlds().flatMap((m) => m.tools());
    return tag ? all.filter((t) => t.tags.includes(tag)) : all;
  }

  /**
   * 主 session 的输出旁路:挂载 World 的接收器扇成一个 tap。没有任何接收器时不声明。
   * 每批投递时现取,World 运行中挂载/卸载即生效。
   */
  private outputTap(): OutputTap | undefined {
    const taps = this.sortedWorlds().flatMap((m) => {
      const tap = m.outputTap?.();
      return tap ? [tap] : [];
    });
    if (taps.length === 0) return undefined;
    if (taps.length === 1) return taps[0];
    return {
      onEvent: (event) => { for (const t of taps) t.onEvent(event); },
      externalizes: (event) => taps.some((t) => (t.externalizes?.(event) ?? defaultExternalizes(event))),
      onRoundEnd: () => { for (const t of taps) t.onRoundEnd?.(); },
      onAbort: (reason) => { for (const t of taps) t.onAbort?.(reason); },
    };
  }


  /**
   * 她对记忆的全部动作面。换记忆实现就是换掉这一份的内容(见 workspaceTools.ts);
   * 传进去的四项是工具要问Persona的事,变体覆写哪个方法就改哪处行为。
   */
  protected tools(): ToolDef[] {
    return [
      ...workspaceTools({
        memory: this.memory,
        writeGuard: (op, path, role) => this.writeGuard(op, path, role),
        moveGuard: (from, to, role) => this.moveGuard(from, to, role),
        wholeReadFallbackChars: () => this.wholeReadFallbackChars(),
        readOverride: (path) => this.readOverride(path),
        prefixResidentFiles: () => this.prefixResidentFiles(),
      }),
      saveBlobTool({
        blobs: this.blobs,
        core: () => this.core,
        guard: (path, role) => this.writeGuard('write', path, role),
      }),
    ];
  }

  /**
   * 写类工具的准入:返回一句拒绝理由就不动文件,null 放行。基类不设限;变体按自己的
   * 写纪律覆写(按 session 角色分区、容量守门)。`role` 是调用方 session id。
   */
  protected writeGuard(_op: 'write' | 'append' | 'rename' | 'delete', _path: string, _role: string): string | null {
    return null;
  }

  /**
   * Fallback:不给行区间的 read_file 整份交回的字符上限,超过只交回开头几行。负载是一次整份读取的回执,
   * 由 session 的上下文预算消化;取软阈值与上限之间的余量 `(1 - softRatio) × maxTokens`,一个字符最多
   * 按一个 token 算(中文接近这个上界),这样一次读取不会把 session 从软阈值直接推过上限。
   * 64000 × 0.15 = 9600 字符;128000 × 0.15 = 19200 字符。
   */
  protected wholeReadFallbackChars(): number {
    const { maxTokens, softRatio } = this.context();
    return Math.floor(maxTokens * (1 - softRatio));
  }

  /** 整份文件从 `from` 移到 `to` 的准入:缺省是源可改名、目标可写;要同时看两头的变体覆写它(如按层计数)。 */
  protected moveGuard(from: string, to: string, role: string): string | null {
    return this.writeGuard('rename', from, role) ?? this.writeGuard('write', to, role);
  }

  /** read_file 的虚拟文件:返回正文就不读盘(如随软件走的机制说明);null 走正常读取。 */
  protected readOverride(_path: string): string | null {
    return null;
  }

  /** 逐字进系统前缀的文件:删掉或移走它们等于改前缀,所以 delete_file 和整份的 move_file 不认。 */
  protected prefixResidentFiles(): string[] {
    const partner = this.partnerDocFile();
    return [join(this.memoryDir, CONSTITUTION_FILE), ...(partner ? [partner] : [])];
  }

}
