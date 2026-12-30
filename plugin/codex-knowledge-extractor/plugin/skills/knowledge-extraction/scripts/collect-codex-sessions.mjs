#!/usr/bin/env node
/**
 * collect-codex-sessions.mjs —— 采集 Codex 会话记录，生成匿名化的对话 inbox。
 *
 * 做什么
 *   - 扫描 Codex 的 rollout 文件（$CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl，以及 archived_sessions/）；
 *   - 只提取真正的用户与助手消息，剔除 Codex 注入的 <environment_context>、<user_instructions> 等上下文块；
 *   - 为每条消息生成稳定 ID（<session_id>#L<行号>），使重复采集不会制造新消息（对应验收 F01）；
 *   - 用稳定化名替代真实身份（d_xxxxxxxxxxxx），不写入任何姓名、邮箱；
 *   - 按文件大小/mtime 增量：未变化的会话直接跳过；
 *   - 输出到 <out>/_inbox/：sessions/<session_id>.json、manifest.jsonl、runs/<run_id>.json。
 *
 * 用法
 *   node collect-codex-sessions.mjs [--sessions-dir <dir>] [--out ./knowledge]
 *        [--since 7d|2026-12-01] [--until ...] [--cwd <prefix>] [--limit N]
 *        [--project <id>] [--project-map map.json] [--include-subagents]
 *        [--force] [--dry-run] [--json]
 *
 * 这个脚本可以放后台跑（例如 `node collect-codex-sessions.mjs ... > collect.log 2>&1 &`），
 * 大量会话时主流程可先读规范，稍后再 wait。
 */
import { stat, readFile, appendFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  EXIT,
  codexHome,
  compactTimestamp,
  designerPseudonym,
  listFiles,
  mkdirp,
  parseArgs,
  parseSince,
  readJsonIfExists,
  readJsonl,
  slugify,
  writeJson,
  writeFileAtomic,
} from './lib.mjs';

const SPEC = {
  help: { flag: true },
  'sessions-dir': { value: true },
  out: { value: true },
  since: { value: true },
  until: { value: true },
  cwd: { value: true },
  limit: { value: true },
  project: { value: true },
  'project-map': { value: true },
  'include-subagents': { flag: true },
  force: { flag: true },
  'dry-run': { flag: true },
  json: { flag: true },
};

/** Codex 注入到用户消息里的上下文块，整体剔除。 */
const CONTEXT_BLOCK = /<(environment_context|user_instructions|turn_context|permissions|system-reminder|INSTRUCTIONS)>[\s\S]*?<\/\1>\n?/g;
/** 旧版 AGENTS.md 注入的起始标记，其后全部内容都算注入。 */
const AGENTS_MD_HEADER = /\n# AGENTS\.md instructions[\s\S]*$/;

/** 判断一行 JSON 的 payload 是否来自子代理线程。 */
export function isSubagentSource(source) {
  if (typeof source === 'string') return /subagent/i.test(source);
  if (source && typeof source === 'object') return /subagent/i.test(JSON.stringify(Object.keys(source))) || /subagent/i.test(JSON.stringify(source));
  return false;
}

