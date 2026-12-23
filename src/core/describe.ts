/** 自描述的拼法。不引用 Node 的模块:在网页里跑的 World 也用它。 */
import type { DescribeText, ToolDescribe, ToolSpec } from './types.ts';

/**
 * 由工具声明拼出自描述里的工具:取发给模型的字段与标签,`summaries` 按工具名给每个工具一句给人看的话。
 * World 与 Persona 共用。
 */
export function describeTools(
  decls: readonly ToolSpec[],
  summaries: Readonly<Record<string, DescribeText>>,
): ToolDescribe[] {
  return decls.map(({ name, description, parameters, tags }) => ({
    name, description, parameters, tags, summary: summaries[name],
  }));
}
