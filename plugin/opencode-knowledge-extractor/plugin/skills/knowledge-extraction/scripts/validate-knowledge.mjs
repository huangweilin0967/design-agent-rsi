#!/usr/bin/env node
/**
 * validate-knowledge.mjs —— 按《设计知识提取与评审 V2.0》校验 articles / rules / changes。
 *
 * 三层检查：
 *   1. 结构：逐行 JSON，按 references/schema.json 校验（内置迷你校验器，零依赖）。
 *   2. 跨文件（说明文档 §4 第 1 项）：文章 rule_ids 与实际规则一致；规则/建议指向存在的文章修订；
 *      证据短编号在文章内解析；建议的 rule_ids 是文章规则子集；ID 在同修订内唯一；状态/用途条件。
 *   3. 证据定位（可选 --inbox）：`opencode-session:<id>#L<n>` 能在采集到的 inbox 里找到对应消息，
 *      且 excerpt 确实出自该消息（空白归一化后的子串）。对应验收第 6 项「反向检索」。
 *
 * 用法
 *   node validate-knowledge.mjs --dir ./knowledge                      # 校验知识库三份文件
 *   node validate-knowledge.mjs --staging ./knowledge/_staging/<run>    # 校验一次提取的暂存结果
 *   node validate-knowledge.mjs articles.jsonl rules.jsonl changes.jsonl
 *   选项：--schema schema.json  --inbox ./knowledge（知识库根目录，脚本自己找 _inbox/sessions）  --type articles|rules|changes（只看一种，跳过跨文件）
 *        --strict-locators（定位无法反查视为错误）  --real-only（example=true 视为错误）  --json
 *
 * 退出码：0 全部通过；1 有错误（警告不算）；2 用法/读取错误。
 */
import { realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { EXIT, RECORD_TYPES, findRecordFiles, parseArgs, readJsonIfExists, readJsonl } from './lib.mjs';
import { compileSchema } from './json-schema-mini.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const SPEC = {
  help: { flag: true },
  dir: { value: true },
  staging: { value: true },
  schema: { value: true },
  inbox: { value: true },
  type: { value: true },
  'strict-locators': { flag: true },
  'real-only': { flag: true },
  json: { flag: true },
};

/** 证据定位格式：opencode-session:<会话 id>#L<消息序号 seq>。 */
export const LOCATOR_SCHEMES = Object.freeze(['opencode-session']);
export const LOCATOR_RE = /^opencode-session:([A-Za-z0-9._-]+)#L(\d+)$/;

/** 解析证据定位；不是本格式返回 undefined。返回里不带前缀，前缀用 locatorScheme() 取。 */
export function parseLocator(locator) {
  const match = LOCATOR_RE.exec(String(locator ?? ''));
  return match ? { sessionId: match[1], line: Number(match[2]) } : undefined;
}

/** 证据定位的前缀（opencode-session）；不是本格式返回 undefined。 */
export function locatorScheme(locator) {
  return LOCATOR_RE.test(String(locator ?? '')) ? 'opencode-session' : undefined;
}

/** 空白归一化（用于 excerpt 子串比对）。 */
export function normalizeText(text) {
  return String(text ?? '').replace(/\s+/g, ' ').trim();
}

function usage(code = EXIT.USAGE) {
  process.stderr.write(
    [
      '用法: node validate-knowledge.mjs (--dir <知识库目录> | --staging <暂存目录> | <articles> <rules> <changes>)',
      '      [--schema schema.json] [--inbox ./knowledge] [--type articles|rules|changes]',
      '      [--strict-locators] [--real-only] [--json]',
    ].join('\n') + '\n',
  );
  process.exit(code);
}

/** 读取一种记录文件：附带行号；JSON 解析失败记为错误并跳过。 */
export async function loadRecords(path) {
  const rows = [];
  for await (const item of readJsonl(path)) {
    if (item.record === undefined) throw Object.assign(new Error(`不是合法 JSON：${item.error.message}`), { line: item.line });
    rows.push({ record: item.record, line: item.line, file: path });
  }
  return rows;
}

/**
 * 跨文件约束。`loaded` 形如 { articles: rows, rules: rows, changes: rows }（缺省的键表示本次未提供该文件）。
 * @returns `{ errors: [{where,message}], warnings: [...] }`
 */
