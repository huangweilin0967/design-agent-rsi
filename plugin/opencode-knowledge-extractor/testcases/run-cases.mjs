#!/usr/bin/env node
/**
 * run-cases.mjs —— 验收案例的自动判定器。
 *
 *   node testcases/run-cases.mjs list
 *   node testcases/run-cases.mjs check [--case T01] [--work <dir>] [--json]
 *
 * 与 run-cases-opencode.mjs（完整运行器）的分工：
 *   - 案例定义（cases.mjs）、自动判定（evaluate）、inbox 读取在这里，供运行器与测试复用；
 *   - generate（合成 OpenCode v2 会话库）/ collect / golden / extract 由 run-cases-opencode.mjs 完成；
 *   - check 只读 <work>/<案例>/knowledge/ 与 _inbox，与采集器无关，被运行器转发调用。
 *
 * 退出码：0 全部通过；1 有未通过项；2 用法/环境错误。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ALL_CASES, COMMON_FORBIDDEN } from './cases.mjs';
import { EXIT, findRecordFiles, parseArgs, readJsonlRecordsSync, sha256 } from '../plugin/skills/knowledge-extraction/scripts/lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, '..');
const SCRIPTS = join(ROOT, 'plugin', 'skills', 'knowledge-extraction', 'scripts');
const SPEC = { case: { value: true }, work: { value: true }, json: { flag: true }, help: { flag: true } };

function usage(code = EXIT.USAGE) {
  process.stderr.write(
    [
      '用法: node testcases/run-cases.mjs <list|check> [--case T01] [--work <dir>] [--json]',
      '  check 读 <work>/<案例>/knowledge 与 _inbox 做校验与自动判定，写 <案例>/check.json；工作目录由 run-cases-opencode.mjs 生成。',
    ].join('\n') + '\n',
  );
  process.exit(code);
}

// ---- 共享工具 -----------------------------------------------------------------------

/** 由案例 id 与会话 key 推导稳定的会话 id（UUID 形状，只含十六进制）。 */
export function sessionIdFor(caseId, key) {
  const a = sha256(`${caseId}/${key}`).slice(0, 8);
  const b = sha256(`${key}/${caseId}`).slice(0, 12);
  return `${a}-0000-4000-8000-${b}`;
}

/** 读回某个案例 inbox 里的会话记录：key → { session, messages }。 */
export function loadInboxSessions(caseDir, caseObj) {
  const dir = join(caseDir, 'knowledge', '_inbox', 'sessions');
  const out = {};
  for (const session of caseObj.sessions) {
    const id = sessionIdFor(caseObj.id, session.key);
    const file = join(dir, `${id}.json`);
    if (existsSync(file)) out[session.key] = JSON.parse(readFileSync(file, 'utf8'));
  }
  return out;
}

/** 证据定位去掉方案前缀（opencode-session:），剩 <会话 id>#L<序号>。 */
const locatorWithoutScheme = (locator) => String(locator ?? '').replace(/^opencode-session:/, '');

// ---- 自动判定 -----------------------------------------------------------------------

const lower = (s) => String(s ?? '').toLowerCase();
const norm = (s) => lower(s).replace(/\s+/g, '');
const ruleText = (r) => [r.when, r.then, r.target, r.exception, r.why].filter(Boolean).join('\n');
const articleTitle = (a) => a.title ?? '';

/**
 * 对照 expected 自动判定。`records` 形如 { articles, rules, changes }（缺省类型按空数组处理）。
 * @returns `{ pass, checks: [{ name, ok, detail }] }`
 */
