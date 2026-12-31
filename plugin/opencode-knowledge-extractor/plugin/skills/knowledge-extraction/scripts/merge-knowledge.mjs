#!/usr/bin/env node
/**
 * merge-knowledge.mjs —— 把一次提取的暂存结果合并进本地知识库（articles / rules / changes）。
 *
 * 为什么要经脚本落盘，而不是让模型直接改知识库文件：
 *   - 幂等：同一条 (id, revision) 内容相同就跳过，重复导入不会膨胀（验收 F01）；
 *   - 稳定 ID：以 `A-tmp…` 命名的新文章按「标题 + 分类 + 项目」哈希成 `A-xxxxxxxxxx`，
 *     同一知识再次提取得到同一 ID，自然去重；规则/建议的引用随之重写；
 *   - 完整性：规则/建议引用的文章修订必须存在，文章的 rule_ids 必须与实际规则一致，否则拒绝写入；
 *   - 安全：写前备份到 <into>/_backup/<时间>/，原子写入。
 *
 * 用法
 *   node merge-knowledge.mjs --from <暂存目录 | 单个文件> --into ./knowledge
 *        [--type articles|rules|changes]（单个文件时指定） [--ext jsonl|json]
 *        [--keep-history]（同 id 不同内容时追加为修订号+1，而不是原地替换）
 *        [--allow-dangling]（允许引用悬空/不一致）  [--allow-example]
 *        [--dry-run]  [--json]  [--report <path>]
 *
 * 退出码：0 写入成功（或 dry-run 无阻塞性问题）；1 有被拒绝的记录；2 用法错误。
 */
import { copyFile, mkdir, readdir, rm } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  EXIT,
  RECORD_TYPES,
  compactTimestamp,
  deepEqual,
  findRecordFiles,
  parseArgs,
  readJsonl,
  stableId,
  writeFileAtomic,
  writeJson,
} from './lib.mjs';

const SPEC = {
  from: { value: true },
  into: { value: true },
  type: { value: true },
  ext: { value: true },
  'keep-history': { flag: true },
  'allow-dangling': { flag: true },
  'allow-example': { flag: true },
  'dry-run': { flag: true },
  json: { flag: true },
  report: { value: true },
  help: { flag: true },
};
const TEMP_ID = /^A-tmp/;
const RULE_SUFFIX = /-R(\d+)$/;

function usage(code = EXIT.USAGE) {
  process.stderr.write(
    [
      '用法: node merge-knowledge.mjs --from <暂存目录 | 单个文件> --into ./knowledge',
      '      [--type articles|rules|changes] [--ext jsonl|json] [--keep-history] [--allow-dangling] [--allow-example]',
      '      [--dry-run] [--json] [--report <path>]',
    ].join('\n') + '\n',
  );
  process.exit(code);
}

/** 读 JSONL 文件为对象数组；空行忽略；坏行抛错。 */
export async function readRecords(path) {
  const out = [];
  for await (const item of readJsonl(path)) {
    if (item.record === undefined) throw new Error(`${path}:${item.line} 不是合法 JSON：${item.error.message}`);
    out.push(item.record);
  }
  return out;
}

/**
 * 规范化临时 ID：`A-tmp…` → 稳定哈希 ID，并同步重写规则与建议里的引用。
 * @returns `{ articles, rules, changes, idMap }`
 */