export function crossCheck(loaded, { realOnly = false } = {}) {
  const errors = [];
  const warnings = [];
  const err = (where, message) => errors.push({ where, message });
  const warn = (where, message) => warnings.push({ where, message });
  const exampleProblem = (where, message) => (realOnly ? err : warn)(where, message);

  const articles = loaded.articles ?? [];
  const rules = loaded.rules ?? [];
  const changes = loaded.changes ?? [];

  const articleIndex = new Map(); // id@rev → row
  for (const row of articles) {
    const key = `${row.record.id}@${row.record.revision}`;
    if (articleIndex.has(key)) err(`${row.file}:${row.line}`, `文章 ${key} 重复`);
    articleIndex.set(key, row);
    if (row.record.example === true) exampleProblem(`${row.file}:${row.line}`, `文章 ${key} 的 example 为 true`);
    const ids = row.record.evidence.map((e) => e.id);
    if (new Set(ids).size !== ids.length) err(`${row.file}:${row.line}`, `文章 ${key} 的证据 ID 重复`);
    for (const e of row.record.evidence) {
      if (/^opencode-session:/.test(e.locator) && !parseLocator(e.locator)) warn(`${row.file}:${row.line}`, `证据 ${e.id} 的定位应为 opencode-session:<id>#L<序号>`);
    }
  }

  const rulesByArticle = new Map(); // article_id@rev → rows
  const ruleIndex = new Set(); // id@rev
  for (const row of rules) {
    const r = row.record;
    const key = `${r.id}@${r.revision}`;
    if (ruleIndex.has(key)) err(`${row.file}:${row.line}`, `规则 ${key} 重复`);
    ruleIndex.add(key);
    const aKey = `${r.article_id}@${r.article_revision}`;
    if (!rulesByArticle.has(aKey)) rulesByArticle.set(aKey, []);
    rulesByArticle.get(aKey).push(row);
    if (r.example === true) exampleProblem(`${row.file}:${row.line}`, `规则 ${key} 的 example 为 true`);
    if (r.status !== '可用' && r.use !== '仅供查阅') err(`${row.file}:${row.line}`, `规则 ${key} 状态为 ${r.status}，用途却为 ${r.use}`);
    const checkIds = r.checks.map((c) => c.id);
    if (new Set(checkIds).size !== checkIds.length) err(`${row.file}:${row.line}`, `规则 ${key} 的检查项 ID 重复`);
    const article = articleIndex.get(aKey);
    if (!article) {
      if (loaded.articles) err(`${row.file}:${row.line}`, `规则 ${key} 指向不存在的文章修订 ${aKey}`);
      continue;
    }
    const evidenceIds = new Set(article.record.evidence.map((e) => e.id));
    const missing = r.evidence_ids.filter((id) => !evidenceIds.has(id));
    if (missing.length > 0) err(`${row.file}:${row.line}`, `规则 ${key} 引用了文章 ${aKey} 中不存在的证据：${missing.join(', ')}`);
  }

  if (loaded.articles && loaded.rules) {
    for (const [key, article] of articleIndex) {
      const actual = new Set((rulesByArticle.get(key) ?? []).map((row) => row.record.id));
      const declared = new Set(article.record.rule_ids);
      for (const id of declared) if (!actual.has(id)) err(`${article.file}:${article.line}`, `文章 ${key} 的 rule_ids 含不存在的规则 ${id}`);
      for (const id of actual) if (!declared.has(id)) err(`${article.file}:${article.line}`, `文章 ${key} 未声明实际存在的规则 ${id}`);
    }
  }

  const seenChanges = new Set();
  for (const row of changes) {
    const c = row.record;
    if (seenChanges.has(c.id)) err(`${row.file}:${row.line}`, `建议 ${c.id} 重复`);
    seenChanges.add(c.id);
    const aKey = `${c.article_id}@${c.article_revision}`;
    const article = articleIndex.get(aKey);
    if (!article) {
      if (loaded.articles) err(`${row.file}:${row.line}`, `建议 ${c.id} 指向不存在的文章修订 ${aKey}`);
      continue;
    }
    const stray = c.rule_ids.filter((id) => !article.record.rule_ids.includes(id));
    if (stray.length > 0) err(`${row.file}:${row.line}`, `建议 ${c.id} 引用了文章 ${aKey} 之外的规则：${stray.join(', ')}`);
    const evidenceIds = new Set(article.record.evidence.map((e) => e.id));
    const missing = c.evidence_ids.filter((id) => !evidenceIds.has(id));
    if (missing.length > 0) err(`${row.file}:${row.line}`, `建议 ${c.id} 引用了文章中不存在的证据：${missing.join(', ')}`);
    if (c.example === true) exampleProblem(`${row.file}:${row.line}`, `建议 ${c.id} 的 example 为 true`);
    if (JSON.stringify(c.scope) !== JSON.stringify(article.record.scope)) warn(`${row.file}:${row.line}`, `建议 ${c.id} 的 scope 与文章 ${aKey} 不同（推广/收窄请确认是有意的）`);
    if (c.action === '待比对' && c.baseline?.checked === true) warn(`${row.file}:${row.line}`, `建议 ${c.id} 为待比对却已标记 checked=true`);
    if (c.counts && c.counts.designers === 0 && c.counts.tasks > 0) warn(`${row.file}:${row.line}`, `建议 ${c.id} 的 counts 设计师数为 0 却有任务数`);
  }
  return { errors, warnings };
}

