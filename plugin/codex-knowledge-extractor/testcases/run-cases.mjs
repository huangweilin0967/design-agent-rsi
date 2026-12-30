#!/usr/bin/env node
/**
 * run-cases.mjs —— 子代理验收案例运行器。
 *
 *   node testcases/run-cases.mjs list
 *   node testcases/run-cases.mjs all    [--case T01] [--work <dir>] [--golden | --codex] [--keep]
 *   node testcases/run-cases.mjs generate|collect|golden|extract|check   [--case T01] [--work <dir>]
 *
 * 阶段：
 *   <work> 默认是系统临时目录下的 codex-knowledge-testcases（不污染包目录）；--work 可指定。
 *   generate  把案例里的合成对话写成 rollout JSONL，放到 <work>/<案例>/codex-home/sessions/…
 *   collect   用采集器生成 <work>/<案例>/knowledge/_inbox（CODEX_HOME 指向合成目录，不会碰真实会话）
 *   golden    用 testcases/golden/<案例>.json 模拟一次「完美提取」并合并（不需要 Codex，验证链路与判定器）
 *   extract   用 `codex exec` 让真正的 knowledge_extractor 子代理提取（需要本机安装并登录 Codex、已运行 install.sh）
 *   check     跑 validate-knowledge.mjs（含 inbox 证据反查），再按案例的 expected 自动判定，写 check.json
 *
 * 退出码：0 全部通过；1 有未通过项；2 用法/环境错误。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { ALL_CASES, COMMON_FORBIDDEN, PROMPT } from './cases.mjs';
import { EXIT, findRecordFiles, parseArgs, sha256, readJsonlRecordsSync, writeJson } from '../plugin/skills/knowledge-extraction/scripts/lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, '..');
const SCRIPTS = join(ROOT, 'plugin', 'skills', 'knowledge-extraction', 'scripts');
const SPEC = { case: { value: true }, work: { value: true }, golden: { flag: true }, codex: { flag: true }, keep: { flag: true }, json: { flag: true }, help: { flag: true } };

function usage(code = EXIT.USAGE) {
  process.stderr.write(
    [
      '用法: node testcases/run-cases.mjs <list|all|generate|collect|golden|extract|check> [--case T01] [--work <dir>] [--golden|--codex] [--keep] [--json]',
      '  all 默认走 --golden（不需要 Codex）；--codex 需要本机 Codex 并已 install.sh 安装子代理。',
    ].join('\n') + '\n',
  );
  process.exit(code);
}

// ---- 合成会话 ----------------------------------------------------------------------

/** 由案例 id 与会话 key 推导稳定的会话 id（UUID 形状，只含十六进制）。 */
export function sessionIdFor(caseId, key) {
  const a = sha256(`${caseId}/${key}`).slice(0, 8);
  const b = sha256(`${key}/${caseId}`).slice(0, 12);
  return `${a}-0000-4000-8000-${b}`;
}

/** 把案例里的会话写成 Codex rollout 文件；返回 { key, id, file } 列表。 */
export function generateCase(caseObj, caseDir) {
  const sessionsRoot = join(caseDir, 'codex-home', 'sessions', '2026', '12', '20');
  mkdirSync(sessionsRoot, { recursive: true });
  const out = [];
  caseObj.sessions.forEach((session, index) => {
    const id = sessionIdFor(caseObj.id, session.key);
    const file = join(sessionsRoot, `rollout-2026-12-20T${String(10 + index).padStart(2, '0')}-00-00-${id.slice(0, 8)}.jsonl`);
    const base = Date.parse(`2026-12-20T${String(10 + index).padStart(2, '0')}:00:00Z`);
    const ts = (n) => new Date(base + n * 1000).toISOString();
    const lines = [
      { timestamp: ts(0), type: 'session_meta', payload: { id, timestamp: ts(0), cwd: session.cwd, originator: 'codex_cli_rs', cli_version: '0.63.0', instructions: 'You are Codex.', source: 'cli' } },
      { timestamp: ts(1), type: 'turn_context', payload: { cwd: session.cwd, model: 'gpt-5.1-codex', approval_policy: 'on-request', sandbox_policy: { type: 'workspace-write' } } },
    ];
    let tick = 2;
    let firstUser = true;
    session.turns.forEach((turn) => {
      if (turn.role === 'user') {
        // 模拟 Codex 把环境上下文拼进第一条用户消息，并额外发一条重复的事件消息——采集器都应正确处理。
        const parts = [];
        if (firstUser) parts.push({ type: 'input_text', text: `<environment_context>\n  <cwd>${session.cwd}</cwd>\n  <approval_policy>on-request</approval_policy>\n</environment_context>` });
        parts.push({ type: 'input_text', text: turn.text });
        lines.push({ timestamp: ts(tick++), type: 'response_item', payload: { type: 'message', role: 'user', content: parts } });
        lines.push({ timestamp: ts(tick++), type: 'event_msg', payload: { type: 'user_message', message: turn.text, kind: 'plain' } });
        firstUser = false;
      } else {
        lines.push({ timestamp: ts(tick++), type: 'response_item', payload: { type: 'reasoning', summary: [{ type: 'summary_text', text: '…' }], content: [] } });
        lines.push({ timestamp: ts(tick++), type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: turn.text }] } });
      }
    });
    writeFileSync(file, `${lines.map((l) => `${JSON.stringify(l)}\n`).join('')}`);
    out.push({ key: session.key, id, file });
  });
  return out;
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