export function canonicalizeIds(batches) {
  const idMap = new Map(); // 临时文章 id → 规范 id
  const ruleIdMap = new Map(); // 临时规则 id → 规范规则 id
  const articles = (batches.articles ?? []).map((a) => {
    const id = TEMP_ID.test(a.id) ? stableId('A-', [a.title, a.category, a.subcategory ?? '', a.scope?.level, a.scope?.project_id ?? ''], 10) : a.id;
    idMap.set(a.id, id);
    return { ...a, id };
  });
  const rules = (batches.rules ?? []).map((r) => {
    const articleId = idMap.get(r.article_id) ?? r.article_id;
    const suffix = RULE_SUFFIX.exec(r.id)?.[1];
    const previousId = r.id;
    let id = r.id;
    if (suffix !== undefined) id = `${articleId}-R${suffix}`;
    else {
      const base = r.id.replace(RULE_SUFFIX, '');
      if (idMap.has(base)) id = `${idMap.get(base)}${r.id.slice(base.length)}`;
    }
    ruleIdMap.set(r.id, id);
    const next = { ...r, id, article_id: articleId };
    // 检查项 ID 形如 `<规则 ID>-T01`，必须随规则 ID 一起改写，否则合并后仍指向不存在的临时文章；
    // 不以旧规则 ID 开头的检查项 ID 保持原样。
    if (Array.isArray(r.checks)) {
      next.checks = r.checks.map((t) => (
        t && typeof t.id === 'string' && t.id.startsWith(`${previousId}-`)
          ? { ...t, id: `${id}${t.id.slice(previousId.length)}` }
          : t
      ));
    }
    return next;
  });
  // 文章与建议里的 rule_ids 都随规则 ID 重写。
  const remapRules = (ids) => ids.map((rid) => ruleIdMap.get(rid) ?? rid);
  const changes = (batches.changes ?? []).map((c) => {
    const articleId = idMap.get(c.article_id) ?? c.article_id;
    const id = c.article_id !== articleId ? `C-${articleId}` : c.id;
    return { ...c, id, article_id: articleId, rule_ids: remapRules(c.rule_ids) };
  });
  // 随文章一起提交了规则时，文章的 rule_ids 直接取绑定到它的规则（规范要求二者一致）；
  // 没有随附规则的文章则只重写原有引用。
  const remappedArticles = articles.map((a) => {
    const bound = rules.filter((r) => r.article_id === a.id && r.article_revision === a.revision).map((r) => r.id);
    return { ...a, rule_ids: bound.length > 0 ? bound : remapRules(a.rule_ids) };
  });
  return { articles: remappedArticles, rules, changes, idMap };
}

/**
 * 计算一批记录的合并决策（不写盘）。
 * @returns 每种类型的 `{ rows, decisions:[...] }`，rows 为最终应写入的记录序列。
 */
export function planMerge(type, incoming, existing, { keepHistory = false } = {}) {
  const rows = existing.map((record) => ({ record, state: 'existing' }));
  const byKey = new Map(); // id@rev → index in rows
  const maxRevision = new Map(); // id → 最大修订号
  rows.forEach((row, index) => {
    const key = `${row.record.id}@${row.record.revision}`;
    if (!byKey.has(key)) byKey.set(key, index);
    maxRevision.set(row.record.id, Math.max(maxRevision.get(row.record.id) ?? 0, row.record.revision ?? 0));
  });
  const decisions = [];
  for (const record of incoming) {
    const key = `${record.id}@${record.revision}`;
    const index = byKey.get(key);
    if (index === undefined) {
      decisions.push({ id: record.id, revision: record.revision, action: 'added' });
      rows.push({ record, state: 'incoming' });
      byKey.set(key, rows.length - 1);
      maxRevision.set(record.id, Math.max(maxRevision.get(record.id) ?? 0, record.revision ?? 0));
      continue;
    }
    const current = rows[index].record;
    if (deepEqual(current, record)) {
      decisions.push({ id: record.id, revision: record.revision, action: 'unchanged' });
      continue;
    }
    if (keepHistory) {
      const revision = (maxRevision.get(record.id) ?? 0) + 1;
      maxRevision.set(record.id, revision);
      decisions.push({ id: record.id, revision, action: 'revised', previous: record.revision });
      rows.push({ record: { ...record, revision }, state: 'incoming' });
      byKey.set(`${record.id}@${revision}`, rows.length - 1);
    } else {
      decisions.push({ id: record.id, revision: record.revision, action: 'replaced' });
      rows[index] = { record, state: 'incoming' };
    }
  }
  return { rows, decisions };
}

/**
 * 引用完整性：
 *   - 本次 incoming 的规则/建议引用的文章修订必须在文章全集中存在；
 *   - 若规则与文章都可得，每篇文章修订的 rule_ids 必须等于该修订下实际规则集合。
 * `all` 为文章/规则全集行（含现有与 incoming），缺少某一类时跳过对应检查。
 */
