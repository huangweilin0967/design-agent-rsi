#!/usr/bin/env node
/**
 * collect-opencode-sessions.mjs —— 采集 OpenCode v2 的会话记录，生成匿名化的对话 inbox。
 *
 * 做什么：
 *   - 读取 OpenCode v2 的 SQLite 会话库（默认 ~/.local/share/opencode/opencode.db，表 session_v2 / session_message）；
 *   - 只保留真正的用户与助手消息：user 消息取 text；assistant 消息取 content 里的 text 片段；
 *     剔除 synthetic（<system-reminder>、<background-result> 子代理回执）、system、compaction、idle、*-switched 等系统消息，
 *     以及 reasoning / tool 片段；
 *   - 每条消息的 ID 为 <session_id>#L<seq>（seq 是 OpenCode 给每条消息的稳定序号，与过滤无关），
 *     使重复采集不会制造新消息（对应验收 F01）；
 *   - 用稳定化名替代真实身份（d_xxxxxxxxxxxx），不写入任何姓名、邮箱；
 *   - 按会话的 time_updated + 消息数增量：未变化的会话直接跳过；
 *   - 默认排除子代理会话（parent_id 非空）、归档会话（time_archived 非空）与没有用户消息的空会话；
 *   - 输出到 <out>/_inbox/：sessions/<session_id>.json、manifest.jsonl、runs/<run_id>.json；游标在 <out>/_state/collector-opencode.json。
 *
 * 用法
 *   node collect-opencode-sessions.mjs [--db <opencode.db>] [--out ./knowledge]
 *        [--since 7d|2026-12-01] [--until ...] [--cwd <prefix>] [--limit N]
 *        [--project <id>] [--project-map map.json] [--include-subagents] [--include-archived]
 *        [--force] [--dry-run] [--json]
 *
 * 这个脚本可以放后台跑（例如 `node collect-opencode-sessions.mjs ... > collect.log 2>&1 &`），
 * 大量会话时主流程可先读规范，稍后再 wait。OpenCode 服务运行中也可以读（只读查询，不锁库）。
 */
import { appendFile, readFile } from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EXIT,
  cleanUserText,
  compactTimestamp,
  designerPseudonym,
  mkdirp,
  parseArgs,
  parseSince,
  readJsonIfExists,
  slugify,
  writeJson,
  writeFileAtomic,
} from './lib.mjs';
import { openDatabase, tableExists } from './opencode-db.mjs';

const SPEC = {
  help: { flag: true },
  db: { value: true },
  out: { value: true },
  since: { value: true },
  until: { value: true },
  cwd: { value: true },
  limit: { value: true },
  project: { value: true },
  'project-map': { value: true },
  'include-subagents': { flag: true },
  'include-archived': { flag: true },
  force: { flag: true },
  'dry-run': { flag: true },
  json: { flag: true },
};

/** OpenCode 数据目录：优先 $XDG_DATA_HOME，其次 ~/.local/share/opencode。 */
export function opencodeDataDir() {
  const home = process.env.XDG_DATA_HOME;
  return home && home.trim().length > 0 ? resolve(home, 'opencode') : join(process.env.HOME, '.local', 'share', 'opencode');
}

/** 默认会话库：opencode.db，没有再看 opencode-local.db（local 通道的二进制用），都没有时返回 opencode.db 的路径用于报错。 */
export function defaultDatabase() {
  const dir = opencodeDataDir();
  for (const name of ['opencode.db', 'opencode-local.db']) {
    const path = join(dir, name);
    if (existsSync(path)) return path;
  }
  return join(dir, 'opencode.db');
}

/** 用户消息：取 text，并剥离可能注入的 <environment_context> / <system-reminder> 等上下文块（cleanUserText，见 lib.mjs）。 */
export function userText(data) {
  return cleanUserText(typeof data?.text === 'string' ? data.text : '');
}

/** 助手消息：只取 content 里的 text 片段，按顺序用换行拼接；reasoning / tool 片段不计。 */
export function assistantText(data) {
  if (!Array.isArray(data?.content)) return '';
  const parts = [];
  for (const item of data.content) {
    if (item && typeof item === 'object' && item.type === 'text' && typeof item.text === 'string') parts.push(item.text);
  }
  return parts.join('\n');
}