// ---- 各阶段 -------------------------------------------------------------------------

const run = (script, args, env = process.env) => spawnSync(process.execPath, [join(SCRIPTS, script), ...args], { encoding: 'utf8', env });

function stageCollect(caseObj, caseDir) {
  const sessionsDir = join(caseDir, 'codex-home', 'sessions');
  if (!existsSync(sessionsDir)) return { ok: false, message: '尚未 generate' };
  const result = run('collect-codex-sessions.mjs', ['--sessions-dir', sessionsDir, '--out', join(caseDir, 'knowledge'), '--json'], { ...process.env, CODEX_HOME: join(caseDir, 'codex-home') });
  if (result.status !== EXIT.OK) return { ok: false, message: result.stderr || result.stdout };
  const report = JSON.parse(result.stdout);
  const expected = caseObj.sessions.length;
  return report.collected === expected ? { ok: true, report } : { ok: false, message: `采集到 ${report.collected} 个会话，预期 ${expected}` };
}

function resolveGolden(golden, inbox, caseObj) {
  const resolveEvidence = (e) => {
    const session = inbox[e.session];
    if (!session) throw new Error(`inbox 里没有会话 ${e.session}`);
    const message = session.messages[e.turn];
    if (!message) throw new Error(`会话 ${e.session} 没有第 ${e.turn} 条消息`);
    return { id: e.id, kind: e.kind ?? '对话', locator: `codex-session:${message.id}`, excerpt: message.text };
  };
  return {
    articles: golden.articles.map((a) => ({ ...a, evidence: a.evidence.map(resolveEvidence) })),
    rules: golden.rules,
    changes: golden.changes,
  };
}

function stageGolden(caseObj, caseDir) {
  if (!caseObj.golden) return { ok: false, message: '该案例没有黄金答案' };
  const inbox = loadInboxSessions(caseDir, caseObj);
  if (Object.keys(inbox).length === 0) return { ok: false, message: '尚未 collect' };
  const golden = JSON.parse(readFileSync(join(here, 'golden', caseObj.golden), 'utf8'));
  const records = resolveGolden(golden, inbox, caseObj);
  const staging = join(caseDir, 'knowledge', '_staging', `golden-${Date.now()}`);
  mkdirSync(staging, { recursive: true });
  for (const [type, list] of Object.entries(records)) writeFileSync(join(staging, `${type}.jsonl`), list.map((r) => `${JSON.stringify(r)}\n`).join(''));
  const result = run('merge-knowledge.mjs', ['--from', staging, '--into', join(caseDir, 'knowledge'), '--json']);
  if (result.status !== EXIT.OK) return { ok: false, message: result.stderr || result.stdout };
  return { ok: true, report: JSON.parse(result.stdout) };
}

