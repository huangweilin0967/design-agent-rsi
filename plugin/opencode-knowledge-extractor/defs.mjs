/**
 * defs.mjs —— OpenCode v2 插件用到的“读文件、拆 frontmatter”的纯函数，零依赖，Node ≥ 20。
 *
 * 插件 index.js 在加载时从这里拿到两样东西：
 *   - 子代理定义：plugin/agents/knowledge-extractor.md（OpenCode Markdown agent 格式）；
 *   - 技能定义：plugin/skills/knowledge-extraction/SKILL.md（原样复制，含 scripts/ 与 references/）。
 * 这里不碰提取逻辑：SKILL.md 正文、scripts/、references/ 一律原样读取，不改写、不裁剪。
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 插件根目录（package.json 所在目录，也就是本文件所在目录）。 */
export const PLUGIN_ROOT = dirname(fileURLToPath(import.meta.url));
/** OpenCode 里的插件 ID（`-knowledge-extractor` 可禁用本插件）。 */
export const PLUGIN_ID = 'knowledge-extractor';
/** 子代理 ID（提示词与验收案例都引用它）。 */
export const AGENT_ID = 'knowledge_extractor';
export const AGENT_FILE = join(PLUGIN_ROOT, 'plugin', 'agents', 'knowledge-extractor.md');
/** 技能 ID（SKILL.md 所在目录名）。 */
export const SKILL_ID = 'knowledge-extraction';
export const SKILL_DIR = join(PLUGIN_ROOT, 'plugin', 'skills', SKILL_ID);
export const SKILL_FILE = join(SKILL_DIR, 'SKILL.md');
/** 命令 /knowledge-extractor 发出的默认指令。 */
export const DEFAULT_PROMPT = '用 knowledge_extractor 子代理从最近的 OpenCode 对话里提取设计知识，存到 ./knowledge';

/**
 * 解析带 YAML frontmatter 的 Markdown：只支持本插件用到的形式——
 * `key: value` 行、`#` 注释行、用成对引号包住的标量。返回 `{ meta, body }`，body 已去掉首尾空白。
 * 没有 frontmatter 时 meta 为空对象（SKILL.md 与 agent 文件都应有 frontmatter，缺失由调用方决定是否报错）。
 * @param text - 文件全文
 */
export function parseFrontmatter(text) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!match) return { meta: {}, body: String(text ?? '').trim() };
  const meta = {};
  for (const rawLine of match[1].split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length === 0 || line.startsWith('#')) continue;
    const idx = line.indexOf(':');
    if (idx <= 0) continue; // 不是 key: value 的行（本插件的 frontmatter 不需要更复杂的 YAML）
    const key = line.slice(0, idx).trim();
    meta[key] = unquote(line.slice(idx + 1).trim());
  }
  return { meta, body: match[2].trim() };
}

/** 去掉成对的双引号或单引号；引号内的转义按 YAML 双引号规则还原 \" 与 \\。 */
function unquote(value) {
  if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) return value.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
  if (value.length >= 2 && value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1).replace(/''/g, "'");
  return value;
}

/**
 * 读取子代理定义：description / mode / color / model 来自 frontmatter，正文即 system prompt。
 * @param file - Markdown agent 文件路径
 */
export function readAgentDefinition(file = AGENT_FILE) {
  const { meta, body } = parseFrontmatter(readFileSync(file, 'utf8'));
  if (!meta.description) throw new Error(`${file} 缺少 description（OpenCode 用它判断何时启动这个子代理）`);
  if (body.length === 0) throw new Error(`${file} 没有正文（正文即子代理的 system prompt）`);
  return {
    id: AGENT_ID,
    description: String(meta.description),
    mode: meta.mode === 'primary' || meta.mode === 'all' ? meta.mode : 'subagent',
    color: typeof meta.color === 'string' && meta.color.trim() ? meta.color.trim() : undefined,
    model: typeof meta.model === 'string' && meta.model.trim() ? meta.model.trim() : undefined,
    system: body,
  };
}

/**
 * 读取技能定义：name / description 来自 SKILL.md frontmatter，正文即技能内容（SKILL.md 原样）。
 * @param file - SKILL.md 路径
 */
export function readSkillDefinition(file = SKILL_FILE) {
  const { meta, body } = parseFrontmatter(readFileSync(file, 'utf8'));
  if (!meta.description) throw new Error(`${file} 缺少 description（没有它 OpenCode 不会向模型展示这个技能）`);
  return { id: SKILL_ID, name: String(meta.name ?? SKILL_ID), description: String(meta.description), content: body };
}

/** 追加到子代理 system prompt 末尾的一行：告诉它技能目录在哪，便于直接运行脚本或读 SKILL.md。 */
export function skillPathNote(dir = SKILL_DIR) {
  return `技能目录：${dir}（SKILL.md、scripts/、references/ 均在此；SKILL.md 里说的 $SKILL_DIR 指的就是它）。`;
}