export function checkIntegrity(planned, all = {}) {
  const problems = [];
  const articleRows = all.articles ?? planned.articles?.rows ?? [];
  const ruleRows = all.rules ?? planned.rules?.rows ?? [];
  const articleKeys = new Set(articleRows.map((r) => `${r.record.id}@${r.record.revision}`));
  const incoming = (plan) => plan?.rows.filter((r) => r.state === 'incoming') ?? [];
  for (const row of incoming(planned.rules)) {
    const r = row.record;
    if (!articleKeys.has(`${r.article_id}@${r.article_revision}`)) problems.push({ type: 'rules', id: r.id, message: `引用的文章修订 ${r.article_id}@${r.article_revision} 不存在` });
  }
  for (const row of incoming(planned.changes)) {
    const c = row.record;
    if (!articleKeys.has(`${c.article_id}@${c.article_revision}`)) problems.push({ type: 'changes', id: c.id, message: `引用的文章修订 ${c.article_id}@${c.article_revision} 不存在` });
  }
  if (articleRows.length && ruleRows.length) {
    const ruleIdsByArticle = new Map();
    for (const row of ruleRows) {
      const key = `${row.record.article_id}@${row.record.article_revision}`;
      if (!ruleIdsByArticle.has(key)) ruleIdsByArticle.set(key, new Set());
      ruleIdsByArticle.get(key).add(row.record.id);
    }
    // 只检查本次合并触及的文章修订：incoming 文章本身，以及 incoming 规则/建议所引用的修订。
    // 知识库里早已存在、本次未触及的不一致不阻塞本次写入（由 validate-knowledge.mjs 负责整体体检）。
    const touched = new Set();
    for (const row of incoming(planned.articles)) touched.add(`${row.record.id}@${row.record.revision}`);
    for (const row of [...incoming(planned.rules), ...incoming(planned.changes)]) touched.add(`${row.record.article_id}@${row.record.article_revision}`);
    for (const row of articleRows) {
      const key = `${row.record.id}@${row.record.revision}`;
      if (!touched.has(key)) continue;
      const actual = ruleIdsByArticle.get(key) ?? new Set();
      const declared = new Set(row.record.rule_ids);
      const missing = [...declared].filter((id) => !actual.has(id));
      const undeclared = [...actual].filter((id) => !declared.has(id));
      if (missing.length || undeclared.length) {
        problems.push({ type: 'articles', id: key, message: `rule_ids 与实际规则不一致：缺 ${JSON.stringify(missing)}，多出 ${JSON.stringify(undeclared)}` });
      }
    }
  }
  return problems;
}

async function backupFile(path, backupDir) {
  await copyFile(path, join(backupDir, basename(path)));
}