function stageExtract(caseObj, caseDir) {
  if (spawnSync('codex', ['--version'], { encoding: 'utf8' }).error) return { ok: false, message: '找不到 codex 可执行文件；请安装 @openai/codex 并登录后重试，或使用 --golden' };
  const sessionsDir = join(caseDir, 'codex-home', 'sessions');
  const prompt = PROMPT(sessionsDir);
  mkdirSync(join(caseDir, '_codex'), { recursive: true });
  const result = spawnSync(
    'codex',
    ['exec', '--json', '--skip-git-repo-check', '-s', 'workspace-write', '-a', 'never', '-C', caseDir, '-o', join(caseDir, '_codex', 'last-message.md'), prompt],
    { encoding: 'utf8', env: process.env, timeout: 20 * 60 * 1000, maxBuffer: 64 * 1024 * 1024 },
  );
  writeFileSync(join(caseDir, '_codex', 'events.jsonl'), result.stdout ?? '');
  if (result.status !== 0) return { ok: false, message: `codex exec 退出码 ${result.status}：${(result.stderr || '').slice(0, 500)}` };
  return { ok: true, report: { lastMessage: readFileSync(join(caseDir, '_codex', 'last-message.md'), 'utf8').slice(0, 1000) } };
}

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
    const found = session && articles.some((a) => (a.evidence ?? []).some((e) => e.locator === undefined ? false : e.locator.startsWith(`codex-session:${session.session_id}#`)));
    add(`文章证据引用了会话 ${key}`, !!found, session ? '' : 'inbox 中没有该会话');
  }

  // ---- 全局禁止项 ----
  for (const { name, regex } of [...COMMON_FORBIDDEN, ...(ex.forbidden_anywhere ?? []).map((r) => ({ name: r, regex: new RegExp(r, 'i') }))]) {
    add(`记录文本不含「${name}」`, !regex.test(rawText));
  }
  if (ex.no_files_ok && articles.length + rules.length + changes.length === 0) add('零记录案例：知识库可以为空或不存在', true);
  return { pass: checks.every((c) => c.ok), checks };
}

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

/** T09：比较两次提取后的行数与最新合并报告。 */
function idempotencyCheck(caseDir, before) {
  const after = lineCounts(caseDir);
  const same = Object.keys(before).every((k) => before[k] === after[k]);
  const runs = readdirSync(join(caseDir, 'knowledge', '_runs')).sort();
  const latest = runs.length ? JSON.parse(readFileSync(join(caseDir, 'knowledge', '_runs', runs.at(-1)), 'utf8')) : null;
  const noop = latest && Object.values(latest.types ?? {}).every((t) => !t.added && !t.replaced && !t.revised);
  return { same, counts: after, noop, latestMode: latest?.mode ?? null };
}
function lineCounts(caseDir) {
  const out = {};
  for (const ext of ['jsonl', 'json']) {
    for (const type of ['articles', 'rules', 'changes']) {
      const p = join(caseDir, 'knowledge', `${type}.${ext}`);
      if (existsSync(p)) out[type] = readFileSync(p, 'utf8').split('\n').filter((l) => l.trim()).length;
    }
  }
  return out;
}

