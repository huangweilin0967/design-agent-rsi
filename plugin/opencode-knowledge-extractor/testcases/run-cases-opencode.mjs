#!/usr/bin/env node
/**
 * run-cases-opencode.mjs —— 以 OpenCode v2 会话库为数据源，跑「设计知识提取器」验收案例。
 *
 *   node testcases/run-cases-opencode.mjs list
 *   node testcases/run-cases-opencode.mjs all    [--case T01] [--work <dir>] [--model provider/model[#variant]] [--no-plugin-link] [--golden] [--json]
 *   node testcases/run-cases-opencode.mjs generate|collect|golden|extract|check   [--case T01] [--work <dir>]
 *
 * 与 run-cases.mjs（共享库）的关系：
 *   - 案例定义、自动判定（evaluate）、黄金答案、inbox 读取复用 run-cases.mjs 与 cases.mjs，这里不复制、不改动它们；
 *   - generate / collect 阶段用 OpenCode v2 格式：合成对话写进 SQLite 会话库（opencode-fixture.mjs，会话 ID 与 run-cases.mjs 的 sessionIdFor 一致），
 *     由 collect-opencode-sessions.mjs 采集；check 阶段仍转发给 run-cases.mjs（它只读 knowledge/ 与 _inbox，与采集器无关）；
 *   - extract 用 `opencode run --auto --archived --agent build "<指令>"`：主代理按指令把任务委派给 knowledge_extractor 子代理，
 *     指令显式传 --db <合成库>，不会碰真实会话库；子代理只在案例目录下写 ./knowledge；
 *     --archived 让测试产生的会话在 OpenCode 里归档，不进会话列表（采集器默认也排除归档会话）；
 *   - --golden：不用模型，用黄金答案模拟一次完美提取（证据定位 opencode-session:…），验证 采集→合并→判定 链路；
 *   - 运行前把本包链接进 <案例>/.opencode/plugins/，OpenCode 会从那里加载插件并注册子代理与技能，
 *     因此不要求全局安装（--no-plugin-link 可关闭，改用全局安装的插件）。
 *
 * 退出码：0 全部通过；1 有未通过项；2 用法/环境错误（例如 opencode 不可用）。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALL_CASES } from './cases.mjs';
import { PROMPT_OPENCODE, generateOpencodeCase } from './opencode-fixture.mjs';
import { loadInboxSessions } from './run-cases.mjs';
import { EXIT, parseArgs } from '../plugin/skills/knowledge-extraction/scripts/lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, '..');
const RUNNER = join(here, 'run-cases.mjs');
const SCRIPTS = join(ROOT, 'plugin', 'skills', 'knowledge-extraction', 'scripts');
const PLUGIN_NAME = 'opencode-knowledge-extractor';
/** 证据定位前缀：OpenCode 会话。 */
export const LOCATOR_PREFIX = 'opencode-session:';
const SPEC = { case: { value: true }, work: { value: true }, model: { value: true }, 'no-plugin-link': { flag: true }, golden: { flag: true }, json: { flag: true }, help: { flag: true } };

function usage(code = EXIT.USAGE) {
  process.stderr.write(
    [
      '用法: node testcases/run-cases-opencode.mjs <list|all|generate|collect|golden|extract|check> [--case T01] [--work <dir>] [--model provider/model#variant]',
      '      [--no-plugin-link] [--golden] [--json]',
      '  工作目录默认在系统临时目录下（不污染包目录），运行后保留；不用 --golden 时需要本机 OpenCode v2 且已配置可用的模型。',
    ].join('\n') + '\n',
  );
  process.exit(code);
}

// ---- 阶段 -------------------------------------------------------------------------

const run = (script, args) => spawnSync(process.execPath, [join(SCRIPTS, script), ...args], { encoding: 'utf8', env: process.env });
const dbPath = (caseDir) => join(caseDir, 'opencode-data', 'opencode.db');

/** generate：把案例里的合成对话写成 OpenCode v2 会话库（会清空案例目录）。 */
export function stageGenerate(caseObj, caseDir) {
  rmSync(caseDir, { recursive: true, force: true });
  const { db, sessions } = generateOpencodeCase(caseObj, caseDir);
  return { ok: true, report: { db, count: sessions.length }, message: `${sessions.length} 个会话 → ${db}` };
}