/** 把用户消息里的注入上下文剥离；剥离后为空则视为纯注入消息。 */
export function cleanUserText(text) {
  let out = text.replace(CONTEXT_BLOCK, '');
  const header = out.search(AGENTS_MD_HEADER);
  if (header !== -1) out = out.slice(0, header);
  out = out.trim();
  if (/^# AGENTS\.md instructions/.test(out)) return '';
  return out;
}

/** 从 response_item 消息里提取纯文本。 */
export function messageText(payload) {
  if (typeof payload.content === 'string') return payload.content;
  if (!Array.isArray(payload.content)) return '';
  const parts = [];
  for (const item of payload.content) {
    if (item && typeof item === 'object' && typeof item.text === 'string') parts.push(item.text);
  }
  return parts.join('\n');
}

/**
 * 解析一个 rollout 文件为一个会话记录。
 * @param lines - `{ line, record }` 异步可迭代。
 * @returns 会话记录；`messages` 只含用户/助手消息。
 */
export async function parseRollout(lines, { rel = '', file = '', bytes = 0 }) {
  const meta = { id: undefined, timestamp: undefined, cwd: undefined, originator: undefined, cli_version: undefined, source: undefined };
  const messages = [];
  const fallbackUserMessages = [];
  const stats = { user_messages: 0, assistant_messages: 0, tool_calls: 0, compactions: 0, malformed_lines: 0, injected_context_blocks: 0 };
  let lineCount = 0;
  let lastTime;
  let context = {};
  let firstTime;
  for await (const item of lines) {
    lineCount += 1;
    if (item.record === undefined) {
      stats.malformed_lines += 1;
      continue;
    }
    const { type, payload, timestamp } = item.record;
    if (typeof timestamp === 'string') {
      lastTime = timestamp;
      if (firstTime === undefined) firstTime = timestamp;
    }
    if (type === 'session_meta' && payload) {
      for (const key of ['id', 'timestamp', 'cwd', 'originator', 'cli_version', 'source']) {
        if (payload[key] !== undefined) meta[key] = payload[key];
      }
      if (meta.timestamp === undefined) meta.timestamp = timestamp;
      continue;
    }
    if (type === 'turn_context' && payload) {
      context = { model: payload.model ?? context.model, approval_policy: payload.approval_policy ?? context.approval_policy, sandbox: payload.sandbox_policy?.type ?? context.sandbox };
      continue;
    }
    if (type === 'compacted') {
      stats.compactions += 1;
      continue;
    }
    if (type === 'response_item') {
      if (payload.type === 'message' && (payload.role === 'user' || payload.role === 'assistant')) {
        const raw = messageText(payload);
        if (payload.role === 'user') {
          const cleaned = cleanUserText(raw);
          if (cleaned.length === 0) {
            stats.injected_context_blocks += 1;
            continue;
          }
          messages.push({ role: 'user', time: timestamp, text: cleaned, line: item.line });
        } else if (raw.trim().length > 0) {
          messages.push({ role: 'assistant', time: timestamp, text: raw, line: item.line });
        }
        continue;
      }
      if (payload.type && /call$/.test(payload.type)) stats.tool_calls += 1;
      continue;
    }
    if (type === 'event_msg' && payload && payload.type === 'user_message' && typeof payload.message === 'string') {
      const cleaned = cleanUserText(payload.message);
      if (cleaned.length > 0) fallbackUserMessages.push({ role: 'user', time: timestamp, text: cleaned, line: item.line });
    }
  }
  // 事件流里的用户消息只在该会话没有 response_item 用户消息时补入（避免同一条消息计两次）。
  if (!messages.some((m) => m.role === 'user')) {
    for (const m of fallbackUserMessages) messages.push({ role: m.role, time: m.time, text: m.text, line: m.line });
  }
  // 消息 ID 绑定 rollout 的真实行号，便于按定位反向检索（验收第 6 项）。
  const sessionId = meta.id ?? basename(file).replace(/\.jsonl$/, '').replace(/^rollout-/, '');
  const seenLines = new Set();
  for (const [index, message] of messages.entries()) {
    let lineNo = message.line;
    if (lineNo === undefined) lineNo = index + 1;
    while (seenLines.has(lineNo)) lineNo += 1;
    seenLines.add(lineNo);
    message.id = `${sessionId}#L${lineNo}`;
    delete message.line;
  }
  for (const message of messages) {
    if (message.role === 'user') stats.user_messages += 1;
    else stats.assistant_messages += 1;
  }
  return {
    schema_version: '1.0',
    session_id: sessionId,
    rollout: { file, rel, lines: lineCount, bytes },
    started_at: meta.timestamp ?? firstTime,
    ended_at: lastTime,
    originator: meta.originator ?? null,
    cli_version: meta.cli_version ?? null,
    source: typeof meta.source === 'object' ? JSON.stringify(meta.source) : (meta.source ?? null),
    is_subagent: isSubagentSource(meta.source),
    cwd: meta.cwd ?? context.cwd ?? null,
    model: context.model ?? null,
    approval_policy: context.approval_policy ?? null,
    sandbox: context.sandbox ?? null,
    messages,
    stats,
  };
}

function usage(code = EXIT.USAGE) {
  const text = `用法: node collect-codex-sessions.mjs [--sessions-dir <dir>] [--out ./knowledge]
      [--since 7d|2026-12-01] [--until ...] [--cwd <prefix>] [--limit N]
      [--project <id>] [--project-map map.json] [--include-subagents]
      [--force] [--dry-run] [--json]`;
  process.stderr.write(`${text}\n`);
  process.exit(code);
}

async function main() {
  const args = parseArgs(process.argv.slice(2), SPEC);
  if (args.help) usage(EXIT.OK);
  const out = resolve(args.out ?? './knowledge');
  // 显式给了 --sessions-dir 时，归档目录按同一 CODEX_HOME 布局解析（<sessions-dir>/../archived_sessions），
  // 便于用合成的会话目录做隔离测试；否则用真实 $CODEX_HOME。
  const sessionsDir = args['sessions-dir'] ? resolve(args['sessions-dir']) : join(codexHome(), 'sessions');
  const sessionsRoots = [sessionsDir, args['sessions-dir'] ? join(dirname(sessionsDir), 'archived_sessions') : join(codexHome(), 'archived_sessions')];
  const since = parseSince(args.since);
  if (args.since && since === undefined) usage();
  const until = parseSince(args.until);
  const limit = Number(args.limit ?? 0) || 0;
  const projectMap = args['project-map'] ? JSON.parse(await readFile(args['project-map'], 'utf8')) : {};
  const designer = { id: designerPseudonym(), scheme: 'sha256(CODEX_HOME + OS user) → d_xxxxxxxxxxxx；不含真实身份' };

  const statePath = join(out, '_state', 'collector.json');
  const state = (await readJsonIfExists(statePath)) ?? { version: 1, files: {} };
  const runId = compactTimestamp();
  const run = {
    run_id: runId,
    started_at: new Date().toISOString(),
    sessions_roots: sessionsRoots,
    filters: { since: args.since ?? null, until: args.until ?? null, cwd: args.cwd ?? null, include_subagents: !!args['include-subagents'] },
    scanned_files: 0,
    skipped_unchanged: 0,
    collected: 0,
    excluded_subagents: 0,
    excluded_empty: 0,
    excluded_filters: 0,
    sessions: [],
    warnings: [],
  };

  let files = [];
  for (const root of sessionsRoots) {
    for (const file of await listFiles(root, (p) => p.endsWith('.jsonl'))) files.push({ root, file });
  }
  // 按修改时间倒序：配合 --limit 取最近的会话。
  const withStat = [];
  for (const { root, file } of files) {
    const s = await stat(file);
    withStat.push({ root, file, size: s.size, mtimeMs: s.mtimeMs });
  }
  withStat.sort((a, b) => b.mtimeMs - a.mtimeMs);
  run.discovered_files = withStat.length;

  const collectedSessions = [];
  const includeSubagents = !!args['include-subagents'];
  for (const { root, file, size, mtimeMs } of withStat) {
    const known = state.files[file];
    const unchanged = known && known.size === size && known.mtimeMs === mtimeMs;
    // 未变化的文件按上次状态处理：已采集/空会话直接跳过；被排除的子代理会话只在开关打开时重扫。
    if (!args.force && unchanged && (known.status !== 'subagent' || !includeSubagents)) {
      run.skipped_unchanged += 1;
      continue;
    }
    run.scanned_files += 1;
    if ((since !== undefined && mtimeMs < since) || (until !== undefined && mtimeMs > until)) {
      run.excluded_filters += 1;
      continue;
    }
    let record;
    try {
      record = await parseRollout(readJsonl(file), { rel: relative(root, file), file, bytes: size });
    } catch (error) {
      run.warnings.push({ file, error: error.message });
      continue;
    }
    if (record.is_subagent && !includeSubagents) {
      run.excluded_subagents += 1;
      state.files[file] = { size, mtimeMs, sessionId: record.session_id, includeSubagents, status: 'subagent' };
      continue;
    }
    if (args.cwd && !(record.cwd ?? '').startsWith(resolve(args.cwd))) {
      run.excluded_filters += 1;
      continue;
    }
    if (record.stats.user_messages === 0) {
      run.excluded_empty += 1;
      state.files[file] = { size, mtimeMs, sessionId: record.session_id, includeSubagents, status: 'empty' };
      continue;
    }
    record.project_id = args.project ?? projectMap[record.cwd ?? ''] ?? (record.cwd ? slugify(basename(record.cwd)) : 'unknown');
    record.designer = designer;
    collectedSessions.push({ record, file, size, mtimeMs });
  }

  // --limit 只保留最近的 N 个会话（按最后活动时间）；超出部分不记入状态，下次继续采集。
  collectedSessions.sort((a, b) => String(b.record.ended_at ?? '').localeCompare(String(a.record.ended_at ?? '')));
  const selected = limit > 0 ? collectedSessions.slice(0, limit) : collectedSessions;
  const limitedOut = collectedSessions.length - selected.length;

  if (!args['dry-run']) {
    const sessionsDir = join(out, '_inbox', 'sessions');
    await mkdirp(sessionsDir);
    for (const { record, file, size, mtimeMs } of selected) {
      await writeFileAtomic(join(sessionsDir, `${safeName(record.session_id)}.json`), `${JSON.stringify(record)}\n`);
      const summary = summarize(record);
      run.sessions.push(summary);
      await appendFile(
        join(out, '_inbox', 'manifest.jsonl'),
        `${JSON.stringify({ run_id: runId, collected_at: new Date().toISOString(), ...summary })}\n`,
      );
      state.files[file] = { size, mtimeMs, sessionId: record.session_id, includeSubagents, status: 'collected', collectedAt: new Date().toISOString() };
    }
    run.collected = selected.length;
    run.excluded_limit = limitedOut;
    run.finished_at = new Date().toISOString();
    await mkdirp(join(out, '_state'));
    await writeFileAtomic(statePath, `${JSON.stringify(state, null, 2)}\n`);
    await writeJson(join(out, '_inbox', 'runs', `${runId}.json`), run);
  } else {
    run.collected = selected.length;
    run.sessions = selected.map((s) => summarize(s.record));
  }

  if (args.json) process.stdout.write(`${JSON.stringify(run, null, 2)}\n`);
  else {
    process.stdout.write(
      [
        `采集完成 ${runId}：发现 ${run.discovered_files} 个文件，跳过未变化 ${run.skipped_unchanged}，`,
        `采集 ${run.collected}${limitedOut > 0 ? `（超出 --limit 未写入 ${limitedOut}）` : ''}，`,
        `排除子代理 ${run.excluded_subagents}、空会话 ${run.excluded_empty}、过滤条件 ${run.excluded_filters}${args['dry-run'] ? '（--dry-run，未写入）' : ''}。`,
      ].join('') + '\n',
    );
    for (const session of run.sessions.slice(0, 20)) {
      process.stdout.write(`  - ${session.session_id.slice(0, 8)}  ${session.project_id.padEnd(24)} 用户 ${String(session.user_messages).padStart(3)} 条  ${session.started_at ?? ''}\n`);
    }
    if (run.sessions.length > 20) process.stdout.write(`  … 共 ${run.sessions.length} 个会话，详见 _inbox/runs/${runId}.json\n`);
    for (const warning of run.warnings) process.stdout.write(`  ! ${warning.file}: ${warning.error}\n`);
  }
  process.exit(run.warnings.length > 0 && run.collected === 0 ? EXIT.INVALID : EXIT.OK);
}

function summarize(record) {
  return {
    session_id: record.session_id,
    rollout: record.rel,
    project_id: record.project_id,
    cwd: record.cwd,
    started_at: record.started_at,
    ended_at: record.ended_at,
    model: record.model,
    user_messages: record.stats.user_messages,
    assistant_messages: record.stats.assistant_messages,
    tool_calls: record.stats.tool_calls,
    chars: record.messages.reduce((n, m) => n + m.text.length, 0),
  };
}

function safeName(id) {
  return id.replace(/[^A-Za-z0-9._-]/g, '_');
}

// 只在作为命令直接执行时运行 main；被 import（例如单元测试引用纯函数）时不执行。
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    process.stderr.write(`collect-codex-sessions: ${error.stack ?? error}\n`);
    process.exit(EXIT.USAGE);
  });
}