/**
 * 证据定位反查：在 inbox 里找到对应消息，并核对 excerpt 出自该消息。
 * @returns `{ errors, warnings, checked }`
 */
export async function locatorCheck(loaded, inbox, { strict = false } = {}) {
  const errors = [];
  const warnings = [];
  const cache = new Map();
  async function loadSession(id) {
    if (cache.has(id)) return cache.get(id);
    const safe = id.replace(/[^A-Za-z0-9._-]/g, '_');
    const session = await readJsonIfExists(join(inbox, '_inbox', 'sessions', `${safe}.json`));
    cache.set(id, session);
    return session;
  }
  let checked = 0;
  for (const row of loaded.articles ?? []) {
    for (const e of row.record.evidence ?? []) {
      const parsed = parseLocator(e.locator);
      if (!parsed) continue;
      checked += 1;
      const where = `${row.file}:${row.line} 证据 ${e.id}`;
      const session = await loadSession(parsed.sessionId);
      if (!session) {
        (strict ? errors : warnings).push({ where, message: `inbox 中没有会话 ${parsed.sessionId}（先运行采集脚本，或该会话被排除）` });
        continue;
      }
      const message = session.messages.find((m) => m.id === e.locator.slice(`${locatorScheme(e.locator)}:`.length));
      if (!message) {
        (strict ? errors : warnings).push({ where, message: `会话 ${parsed.sessionId} 中没有 ${parsed.line} 行对应的消息` });
        continue;
      }
      const excerpt = normalizeText(e.excerpt);
      if (excerpt.length > 0 && !normalizeText(message.text).includes(excerpt.slice(0, 60))) {
        warnings.push({ where, message: `excerpt 开头 60 字未出现在第 ${parsed.line} 行消息（${message.role}）中，请核对引用是否出自该消息` });
      }
    }
  }
  return { errors, warnings, checked };
}