/** collect：用 OpenCode 采集器把合成会话库采集到 <案例>/knowledge/_inbox。 */
export function stageCollect(caseObj, caseDir) {
  const db = dbPath(caseDir);
  if (!existsSync(db)) return { ok: false, message: '尚未 generate' };
  const result = run('collect-opencode-sessions.mjs', ['--db', db, '--out', join(caseDir, 'knowledge'), '--json']);
  if (result.status !== EXIT.OK) return { ok: false, message: result.stderr || result.stdout };
  const report = JSON.parse(result.stdout);
  const expected = caseObj.sessions.length;
  return report.collected === expected ? { ok: true, report } : { ok: false, message: `采集到 ${report.collected} 个会话，预期 ${expected}` };
}

/** golden：用黄金答案模拟一次完美提取并合并（不需要模型）；证据用 { session, turn } 指向会话中的第几条消息。 */
export function stageGolden(caseObj, caseDir) {
  if (!caseObj.golden) return { ok: false, message: '该案例没有黄金答案' };
  const inbox = loadInboxSessions(caseDir, caseObj);
  if (Object.keys(inbox).length === 0) return { ok: false, message: '尚未 collect' };
  const golden = JSON.parse(readFileSync(join(here, 'golden', caseObj.golden), 'utf8'));
  const resolveEvidence = (e) => {
    const session = inbox[e.session];
    if (!session) throw new Error(`inbox 里没有会话 ${e.session}`);
    const message = session.messages[e.turn];
    if (!message) throw new Error(`会话 ${e.session} 没有第 ${e.turn} 条消息`);
    return { id: e.id, kind: e.kind ?? '对话', locator: `${LOCATOR_PREFIX}${message.id}`, excerpt: message.text };
  };
  const records = {
    articles: golden.articles.map((a) => ({ ...a, evidence: a.evidence.map(resolveEvidence) })),
    rules: golden.rules,
    changes: golden.changes,
  };
  const staging = join(caseDir, 'knowledge', '_staging', `golden-${Date.now()}`);
  mkdirSync(staging, { recursive: true });
  for (const [type, list] of Object.entries(records)) writeFileSync(join(staging, `${type}.jsonl`), list.map((r) => `${JSON.stringify(r)}\n`).join(''));
  const result = run('merge-knowledge.mjs', ['--from', staging, '--into', join(caseDir, 'knowledge'), '--json']);
  if (result.status !== EXIT.OK) return { ok: false, message: result.stderr || result.stdout };
  return { ok: true, report: JSON.parse(result.stdout) };
}

/** 把本包链接进案例目录的 .opencode/plugins/，让 opencode run 能发现插件与子代理。 */
export function linkPlugin(caseDir, root = ROOT) {
  const dir = join(caseDir, '.opencode', 'plugins');
  mkdirSync(dir, { recursive: true });
  const link = join(dir, PLUGIN_NAME);
  rmSync(link, { recursive: true, force: true });
  symlinkSync(root, link, 'dir');
  return link;
}

/** 从 `opencode run --format json` 的事件流里取出最后一段助手文本（尽力而为，只用于人工查看）。 */
export function lastAssistantText(ndjson) {
  let last = '';
  for (const line of String(ndjson ?? '').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let event;
    try {
      event = JSON.parse(trimmed);
    } catch {
      continue;
    }
    if (event?.type === 'text' && typeof event.part?.text === 'string' && event.part.text.trim()) last = event.part.text;
  }
  return last;
}

/** ./knowledge 里没有记录文件时的线索：案例目录下若多出一层同名目录，多半是主代理误判了“当前目录”。 */
function misplacedKnowledgeHint(caseDir) {
  const expected = ['articles', 'rules', 'changes'].some((t) => existsSync(join(caseDir, 'knowledge', `${t}.jsonl`)) || existsSync(join(caseDir, 'knowledge', `${t}.json`)));
  if (expected) return undefined;
  const nested = join(caseDir, basename(caseDir), 'knowledge');
  return existsSync(nested) ? `./knowledge 里没有记录文件，但 ${nested} 下有：主代理误判了“当前目录”，见 _opencode/last-message.md` : './knowledge 里没有记录文件，见 _opencode/last-message.md 与 events.jsonl';
}