export function evaluate(caseObj, records, { rawText = '', evidenceSessions = {} } = {}) {
  const ex = caseObj.expected;
  const checks = [];
  const add = (name, ok, detail = '') => checks.push({ name, ok, detail });
  const articles = records.articles ?? [];
  const rules = records.rules ?? [];
  const changes = records.changes ?? [];

  const describeCount = (spec) => (typeof spec === 'number' ? `${spec}` : Object.entries(spec).filter(([k]) => k.startsWith('count')).map(([k, v]) => `${k}=${v}`).join('，'));
  const countOf = (spec, n) => {
    if (typeof spec === 'number') return spec === n ? '' : `应为 ${spec}，实际 ${n}`;
    if (spec.count !== undefined && spec.count !== n) return `应为 ${spec.count}，实际 ${n}`;
    if (spec.count_max !== undefined && n > spec.count_max) return `最多 ${spec.count_max}，实际 ${n}`;
    if (spec.count_min !== undefined && n < spec.count_min) return `至少 ${spec.count_min}，实际 ${n}`;
    return '';
  };

  // ---- 文章 ----
  if (ex.articles) {
    const d = countOf(ex.articles, articles.length);
    add(`文章数量 ${describeCount(ex.articles)}`, d === '', d || `实际 ${articles.length} 条`);
    const ruleCountOf = (a) => rules.filter((r) => r.article_id === a.id && r.article_revision === a.revision).length;
    for (const item of ex.articles.items ?? []) {
      const hits = articles.filter((a) => !item.title_contains_any || item.title_contains_any.some((t) => lower(articleTitle(a)).includes(lower(t))));
      const matched = hits.find((a) =>
        (!item.category || a.category === item.category) && (!item.subcategory || a.subcategory === item.subcategory)
        && (!item.tag || a.tag === item.tag) && (item.rule_count === undefined || ruleCountOf(a) === item.rule_count)
        && (!item.gaps_contain_any || (a.gaps ?? []).some((g) => item.gaps_contain_any.some((t) => lower(g).includes(lower(t))))));
      add(`文章：标题含 ${JSON.stringify(item.title_contains_any ?? '-')}，分类 ${item.category ?? '-'}/${item.subcategory ?? '-'}`, !!matched, matched ? `「${articleTitle(matched)}」规则 ${ruleCountOf(matched)} 条` : '没有找到满足条件的文章');
    }
    if (ex.articles.rule_count !== undefined) add(`每篇文章的规则数 = ${ex.articles.rule_count}`, articles.every((a) => ruleCountOf(a) === ex.articles.rule_count), articles.map((a) => `${articleTitle(a)}:${ruleCountOf(a)}`).join('；'));
  }

  // ---- 规则 ----
  if (ex.rules) {
    const d = countOf(ex.rules, rules.length);
    add(`规则数量 ${describeCount(ex.rules)}`, d === '', d || `实际 ${rules.length} 条`);
    for (const item of ex.rules.items ?? []) {
      const ok = rules.some((r) => (!item.when_contains_any || item.when_contains_any.some((t) => lower(r.when).includes(lower(t))))
        && (!item.then_contains_any || item.then_contains_any.some((t) => lower(r.then).includes(lower(t))))
        && (!item.use || r.use === item.use) && (!item.status || r.status === item.status));
      add(`规则：${item.when_contains_any ? `when 含 ${JSON.stringify(item.when_contains_any)}；` : ''}${item.then_contains_any ? `then 含 ${JSON.stringify(item.then_contains_any)}` : ''}`, ok, ok ? '' : '没有找到满足条件的规则');
    }
    for (const bad of ex.rules.forbidden ?? []) {
      const offenders = rules.filter((r) => lower(ruleText(r)).includes(lower(bad)));
      add(`规则中不得出现「${bad}」`, offenders.length === 0, offenders.map((r) => r.id).join(', '));
    }
    for (const pattern of ex.rules.forbidden_regex ?? []) {
      const re = new RegExp(pattern, 'i');
      const offenders = rules.filter((r) => re.test(ruleText(r)) || re.test(JSON.stringify(r.fields ?? {})));
      add(`规则中不得匹配 /${pattern}/`, offenders.length === 0, offenders.map((r) => r.id).join(', '));
    }
    for (const [text, n] of Object.entries(ex.rules.rules_with_text ?? {})) {
      const got = rules.filter((r) => norm(`${r.when} ${r.then}`).includes(norm(text))).length;
      add(`when/then 含「${text}」的规则恰好 ${n} 条`, got === n, `实际 ${got} 条`);
    }
  }

  // ---- 建议 ----
  if (ex.changes) {
    const d = countOf(ex.changes, changes.length);
    add(`建议数量 ${describeCount(ex.changes)}`, d === '', d || `实际 ${changes.length} 条`);
    for (const item of ex.changes.items ?? []) {
      const hit = changes.find((c) => (!item.action || c.action === item.action)
        && (!item.counts || Object.entries(item.counts).every(([k, v]) => c.counts?.[k] === v))
        && (!item.missing_contains_any || item.missing_contains_any.some((t) => lower(c.missing).includes(lower(t))))
        && (!item.review_question_contains_any || item.review_question_contains_any.some((t) => lower(c.review_question).includes(lower(t)))));
      add(`建议：${item.action ? `action=${item.action}；` : ''}${item.counts ? `counts=${JSON.stringify(item.counts)}；` : ''}${item.missing_contains_any ? `missing 含 ${JSON.stringify(item.missing_contains_any)}` : ''}`, !!hit, hit ? hit.id : '没有找到满足条件的建议');
    }
  }

  // ---- 证据跨会话 ----
  for (const key of ex.evidence_sessions ?? []) {
    const session = evidenceSessions[key];
    const found = session && articles.some((a) => (a.evidence ?? []).some((e) => locatorWithoutScheme(e.locator).startsWith(`${session.session_id}#`)));
    add(`文章证据引用了会话 ${key}`, !!found, session ? '' : 'inbox 中没有该会话');
  }

  // ---- 全局禁止项 ----
  for (const { name, regex } of [...COMMON_FORBIDDEN, ...(ex.forbidden_anywhere ?? []).map((r) => ({ name: r, regex: new RegExp(r, 'i') }))]) {
    add(`记录文本不含「${name}」`, !regex.test(rawText));
  }
  if (ex.no_files_ok && articles.length + rules.length + changes.length === 0) add('零记录案例：知识库可以为空或不存在', true);
  return { pass: checks.every((c) => c.ok), checks };
}