/** 统计一条消息里的工具片段数。 */
function toolCalls(data) {
  return Array.isArray(data?.content) ? data.content.filter((item) => item?.type === 'tool').length : 0;
}

/** 把 model 列（{id, providerID, variant?} 的 JSON）写成 providerID/modelID[#variant]；解析不了返回 null。 */
function formatModel(raw) {
  try {
    const m = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!m || typeof m.id !== 'string' || typeof m.providerID !== 'string') return null;
    return `${m.providerID}/${m.id}${m.variant ? `#${m.variant}` : ''}`;
  } catch {
    return null;
  }
}

const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);

/** 规范化目录用于前缀比较（macOS 的 /tmp 与 /private/tmp 这类符号链接会造成误判）。 */
function canonicalDir(path) {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

/**
 * 把一个会话的消息行（按 seq 升序）整理成会话记录；`messages` 只含用户/助手消息。
 * @param session - session_v2 行
 * @param rows - session_message 行（已按 seq 排序）
 * @returns 会话记录
 */
export function parseSession(session, rows) {
  const messages = [];
  const stats = { user_messages: 0, assistant_messages: 0, tool_calls: 0, compactions: 0, synthetic_messages: 0, system_messages: 0 };
  let lastModel = null;
  for (const row of rows) {
    let data;
    try {
      data = JSON.parse(row.data);
    } catch {
      stats.system_messages += 1; // 坏行按非对话计，不让一行坏数据中断整个会话
      continue;
    }
    const time = iso(data?.time?.created ?? row.time_created);
    const seq = Number.isInteger(row.seq) && row.seq > 0 ? row.seq : null;
    if (row.type === 'user') {
      const text = userText(data);
      if (text.length === 0) continue; // 纯注入或空消息
      messages.push({ role: 'user', time, text, line: seq });
      continue;
    }
    if (row.type === 'assistant') {
      const text = assistantText(data);
      stats.tool_calls += toolCalls(data);
      if (formatModel(data?.model)) lastModel = data.model;
      if (text.trim().length > 0) messages.push({ role: 'assistant', time, text, line: seq });
      continue;
    }
    if (row.type === 'compaction') stats.compactions += 1;
    else if (row.type === 'synthetic') stats.synthetic_messages += 1;
    else stats.system_messages += 1; // system / idle / agent-switched / model-switched 等
  }
  // 消息 ID 用 OpenCode 的稳定序号 seq；没有 seq 的旧行退回按位置编号，并保证会话内唯一。
  const seen = new Set();
  for (const [index, message] of messages.entries()) {
    let lineNo = message.line ?? index + 1;
    while (seen.has(lineNo)) lineNo += 1;
    seen.add(lineNo);
    message.id = `${session.id}#L${lineNo}`;
    delete message.line;
  }
  for (const message of messages) {
    if (message.role === 'user') stats.user_messages += 1;
    else stats.assistant_messages += 1;
  }
  const isSubagent = session.parent_id !== null && session.parent_id !== undefined;
  return {
    schema_version: '1.0',
    session_id: session.id,
    source: {
      kind: 'opencode-v2',
      title: session.title ?? null,
      parent_id: session.parent_id ?? null,
      fork_session_id: session.fork_session_id ?? null,
      agent: session.agent ?? null,
      archived: session.time_archived !== null && session.time_archived !== undefined,
    },
    started_at: iso(session.time_created),
    ended_at: iso(session.time_updated),
    is_subagent: isSubagent,
    cwd: session.directory ?? null,
    model: formatModel(session.model) ?? formatModel(lastModel),
    messages,
    stats,
  };
}

function usage(code = EXIT.USAGE) {
  const text = `用法: node collect-opencode-sessions.mjs [--db <opencode.db>] [--out ./knowledge]
      [--since 7d|2026-12-01] [--until ...] [--cwd <prefix>] [--limit N]
      [--project <id>] [--project-map map.json] [--include-subagents] [--include-archived]
      [--force] [--dry-run] [--json]`;
  process.stderr.write(`${text}\n`);
  process.exit(code);
}

async function main() {
  const args = parseArgs(process.argv.slice(2), SPEC);
  if (args.help) usage(EXIT.OK);
  const out = resolve(args.out ?? './knowledge');
  const dbPath = resolve(args.db ?? defaultDatabase());
  const since = parseSince(args.since);
  if (args.since && since === undefined) usage();
  const until = parseSince(args.until);
  const limit = Number(args.limit ?? 0) || 0;
  const projectMap = args['project-map'] ? JSON.parse(await readFile(args['project-map'], 'utf8')) : {};
  const designer = { id: designerPseudonym(dirname(dbPath)), scheme: 'sha256(OpenCode 数据目录 + OS user) → d_xxxxxxxxxxxx；不含真实身份' };

  const statePath = join(out, '_state', 'collector-opencode.json');
  const state = (await readJsonIfExists(statePath)) ?? { version: 1, sessions: {} };
  state.sessions ??= {};
  const runId = compactTimestamp();
  const run = {
    run_id: runId,
    started_at: new Date().toISOString(),
    sessions_db: dbPath,
    filters: {
      since: args.since ?? null,
      until: args.until ?? null,
      cwd: args.cwd ?? null,
      include_subagents: !!args['include-subagents'],
      include_archived: !!args['include-archived'],
    },
    scanned_sessions: 0,
    skipped_unchanged: 0,
    collected: 0,
    excluded_subagents: 0,
    excluded_empty: 0,
    excluded_archived: 0,
    excluded_filters: 0,
    sessions: [],
  };

  let db;
  try {
    db = await openDatabase(dbPath);
  } catch (error) {
    process.stderr.write(`打不开 OpenCode 会话库 ${dbPath}：${error.message}\n用 --db 指定 opencode.db 的位置。\n`);
    process.exit(EXIT.USAGE);
  }
  run.backend = db.kind;
  if (!tableExists(db, 'session_v2') || !tableExists(db, 'session_message')) {
    db.close();
    process.stderr.write(`${dbPath} 里没有 session_v2 / session_message 表：这不是 OpenCode v2 的会话库，用 --db 指定正确文件。\n`);
    process.exit(EXIT.USAGE);
  }
  let sessions;
  let counts;
  try {
    // 按最后活动时间倒序：配合 --limit 取最近的会话。
    sessions = db.all('SELECT id, parent_id, fork_session_id, directory, title, agent, model, time_created, time_updated, time_archived FROM session_v2 ORDER BY time_updated DESC');
    counts = Object.fromEntries(db.all('SELECT session_id, COUNT(*) AS n FROM session_message GROUP BY session_id').map((r) => [r.session_id, r.n]));
  } catch (error) {
    db.close();
    process.stderr.write(`读取 ${dbPath} 失败：${error.message}\n`);
    process.exit(EXIT.USAGE);
  }
  run.discovered_sessions = sessions.length;

  const includeSubagents = !!args['include-subagents'];
  const includeArchived = !!args['include-archived'];
  // 被开关排除的会话，只在对应开关打开时重扫；其余未变化的会话直接跳过。
  const gated = (status) => (status === 'subagent' && includeSubagents) || (status === 'archived' && includeArchived);
  // --cwd 按目录边界匹配：/a/b 只匹配自己与其子目录，不会误配 /a/b-c 这类前缀相同的不同目录。
  const cwdPrefix = args.cwd ? canonicalDir(resolve(args.cwd)) : undefined;
  const withinCwd = (dir) => {
    if (!cwdPrefix) return true;
    if (!dir) return false;
    const d = canonicalDir(dir);
    return d === cwdPrefix || d.startsWith(cwdPrefix + sep);
  };

  const collectedSessions = [];
  for (const session of sessions) {
    const known = state.sessions[session.id];
    const messageCount = counts[session.id] ?? 0;
    const unchanged = known && known.updated === session.time_updated && known.messages === messageCount;
    if (!args.force && unchanged && !gated(known.status)) {
      run.skipped_unchanged += 1;
      continue;
    }
    run.scanned_sessions += 1;
    if ((since !== undefined && session.time_updated < since) || (until !== undefined && session.time_updated > until)) {
      run.excluded_filters += 1;
      continue;
    }
    // cwd 写在会话行上，先过滤再读消息：别的项目的会话不必整段读取。
    if (!withinCwd(session.directory)) {
      run.excluded_filters += 1;
      continue;
    }
    const record = parseSession(session, db.all('SELECT id, type, seq, time_created, data FROM session_message WHERE session_id = ? ORDER BY seq', [session.id]));
    if (record.is_subagent && !includeSubagents) {
      run.excluded_subagents += 1;
      state.sessions[session.id] = { updated: session.time_updated, messages: messageCount, status: 'subagent' };
      continue;
    }
    if (record.source.archived && !includeArchived) {
      run.excluded_archived += 1;
      state.sessions[session.id] = { updated: session.time_updated, messages: messageCount, status: 'archived' };
      continue;
    }
    if (record.stats.user_messages === 0) {
      run.excluded_empty += 1;
      state.sessions[session.id] = { updated: session.time_updated, messages: messageCount, status: 'empty' };
      continue;
    }
    record.project_id = args.project ?? projectMap[record.cwd ?? ''] ?? (record.cwd ? slugify(basename(record.cwd)) : 'unknown');
    record.designer = designer;
    collectedSessions.push({ record, updated: session.time_updated, messages: messageCount });
  }
  db.close();

  // --limit 只保留最近的 N 个会话（按最后活动时间）；超出部分不记入状态，下次继续采集。
  collectedSessions.sort((a, b) => String(b.record.ended_at ?? '').localeCompare(String(a.record.ended_at ?? '')));
  const selected = limit > 0 ? collectedSessions.slice(0, limit) : collectedSessions;
  const limitedOut = collectedSessions.length - selected.length;
  run.excluded_limit = limitedOut;

  if (!args['dry-run']) {
    const sessionsDir = join(out, '_inbox', 'sessions');
    await mkdirp(sessionsDir);
    for (const { record, updated, messages } of selected) {
      await writeFileAtomic(join(sessionsDir, `${safeName(record.session_id)}.json`), `${JSON.stringify(record)}\n`);
      const summary = summarize(record);
      run.sessions.push(summary);
      await appendFile(
        join(out, '_inbox', 'manifest.jsonl'),
        `${JSON.stringify({ run_id: runId, collected_at: new Date().toISOString(), ...summary })}\n`,
      );
      state.sessions[record.session_id] = { updated, messages, status: 'collected', collectedAt: new Date().toISOString() };
    }
    run.collected = selected.length;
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
        `采集完成 ${runId}：发现 ${run.discovered_sessions} 个会话，跳过未变化 ${run.skipped_unchanged}，`,
        `采集 ${run.collected}${limitedOut > 0 ? `（超出 --limit 未写入 ${limitedOut}）` : ''}，`,
        `排除子代理 ${run.excluded_subagents}、空会话 ${run.excluded_empty}、归档 ${run.excluded_archived}、过滤条件 ${run.excluded_filters}${args['dry-run'] ? '（--dry-run，未写入）' : ''}。`,
      ].join('') + '\n',
    );
    for (const session of run.sessions.slice(0, 20)) {
      const title = session.title ? `  ${session.title.slice(0, 40)}` : '';
      process.stdout.write(`  - ${session.session_id.slice(0, 14)}  ${session.project_id.padEnd(24)} 用户 ${String(session.user_messages).padStart(3)} 条  ${session.started_at ?? ''}${title}\n`);
    }
    if (run.sessions.length > 20) process.stdout.write(`  … 共 ${run.sessions.length} 个会话，详见 _inbox/runs/${runId}.json\n`);
    if (run.collected === 0 && run.skipped_unchanged > 0) process.stdout.write(`  没有新会话：跳过 ${run.skipped_unchanged} 个未变化的会话，_inbox 里已有的会话照常可用（想重采加 --force）。\n`);
  }
  process.exit(EXIT.OK);
}

function summarize(record) {
  return {
    session_id: record.session_id,
    title: record.source.title,
    agent: record.source.agent,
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
// 比较真实路径：经符号链接（例如 install.sh --link 装出的插件目录）调用时，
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
    process.stderr.write(`collect-opencode-sessions: ${error.stack ?? error}\n`);
    process.exit(EXIT.USAGE);
  });
}