/** extract：让 OpenCode 主代理委派子代理提取；原始事件流在 <案例>/_opencode/，退出码非 0 视为失败。 */
export function stageExtract(caseObj, caseDir, { model, pluginLink = true } = {}) {
  const db = dbPath(caseDir);
  if (!existsSync(db)) return { ok: false, message: '尚未 generate' };
  if (!existsSync(join(caseDir, 'knowledge', '_inbox'))) return { ok: false, message: '尚未 collect' };
  const probe = spawnSync('opencode', ['--version'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) return { ok: false, message: '找不到 opencode 可执行文件；请安装 OpenCode v2 并配置模型后重试，或加 --golden' };
  if (pluginLink) linkPlugin(caseDir);
  const outDir = join(caseDir, '_opencode');
  mkdirSync(outDir, { recursive: true });
  // --archived：测试产生的会话在 OpenCode 里归档（不进会话列表，采集器默认也排除），避免污染真实会话库。
  const cmd = ['run', '--format', 'json', '--agent', 'build', '--auto', '--archived'];
  if (model) cmd.push('--model', model);
  // 案例指令里的“当前目录的 ./knowledge”依赖主代理知道自己的工作目录；opencode run 不一定会把它告诉模型，
  // 所以在这里把绝对路径说清楚（案例指令本身不改）。
  cmd.push(`当前目录（opencode run 的工作目录）是 ${caseDir}。\n${PROMPT_OPENCODE(db)}`);
  const result = spawnSync('opencode', cmd, { cwd: caseDir, encoding: 'utf8', env: process.env, timeout: 20 * 60 * 1000, maxBuffer: 64 * 1024 * 1024 });
  writeFileSync(join(outDir, 'events.jsonl'), result.stdout ?? '');
  writeFileSync(join(outDir, 'stderr.log'), (result.stderr ?? '').slice(0, 200_000));
  if (result.error) return { ok: false, message: `opencode run 失败：${result.error.message}` };
  if (result.status !== 0) return { ok: false, message: `opencode run 退出码 ${result.status}：${(result.stderr || '').slice(0, 500)}` };
  const last = lastAssistantText(result.stdout);
  writeFileSync(join(outDir, 'last-message.md'), last);
  return { ok: true, message: misplacedKnowledgeHint(caseDir), report: { lastMessage: last.slice(0, 1000), log: outDir } };
}

// ---- 自动判定 ---------------------------------------------------------------------

/** T09 用：三份文件的行数；两次提取后应相同。 */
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

/** T09 用：_runs 里最新的合并报告应为无变化（新增/替换/追加修订均为 0）。 */
function latestMergeIsNoop(caseDir) {
  const dir = join(caseDir, 'knowledge', '_runs');
  if (!existsSync(dir)) return { noop: false, mode: null };
  const runs = readdirSync(dir).sort();
  if (runs.length === 0) return { noop: false, mode: null };
  const latest = JSON.parse(readFileSync(join(dir, runs.at(-1)), 'utf8'));
  const noop = Object.values(latest.types ?? {}).every((t) => !t.added && !t.replaced && !t.revised);
  return { noop, mode: latest.mode ?? null };
}

/** 转发给共享判定器的 check 阶段（validate + expected 判定，写 <案例>/check.json），返回摘要；逐项判定由调用方打印。 */
function runCheck(caseObj, work) {
  const result = spawnSync(process.execPath, [RUNNER, 'check', '--work', work, '--case', caseObj.id], { encoding: 'utf8' });
  const file = join(work, caseObj.id, 'check.json');
  // 退出码 0/1 是判定结果（摘要里都有）；2 是用法/环境错误，或没写出 check.json，才回显原输出。
  if (result.status === EXIT.USAGE || !existsSync(file)) {
    process.stdout.write(result.stdout ?? '');
    process.stderr.write(result.stderr ?? '');
  }
  return existsSync(file)
    ? JSON.parse(readFileSync(file, 'utf8'))
    : { case: caseObj.id, ok: false, validator: { ok: false }, checks: [{ name: 'check 阶段未产生结果', ok: false, detail: `退出码 ${result.status}` }] };
}

const printSummary = (summary) => {
  for (const c of summary.checks) process.stdout.write(`  ${c.ok ? '✓' : '✗'} ${c.name}${c.ok ? (c.detail ? `  ${c.detail}` : '') : `  ← ${c.detail}`}\n`);
  if (summary.validator && !summary.validator.ok) for (const e of (summary.validator.errors ?? []).slice(0, 5)) process.stdout.write(`  ✗ 校验器：${e.where}  ${e.message}\n`);
};

// ---- 主流程 -----------------------------------------------------------------------

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const args = parseArgs(rest, SPEC);
  if (args.help || !command) usage(EXIT.OK);
  if (!['list', 'all', 'generate', 'collect', 'golden', 'extract', 'check'].includes(command)) usage();
  const cases = args.case ? ALL_CASES.filter((c) => c.id === args.case) : ALL_CASES;
  if (args.case && cases.length === 0) usage();
  const work = resolve(args.work ?? join(tmpdir(), 'opencode-knowledge-testcases'));
  const mode = args.golden ? 'golden' : 'live';
  const options = { model: args.model, pluginLink: !args['no-plugin-link'] };

  if (command === 'list') {
    for (const c of ALL_CASES) process.stdout.write(`${c.id}  ${c.title}\n`);
    process.exit(EXIT.OK);
  }

  /** 执行一个阶段并打印；失败时退出（环境问题按用法错误处理）。 */
  const go = (stage, label) => {
    const r = stage();
    process.stdout.write(`  [${r.ok ? 'ok' : 'FAIL'}] ${label}${r.message ? `：${r.message}` : ''}\n`);
    if (!r.ok) process.exit(EXIT.USAGE);
    return r;
  };

  if (command === 'check') {
    const summary = runCheck(cases[0], work);
    printSummary(summary);
    process.exit(summary.ok ? EXIT.OK : EXIT.INVALID);
  }

  const summaries = [];
  for (const caseObj of cases) {
    const caseDir = join(work, caseObj.id);
    process.stdout.write(`\n=== ${caseObj.id} ${caseObj.title} ===\n`);
    if (command === 'generate' || command === 'all') go(() => stageGenerate(caseObj, caseDir), 'generate（OpenCode v2 会话库）');
    if (command === 'generate') continue;
    if (command === 'collect' || !existsSync(join(caseDir, 'knowledge', '_inbox'))) {
      go(() => stageCollect(caseObj, caseDir), 'collect（collect-opencode-sessions）');
    }
    if (command === 'collect') continue;

    if (command === 'golden') {
      go(() => stageGolden(caseObj, caseDir), 'golden');
      continue;
    }

    if (command === 'all' && mode === 'golden' && !caseObj.golden) {
      process.stdout.write('  — 没有黄金答案，golden 模式跳过（不加 --golden 让真正的子代理提取）\n');
      continue;
    }
    const doExtract = () => (mode === 'golden' ? stageGolden : stageExtract)(caseObj, caseDir, options);
    go(doExtract, mode === 'golden' ? 'golden' : 'extract（opencode run）');
    if (command === 'extract') continue;

    if (caseObj.id === 'T09') {
      const before = lineCounts(caseDir);
      go(doExtract, '第二次提取');
      const summary = runCheck(caseObj, work);
      const idem = latestMergeIsNoop(caseDir);
      const after = lineCounts(caseDir);
      const same = Object.keys(before).length > 0 && Object.keys(before).every((k) => before[k] === after[k]);
      summary.checks.push(
        { name: '两次提取后三份文件行数相同', ok: same, detail: JSON.stringify(after) },
        { name: '最新合并报告为无变化', ok: idem.noop, detail: `mode=${idem.mode}` },
      );
      summary.ok = summary.ok && same && idem.noop;
      writeFileSync(join(caseDir, 'check.json'), `${JSON.stringify(summary, null, 2)}\n`);
      summaries.push(summary);
      printSummary(summary);
      continue;
    }
    const summary = runCheck(caseObj, work);
    summaries.push(summary);
    printSummary(summary);
  }

  if (summaries.length) {
    const failed = summaries.flatMap((s) => s.checks.filter((c) => !c.ok).map((c) => `${s.case} ${c.name} ${c.detail}`));
    const total = summaries.reduce((n, s) => n + s.checks.length, 0);
    process.stdout.write(`\n合计：${summaries.filter((s) => s.ok).length}/${summaries.length} 个案例通过，${total - failed.length}/${total} 项判定通过（${mode}）。\n`);
    if (args.json) process.stdout.write(`${JSON.stringify(summaries, null, 2)}\n`);
    if (failed.length) process.stdout.write(`未通过：\n${failed.map((f) => `  - ${f}`).join('\n')}\n`);
    process.exit(failed.length ? EXIT.INVALID : EXIT.OK);
  }
  // 工作目录保留，便于查看 _opencode/ 事件流、复判，或手动重跑 extract。
  process.stdout.write(`\n工作目录：${work}\n`);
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
    process.stderr.write(`run-cases-opencode: ${error.stack ?? error}\n`);
    process.exit(EXIT.USAGE);
  });
}
