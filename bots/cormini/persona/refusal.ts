import type { Language } from 'cortico/core/language.ts';
import { panelText } from './strings.ts';

type PanelText = ReturnType<typeof panelText>;

/**
 * 工作区或 Git 拒绝了一次操作。`message` 给 agent 和日志,措辞不随界面语言变;
 * `describe` 是同一件事给操作员看的话,由面板按请求语言取。
 */
export class WorkspaceError extends Error {
  constructor(message: string, readonly describe?: (t: PanelText) => string) { super(message); }
}

/** 执行一次面板操作,把 `WorkspaceError` 换成请求语言的说法。 */
export async function inPanelLanguage<T>(language: Language, run: () => T | Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if (err instanceof WorkspaceError && err.describe) throw new Error(err.describe(panelText(language)), { cause: err });
    throw err;
  }
}