async function main() {
  const args = parseArgs(process.argv.slice(2), SPEC);
  if (args.help) usage(EXIT.OK);
  if (!args.from || !args.into) usage();
  const into = resolve(args.into);

  // ---- 读入 incoming ------------------------------------------------------------
  let incomingPaths;
  if (args.type) {
    if (!RECORD_TYPES.some((t) => t.type === args.type)) usage();
    // `--from` 既可以是单个文件，也可以是包含该类型文件的目录。
    incomingPaths = { [args.type]: (await findRecordFiles(resolve(args.from)))[args.type] ?? resolve(args.from) };
  } else {
    incomingPaths = await findRecordFiles(resolve(args.from));
    if (Object.keys(incomingPaths).length === 0) {
      const name = basename(args.from).replace(/\.(jsonl|json)$/, '');
      if (RECORD_TYPES.some((t) => t.type === name)) incomingPaths = { [name]: resolve(args.from) };
    }
  }
  if (Object.keys(incomingPaths).length === 0) {
    process.stderr.write(`在 ${args.from} 下没有找到 articles/rules/changes 记录文件。\n`);
    process.exit(EXIT.USAGE);
  }
  const raw = {};
  for (const [type, path] of Object.entries(incomingPaths)) raw[type] = await readRecords(path);
  const canonical = canonicalizeIds(raw);
  // 只处理有记录的类型；idMap 等辅助字段不进入后续流程。
  const batches = {};
  for (const type of RECORD_TYPES.map((t) => t.type)) {
    if ((canonical[type] ?? []).length > 0) batches[type] = canonical[type];
  }
  if (Object.keys(batches).length === 0) {
    process.stderr.write('暂存结果里没有任何记录，无需合并。\n');
    process.exit(EXIT.USAGE);
  }

  // ---- 示例数据与格式门槛 ------------------------------------------------------------
  const report = { from: incomingPaths, into, types: {}, blocked: [], written: false };
  for (const type of Object.keys(batches)) {
    const kept = [];
    for (const record of batches[type]) {
      if (record.schema_version !== '2.0') {
        report.blocked.push({ type, id: record.id, message: `schema_version 必须为 2.0（实际 ${JSON.stringify(record.schema_version)}）` });
        continue;
      }
      if (record.example === true && !args['allow-example']) {
        report.blocked.push({ type, id: record.id, message: 'example 为 true 的示例数据不进入知识库（--allow-example 可放行）' });
        continue;
      }
      kept.push(record);
    }
    batches[type] = kept;
  }

  // ---- 读入现有文件并规划 ------------------------------------------------------------
  const existingPaths = await findRecordFiles(into, RECORD_TYPES.map((t) => t.type));
  const allExisting = {};
  for (const type of RECORD_TYPES.map((t) => t.type)) {
    allExisting[type] = existingPaths[type] ? await readRecords(existingPaths[type]) : [];
  }
  // 目标扩展名：沿用已有文件的扩展名；全新时用 --ext（默认 jsonl）。
  const existingExt = Object.entries(existingPaths).find(([type]) => batches[type])?.[1]?.endsWith('.json');
  const ext = existingExt ? 'json' : args.ext === 'json' ? 'json' : 'jsonl';
  report.ext = ext;
  const planned = {};
  for (const type of Object.keys(batches)) {
    planned[type] = planMerge(type, batches[type], allExisting[type], { keepHistory: args['keep-history'] });
    const counts = {};
    for (const d of planned[type].decisions) counts[d.action] = (counts[d.action] ?? 0) + 1;
    report.types[type] = { incoming: batches[type].length, existing: allExisting[type].length, ...counts, target: existingPaths[type] ?? join(into, `${type}.${ext}`) };
  }
  // 完整性检查用全集：已规划的类型用规划结果，其余类型用知识库里的现有记录。
  const allForCheck = {
    articles: planned.articles?.rows ?? allExisting.articles.map((record) => ({ record, state: 'existing' })),
    rules: planned.rules?.rows ?? allExisting.rules.map((record) => ({ record, state: 'existing' })),
  };
  const integrity = checkIntegrity(planned, allForCheck);
  const hardBlocked = integrity.filter((p) => !args['allow-dangling']);
  report.integrity = integrity;
  for (const problem of hardBlocked) report.blocked.push(problem);

  const hasChanges = Object.values(planned).some((p) => p.decisions.some((d) => d.action !== 'unchanged'));
  if (!args['dry-run'] && report.blocked.length === 0 && hasChanges) {
    const stamp = compactTimestamp();
    const backupDir = join(into, '_backup', stamp);
    let created = false;
    for (const type of Object.keys(planned)) {
      const plan = planned[type];
      if (!plan.decisions.some((d) => d.action !== 'unchanged')) continue;
      const target = existingPaths[type] ?? join(into, `${type}.${ext}`);
      if (existingPaths[type]) {
        if (!created) {
          await rm(backupDir, { recursive: true, force: true });
          await mkdir(backupDir, { recursive: true });
          created = true;
        }
        await backupFile(existingPaths[type], backupDir);
      }
      await writeFileAtomic(target, plan.rows.map((row) => `${JSON.stringify(row.record)}\n`).join(''));
      report.types[type].target = target;
    }
    await pruneBackups(into);
    report.written = true;
    report.backup = created ? backupDir : null;
  }
  report.mode = args['dry-run'] ? 'dry-run' : report.blocked.length > 0 ? 'blocked' : hasChanges ? 'write' : 'noop';
  if (!args['dry-run']) await writeJson(join(into, '_runs', `merge-${compactTimestamp()}.json`), report);
  if (args.report) await writeJson(resolve(args.report), report);

  if (args.json) process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  else {
    for (const [type, t] of Object.entries(report.types)) {
      process.stdout.write(`${type.padEnd(8)} 新增 ${t.added ?? 0}  替换 ${t.replaced ?? 0}  追加修订 ${t.revised ?? 0}  未变化 ${t.unchanged ?? 0}  → ${t.target}\n`);
    }
    for (const b of report.blocked) process.stdout.write(`  阻塞  [${b.type}] ${b.id}：${b.message}\n`);
    if (integrity.length && args['allow-dangling']) for (const p of integrity) process.stdout.write(`  放行  [${p.type}] ${p.id}：${p.message}\n`);
    process.stdout.write(
      report.mode === 'dry-run' ? '演练：未写入。' : report.mode === 'blocked' ? '有阻塞项，未写入。' : report.mode === 'write' ? `已写入${report.backup ? `，备份在 ${report.backup}` : ''}。` : '没有变化。',
    );
    process.stdout.write('\n');
  }
  process.exit(report.blocked.length > 0 ? EXIT.INVALID : EXIT.OK);
}

/** 只保留最近 10 个备份目录。 */
async function pruneBackups(into) {
  const root = join(into, '_backup');
  let entries;
  try {
    entries = await readdir(root);
  } catch {
    return;
  }
  for (const name of entries.sort().slice(0, -10)) await rm(join(root, name), { recursive: true, force: true });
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
    process.stderr.write(`merge-knowledge: ${error.stack ?? error}\n`);
    process.exit(EXIT.USAGE);
  });
}