async function main() {
  const args = parseArgs(process.argv.slice(2), SPEC);
  if (args.help) usage(EXIT.OK);
  const schemaPath = resolve(args.schema ?? join(here, '..', 'references', 'schema.json'));
  const schema = await readJsonIfExists(schemaPath);
  if (!schema) {
    process.stderr.write(`找不到 schema：${schemaPath}\n`);
    process.exit(EXIT.USAGE);
  }
  const report = { ok: true, files: {}, counts: {}, errors: [], warnings: [] };

  // ---- 定位要校验的文件 ------------------------------------------------------
  let paths = {};
  if (args.dir) paths = await findRecordFiles(resolve(args.dir));
  else if (args.staging) paths = await findRecordFiles(resolve(args.staging));
  else if (args._.length > 0) {
    const names = args._.flatMap((v) => v.split(','));
    [paths.articles, paths.rules, paths.changes] = names;
  } else usage();
  if (args.type) {
    if (!RECORD_TYPES.some((t) => t.type === args.type)) usage();
    paths = { [args.type]: paths[args.type] };
  }
  for (const type of Object.keys(paths)) if (!paths[type]) delete paths[type];
  if (Object.keys(paths).length === 0) {
    process.stderr.write('没有找到可校验的记录文件（articles/rules/changes 的 .jsonl 或 .json）。\n');
    process.exit(EXIT.USAGE);
  }

  // ---- 1. 结构：按文件类型对应的 schema 分支校验（根 oneOf 无法发现「放错文件」） ------
  const validateRoot = compileSchema(schema).validate;
  const byDef = Object.fromEntries(Object.entries(schema.$defs ?? {}).map(([k, v]) => [k, compileSchema(v, schema).validate]));
  const loaded = {};
  for (const { type, schemaRef } of RECORD_TYPES) {
    const path = paths[type];
    if (!path) continue;
    report.files[type] = path;
    const rows = [];
    let invalid = 0;
    for await (const item of readJsonl(path)) {
      const where = `${path}:${item.line}`;
      if (item.record === undefined) {
        invalid += 1;
        report.errors.push({ where, message: `不是合法 JSON：${item.error.message}` });
        continue;
      }
      const result = byDef[schemaRef]?.(item.record) ?? validateRoot(item.record);
      if (result.valid) {
        rows.push({ record: item.record, line: item.line, file: path });
        continue;
      }
      invalid += 1;
      const guess = ['article', 'rule', 'change'].find((k) => k !== schemaRef && byDef[k]?.(item.record).valid);
      if (guess) report.errors.push({ where, message: `这是 ${guess} 类型的记录，却放在 ${type} 文件里` });
      else report.errors.push({ where, message: result.errors.slice(0, 3).map((e) => `${e.path || '/'} ${e.message}`).join('；') });
    }
    loaded[type] = rows;
    report.counts[type] = { total: invalid + rows.length, valid: rows.length, invalid };
  }

  // ---- 2. 跨文件 --------------------------------------------------------------
  if (!args.type) {
    const { errors, warnings } = crossCheck(loaded, { realOnly: args['real-only'] });
    report.errors.push(...errors);
    report.warnings.push(...warnings);
  }

  // ---- 3. 证据定位（可选） -----------------------------------------------------
  if (args.inbox) {
    const { errors, warnings, checked } = await locatorCheck(loaded, resolve(args.inbox), { strict: args['strict-locators'] });
    report.errors.push(...errors);
    report.warnings.push(...warnings);
    report.locators_checked = checked;
  }

  report.ok = report.errors.length === 0;
  if (args.json) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else {
    for (const type of Object.keys(report.counts)) {
      const c = report.counts[type];
      process.stdout.write(`${type.padEnd(8)} 共 ${String(c.total).padStart(4)} 条，结构有效 ${c.valid}${c.invalid ? `，无效 ${c.invalid}` : ''}\n`);
    }
    for (const p of report.errors) process.stdout.write(`  错误  ${p.where}\n        ${p.message}\n`);
    for (const p of report.warnings) process.stdout.write(`  警告  ${p.where}\n        ${p.message}\n`);
    const shown = report.errors.length + report.warnings.length;
    process.stdout.write(report.ok ? `通过：${report.errors.length} 个错误，${report.warnings.length} 个警告。\n` : `未通过：${report.errors.length} 个错误。\n`);
    if (shown > 60) process.stdout.write(`  （共 ${shown} 条问题，--json 查看全部）\n`);
  }
  process.exit(report.ok ? EXIT.OK : EXIT.INVALID);
}

// 只在作为命令直接执行时运行 main；被 import（例如单元测试引用纯函数）时不执行。
// 比较真实路径：经符号链接（例如 profile 目录下的 node_modules/@local/... 链接到源码目录）调用时，
// argv[1] 是链接路径，而 import.meta.url 已被 Node 解析成真实路径，直接比较会让脚本静默不执行。
const isMain = (() => {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(resolve(process.argv[1])) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
})();

if (isMain) {
  main().catch((error) => {
    process.stderr.write(`validate-knowledge: ${error.stack ?? error}\n`);
    process.exit(EXIT.USAGE);
  });
}