// ---- 主流程 -------------------------------------------------------------------------

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest, SPEC);
  if (args.help || !command) usage(EXIT.OK);
  if (!['list', 'all', 'generate', 'collect', 'golden', 'extract', 'check'].includes(command)) usage();
  const cases = args.case ? ALL_CASES.filter((c) => c.id === args.case) : ALL_CASES;
  if (args.case && cases.length === 0) usage();
  const work = resolve(args.work ?? join(tmpdir(), 'codex-knowledge-testcases'));
  const mode = args.codex ? 'codex' : 'golden';

  if (command === 'list') {
    for (const c of ALL_CASES) {
      process.stdout.write(`${c.id}  ${c.title}\n      覆盖：${c.covers.join('；')}\n`);
      if (c.id !== 'T09') process.stdout.write(`      会话 ${c.sessions.length} 个；黄金答案：${c.golden ? '有' : '无'}\n`);
    }
    process.exit(EXIT.OK);
  }

  const summaries = [];
  const skipped = [];
  /** 执行一个阶段并打印；失败时退出（环境问题按用法错误处理）。 */
  const go = (stage, label) => {
    const r = stage();
    process.stdout.write(`  [${r.ok ? 'ok' : 'FAIL'}] ${label}${r.message ? `：${r.message}` : ''}\n`);
    if (!r.ok) process.exit(EXIT.USAGE);
    return r;
  };
  const printSummary = (summary) => {
    for (const c of summary.checks) process.stdout.write(`  ${c.ok ? '✓' : '✗'} ${c.name}${c.ok ? (c.detail ? `  ${c.detail}` : '') : `  ← ${c.detail}`}\n`);
    if (summary.validator && !summary.validator.ok) for (const e of summary.validator.errors.slice(0, 5)) process.stdout.write(`  ✗ 校验器：${e.where}  ${e.message}\n`);
  };

  for (const caseObj of cases) {
    const caseDir = join(work, caseObj.id);
    process.stdout.write(`\n=== ${caseObj.id} ${caseObj.title} ===\n`);
    if (command === 'all' || command === 'generate') {
      rmSync(caseDir, { recursive: true, force: true });
      generateCase(caseObj, caseDir);
      process.stdout.write(`  [ok] generate：${caseObj.sessions.length} 个会话 → ${join(caseDir, 'codex-home')}\n`);
      if (command === 'generate') continue;
    }
    if (command === 'collect') {
      go(() => stageCollect(caseObj, caseDir), 'collect');
      continue;
    }
    if (command === 'golden' || command === 'extract' || command === 'check' || command === 'all') {
      if (command !== 'check' || !existsSync(join(caseDir, 'knowledge', '_inbox'))) {
        if (!existsSync(join(caseDir, 'codex-home'))) {
          process.stderr.write('  尚未 generate，请先运行 generate\n');
          process.exit(EXIT.USAGE);
        }
        go(() => stageCollect(caseObj, caseDir), 'collect');
      }
    }
    if (command === 'golden') {
      go(() => stageGolden(caseObj, caseDir), 'golden');
      continue;
    }
    if (command === 'extract') {
      go(() => stageExtract(caseObj, caseDir), 'extract（codex exec）');
      continue;
    }
    if (command === 'all') {
      if (mode === 'golden' && !caseObj.golden) {
        skipped.push(caseObj.id);
        process.stdout.write('  — 没有黄金答案，golden 模式跳过（用 --codex 让真正的子代理提取）\n');
        continue;
      }
      const doExtract = () => (mode === 'codex' ? stageExtract : stageGolden)(caseObj, caseDir);
      go(doExtract, mode === 'codex' ? 'extract（codex exec）' : 'golden');
      if (caseObj.id === 'T09') {
        const before = lineCounts(caseDir);
        go(doExtract, '第二次提取');
        const idem = idempotencyCheck(caseDir, before);
        const summary = { case: caseObj.id, ok: idem.same && !!idem.noop, validator: { ok: true }, checks: [
          { name: '两次提取后三份文件行数相同', ok: idem.same, detail: JSON.stringify(idem.counts) },
          { name: '最新合并报告为无变化', ok: !!idem.noop, detail: `mode=${idem.latestMode}` },
        ] };
        summaries.push(summary);
        printSummary(summary);
        continue;
      }
    }
    if (command === 'check' || command === 'all') {
      const summary = await stageCheck(caseObj, caseDir);
      summaries.push(summary);
      printSummary(summary);
    }
  }

  if (summaries.length) {
    const failed = summaries.flatMap((s) => s.checks.filter((c) => !c.ok).map((c) => `${s.case} ${c.name} ${c.detail}`));
    const total = summaries.reduce((n, s) => n + s.checks.length, 0);
    process.stdout.write(`\n合计：${summaries.filter((s) => s.ok).length}/${summaries.length} 个案例通过，${total - failed.length}/${total} 项判定通过${skipped.length ? `；跳过 ${skipped.join(', ')}` : ''}。\n`);
    if (args.json) process.stdout.write(`${JSON.stringify(summaries, null, 2)}\n`);
    if (failed.length) process.stdout.write(`未通过：\n${failed.map((f) => `  - ${f}`).join('\n')}\n`);
    process.exit(failed.length ? EXIT.INVALID : EXIT.OK);
  }
  process.stdout.write(`\n工作目录：${work}\n`);
  process.exit(EXIT.OK);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    process.stderr.write(`run-cases: ${error.stack ?? error}\n`);
    process.exit(EXIT.USAGE);
  });
}