// ---- check 阶段 ----------------------------------------------------------------------

const run = (script, args) => spawnSync(process.execPath, [join(SCRIPTS, script), ...args], { encoding: 'utf8', env: process.env });

async function stageCheck(caseObj, caseDir) {
  const knowledgeDir = join(caseDir, 'knowledge');
  const files = await findRecordFiles(knowledgeDir);
  const hasAny = Object.keys(files).length > 0;
  let validator = { ok: true, errors: [], warnings: [], output: '' };
  if (hasAny) {
    const result = run('validate-knowledge.mjs', ['--dir', knowledgeDir, '--inbox', knowledgeDir, '--real-only', '--strict-locators', '--json']);
    validator = { ok: result.status === EXIT.OK, output: result.stdout + result.stderr, errors: [], warnings: [] };
    try {
      const report = JSON.parse(result.stdout);
      validator.errors = report.errors ?? [];
      validator.warnings = report.warnings ?? [];
    } catch {
      // 输出不是 JSON 时保留原样输出
    }
  }
  const records = {};
  let rawText = '';
  for (const [type, path] of Object.entries(files)) {
    records[type] = readJsonlRecordsSync(path).records;
    rawText += readFileSync(path, 'utf8');
  }
  const result = evaluate(caseObj, records, { rawText, evidenceSessions: loadInboxSessions(caseDir, caseObj) });
  const summary = { case: caseObj.id, ok: validator.ok && result.pass, validator: { ok: validator.ok, errors: validator.errors, warnings: validator.warnings.length }, checks: result.checks };
  writeFileSync(join(caseDir, 'check.json'), `${JSON.stringify(summary, null, 2)}\n`);
  return summary;
}

// ---- 主流程 -------------------------------------------------------------------------

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest, SPEC);
  if (args.help || !command) usage(EXIT.OK);
  if (!['list', 'check'].includes(command)) usage();
  const cases = args.case ? ALL_CASES.filter((c) => c.id === args.case) : ALL_CASES;
  if (args.case && cases.length === 0) usage();
  const work = resolve(args.work ?? join(tmpdir(), 'opencode-knowledge-testcases'));

  if (command === 'list') {
    for (const c of ALL_CASES) {
      process.stdout.write(`${c.id}  ${c.title}\n      覆盖：${c.covers.join('；')}\n`);
      if (c.id !== 'T09') process.stdout.write(`      会话 ${c.sessions.length} 个；黄金答案：${c.golden ? '有' : '无'}\n`);
    }
    process.exit(EXIT.OK);
  }

  const summaries = [];
  for (const caseObj of cases) {
    const caseDir = join(work, caseObj.id);
    process.stdout.write(`\n=== ${caseObj.id} ${caseObj.title} ===\n`);
    if (!existsSync(join(caseDir, 'knowledge', '_inbox'))) {
      process.stderr.write('  尚未生成 inbox（先运行 run-cases-opencode.mjs 的 generate / collect）\n');
      process.exit(EXIT.USAGE);
    }
    const summary = await stageCheck(caseObj, caseDir);
    summaries.push(summary);
    for (const c of summary.checks) process.stdout.write(`  ${c.ok ? '✓' : '✗'} ${c.name}${c.ok ? (c.detail ? `  ${c.detail}` : '') : `  ← ${c.detail}`}\n`);
    if (summary.validator && !summary.validator.ok) for (const e of summary.validator.errors.slice(0, 5)) process.stdout.write(`  ✗ 校验器：${e.where}  ${e.message}\n`);
  }

  if (summaries.length) {
    const failed = summaries.flatMap((s) => s.checks.filter((c) => !c.ok).map((c) => `${s.case} ${c.name} ${c.detail}`));
    const total = summaries.reduce((n, s) => n + s.checks.length, 0);
    process.stdout.write(`\n合计：${summaries.filter((s) => s.ok).length}/${summaries.length} 个案例通过，${total - failed.length}/${total} 项判定通过。\n`);
    if (args.json) process.stdout.write(`${JSON.stringify(summaries, null, 2)}\n`);
    if (failed.length) process.stdout.write(`未通过：\n${failed.map((f) => `  - ${f}`).join('\n')}\n`);
    process.exit(failed.length ? EXIT.INVALID : EXIT.OK);
  }
  process.exit(EXIT.OK);
}

// 只在作为命令直接执行时运行 main；被 import（例如单元测试引用纯函数）时不执行。
// 比较真实路径：经符号链接调用时，argv[1] 是链接路径，而 import.meta.url 已被 Node 解析成真实路径，直接比较会让脚本静默不执行。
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
    process.stderr.write(`run-cases: ${error.stack ?? error}\n`);
    process.exit(EXIT.USAGE);
  });
}
