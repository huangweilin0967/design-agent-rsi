#!/usr/bin/env node
/**
 * collect-dsh-sessions.mjs —— 采集 DeepSeek Harness（DSH）会话记录，生成匿名化的对话 inbox。
 *
 * 做什么（生成匿名化的对话 inbox，供后续判定分类使用）
 *   - 扫描 DSH 会话根目录（$DSH_HOME/sessions，默认 ~/.dsh/sessions）：每个会话一个目录
 *     <根>/--<规范化 cwd>--/<会话 id>/session.vN.jsonl.zstd（默认，逐批次追加的 Zstandard 帧）
 *     或 session.vN.jsonl（compression: none 时的纯文本）；
 *   - 只保留真正的用户输入（user/message 且 source.kind === "user"）与助手回复的正文（text 块），
 *     宿主注入的 runtime-context / skill-catalog / time-context 等同类 user 角色消息不进 inbox；
 *   - 每条消息 ID 为 <session_id>#L<seq>（事件序号，追加日志里稳定不变），重复采集不产生新消息（验收 F01）；
 *   - 用稳定化名替代真实身份（d_xxxxxxxxxxxx），不写入任何姓名、邮箱；
 *   - 默认排除子代理/分叉会话（头部 delegationDepth > 0、origin: "subagent" 或带 parentSession）与空会话；
 *   - 按文件大小/mtime 增量：未变化的会话直接跳过；
 *   - 输出到 <out>/_inbox/：sessions/<session_id>.json、manifest.jsonl、runs/<run_id>.json。
 *
 * 用法
 *   node collect-dsh-sessions.mjs [--sessions-dir <dir>] [--out ./knowledge]
 *        [--since 7d|2026-12-01] [--until ...] [--cwd <prefix>] [--limit N]
 *        [--project <id>] [--project-map map.json] [--include-subagents]
 *        [--force] [--dry-run] [--json]
 *
 * 这个脚本可以放后台跑（例如 `node collect-dsh-sessions.mjs ... > collect.log 2>&1 &`），
 * 大量会话时主流程可先读规范，稍后再 wait。
 *
 * 依赖：零第三方依赖；读取压缩会话需要 Node ≥ 22.15（zlib.zstdDecompressSync）。
 */
import { stat, readFile, appendFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import * as zlib from 'node:zlib';
import {
  EXIT,
  compactTimestamp,
  designerPseudonym,
  listFiles,
  mkdirp,
  parseArgs,
  parseSince,
  readJsonIfExists,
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

/** 宿主注入到用户消息里的上下文块（防御性剥离；DSH 正常按 source.kind 区分）。 */
const CONTEXT_BLOCK = /<(environment_context|user_instructions|turn_context|permissions|system-reminder|INSTRUCTIONS)>[\s\S]*?<\/\1>\n?/g;
const AGENTS_MD_HEADER = /\n# AGENTS\.md instructions[\s\S]*$/;

/** Zstandard 帧魔数（小端 0xFD2FB528）。 */
const ZSTD_MAGIC = 0xFD2FB528;
const SESSION_FILE_RE = /^session(?:\.v(\d+))?\.jsonl(\.zstd)?$/;

/** DSH 数据目录：优先 $DSH_HOME，其次 ~/.dsh。 */
export function dshHome() {
  const home = process.env.DSH_HOME;
  return home && home.trim().length > 0 ? resolve(home) : join(homedir(), '.dsh');
}

/**
 * 把逐批次追加的 zstd 流切成完整的帧（RFC 8878：帧头 → 若干块 → 可选校验和）。
 * 文件尾部尚未写完的帧被丢弃（与 DSH 持久化“撕裂尾部只贡献完整记录”一致）。
 * @returns `{ frames: Buffer[], partial: number|null }`，partial 为未完整帧的起始偏移。
 */
export function splitZstdFrames(buf) {
  const frames = [];
  let off = 0;
  while (off + 4 <= buf.length) {
    if (buf.readUInt32LE(off) !== ZSTD_MAGIC) throw new Error(`不是 zstd 帧魔数（偏移 ${off}）`);
    let p = off + 4;
    const fhd = buf[p];
    p += 1;
    const fcsFlag = fhd >> 6;
    const singleSegment = (fhd >> 5) & 1;
    const checksum = (fhd >> 2) & 1;
    const dictFlag = fhd & 3;
    if (!singleSegment) p += 1; // 窗口描述符
    p += [0, 1, 2, 4][dictFlag]; // 字典 id
    p += (singleSegment ? [1, 2, 4, 8] : [0, 2, 4, 8])[fcsFlag]; // 帧内容大小
    for (;;) {
      if (p + 3 > buf.length) return { frames, partial: off };
      const blockHeader = buf[p] | (buf[p + 1] << 8) | (buf[p + 2] << 16);
      const last = blockHeader & 1;
      const size = blockHeader >>> 3;
      p += 3;
      if (p + size > buf.length) return { frames, partial: off };
      p += size;
      if (last) break;
    }
    if (checksum) p += 4;
    if (p > buf.length) return { frames, partial: off };
    frames.push(buf.subarray(off, p));
    off = p;
  }
  return { frames, partial: off < buf.length ? off : null };
}

/** 解析会话文件名：版本号与压缩方式；不是会话日志返回 undefined。 */
export function parseSessionFileName(name) {
  const match = SESSION_FILE_RE.exec(name);
  if (!match) return undefined;
  return { version: match[1] ? Number(match[1]) : 0, compression: match[2] ? 'zstd' : 'none' };
}

/**
 * 同一会话目录里可能留有多个 generation；运行时取版本最高的那个，这里保持一致
 * （同版本同时有压缩与明文时取压缩版，即默认编码）。
 */
export function pickSessionFile(files) {
  let best;
  for (const file of files) {
    const info = parseSessionFileName(basename(file));
    if (!info) continue;
    if (!best || info.version > best.info.version || (info.version === best.info.version && info.compression === 'zstd' && best.info.compression !== 'zstd')) {
      best = { file, info };
    }
  }
  return best;
}

/**
 * 逐行读取会话日志，产出 `{ line, record }`（与 lib.readJsonl 相同的形状，供 parseSessionLog 消费）。
 * 解析失败的行产出 `{ line, error, raw }`；尾部撕裂的帧/行直接丢弃，产出一条 `{ partial }` 记录供计数。
 */
export async function* readSessionLog(file, info) {
  if (info.compression !== 'zstd') {
    const text = await readFile(file, 'utf8');
    const lines = text.split('\n');
    // 最后一行没有换行符结尾 = 可能正在写入的半行，丢弃（与 DSH 明文模式的恢复规则一致）。
    const torn = lines.length > 0 && lines.at(-1).length > 0 && !text.endsWith('\n');
    if (torn) {
      lines.pop();
      yield { partial: true };
    }
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index];
      if (line.trim().length === 0) continue;
      try {
        yield { line: index + 1, record: JSON.parse(line) };
      } catch (error) {
        yield { line: index + 1, error, raw: line };
      }
    }
    return;
  }
  if (typeof zlib.zstdDecompressSync !== 'function') {
    throw new Error('读取压缩会话需要 Node ≥ 22.15（zlib.zstdDecompressSync）；或改用 compression: none 的会话根');
  }
  const { frames, partial } = splitZstdFrames(await readFile(file));
  let number = 0;
  for (const frame of frames) {
    const text = zlib.zstdDecompressSync(frame).toString('utf8');
    for (const line of text.split('\n')) {
      if (line.length === 0) continue;
      number += 1;
      try {
        yield { line: number, record: JSON.parse(line) };
      } catch (error) {
        yield { line: number, error, raw: line };
      }
    }
  }
  if (partial !== null) yield { partial };
}

/** 判断会话头部是否为子代理/分叉产生的会话（AI 之间的委派，不是用户对话）。 */
export function isSubagentSession(header) {
  return (header.delegationDepth ?? 0) > 0 || header.origin === 'subagent' || header.parentSession !== undefined;
}

/**
 * 会话 cwd 是否落在 `--cwd <目录>` 之内（等于该目录或位于其下）。
 * 按路径段比较而不是裸 `startsWith`：`/a/proj` 不应匹配 `/a/proj-2`。
 */
export function isUnderCwd(cwd, root) {
  if (typeof cwd !== 'string' || cwd.length === 0) return false;
  const base = resolve(root);
  const prefix = base.endsWith(sep) ? base : `${base}${sep}`;
  return cwd === base || cwd.startsWith(prefix);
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

/** 从消息 content 块里提取纯文本（text 块用换行拼接；reasoning / tool-call 块不进 inbox）。 */
export function messageText(content) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const item of content) {
    if (item && typeof item === 'object' && item.type === 'text' && typeof item.text === 'string') parts.push(item.text);
  }
  return parts.join('\n');
}

const toIso = (ms) => (typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms).toISOString() : null);

/**
 * 解析一个 DSH 会话日志为 inbox 会话记录；`messages` 只含用户/助手消息。
 * @param lines - `{ line, record }` 异步可迭代（readSessionLog 的产物）。
 * @returns 会话记录。
 */
export async function parseSessionLog(lines, { file = '', rel = '', bytes = 0, format = null } = {}) {
  let header;
  const messages = [];
  const stats = { user_messages: 0, assistant_messages: 0, tool_calls: 0, compactions: 0, turns: 0, malformed_lines: 0, injected_context_blocks: 0, torn_tail: 0 };
  let lastTime;
  let title;
  let model;
  let provider;
  let approvalPolicy;
  let sandbox;
  let permissionPreset;
  let lastPresetSelection;
  for await (const item of lines) {
    if (item.partial !== undefined) {
      stats.torn_tail += 1;
      continue;
    }
    if (item.record === undefined) {
      stats.malformed_lines += 1;
      continue;
    }
    const { type, seq, time, data } = item.record;
    if (typeof time === 'number') lastTime = time;
    if (type === 'session') {
      header = item.record;
      continue;
    }
    if (type === 'request/context' && data) {
      if (data.model !== undefined) model = data.model;
      if (data.provider !== undefined) provider = data.provider;
    } else if (type === 'session/title' && typeof data?.title === 'string') {
      title = data.title;
    } else if (type === 'approval/policy' && data?.policy !== undefined) {
      approvalPolicy = data.policy;
    } else if (type === 'sandbox/mode' && data?.mode !== undefined) {
      sandbox = data.mode;
    } else if (type === 'permission/preset' && data?.preset !== undefined) {
      permissionPreset = data.preset;
    } else if (type === 'agent-preset/selected') {
      lastPresetSelection = data;
    } else if (type === 'turn/start') {
      stats.turns += 1;
    } else if (type === 'tool/call') {
      stats.tool_calls += 1;
    } else if (type === 'compaction/start') {
      stats.compactions += 1;
    } else if (type === 'user/message') {
      const sourceKind = data?.source?.kind;
      const cleaned = cleanUserText(messageText(data?.content));
      if (sourceKind !== 'user' || cleaned.length === 0) {
        if (sourceKind !== 'user') stats.injected_context_blocks += 1;
        continue;
      }
      messages.push({ role: 'user', time: toIso(time), text: cleaned, seq });
    } else if (type === 'assistant/message') {
      const raw = messageText(data?.message?.content).trim();
      if (raw.length > 0) messages.push({ role: 'assistant', time: toIso(time), text: raw, seq });
    }
  }
  if (!header || header.type !== 'session' || typeof header.id !== 'string') throw new Error('会话日志缺少 session 头');
  const sessionId = header.id;
  const seenSeqs = new Set();
  for (const [index, message] of messages.entries()) {
    let seq = message.seq;
    if (!Number.isInteger(seq)) seq = index + 1;
    while (seenSeqs.has(seq)) seq += 1;
    seenSeqs.add(seq);
    message.id = `${sessionId}#L${seq}`;
    delete message.seq;
  }
  for (const message of messages) {
    if (message.role === 'user') stats.user_messages += 1;
    else stats.assistant_messages += 1;
  }
  return {
    schema_version: '1.0',
    session_id: sessionId,
    title: title ?? null,
    log: { file, rel, bytes, ...format },
    format_version: header.version ?? null,
    started_at: toIso(header.createdAt),
    ended_at: toIso(lastTime),
    parent_session_id: header.parentSession ?? null,
    origin: header.origin ?? null,
    agent_preset: header.agentPreset ?? null,
    delegation_depth: header.delegationDepth ?? 0,
    is_seeded: header.isSeeded === true,
    is_subagent: isSubagentSession(header),
    cwd: header.cwd ?? null,
    provider: provider ?? null,
    model: model ?? null,
    approval_policy: approvalPolicy ?? null,
    sandbox: sandbox ?? null,
    permission_preset: permissionPreset ?? null,
    preset_selection: lastPresetSelection ?? null,
    messages,
    stats,
  };
}

function usage(code = EXIT.USAGE) {
  const text = `用法: node collect-dsh-sessions.mjs [--sessions-dir <dir>] [--out ./knowledge]
      [--since 7d|2026-12-01] [--until ...] [--cwd <prefix>] [--limit N]
      [--project <id>] [--project-map map.json] [--include-subagents]
      [--force] [--dry-run] [--json]`;
  process.stderr.write(`${text}\n`);
  process.exit(code);
}

/** 列出会话根下每个会话目录选定的日志文件。 */
async function discoverSessions(sessionsDir) {
  const files = await listFiles(sessionsDir, (p) => parseSessionFileName(basename(p)) !== undefined);
  const byDir = new Map();
  for (const file of files) {
    const dir = dirname(file);
    if (!byDir.has(dir)) byDir.set(dir, []);
    byDir.get(dir).push(file);
  }
  const out = [];
  for (const group of byDir.values()) {
    const picked = pickSessionFile(group);
    if (picked) out.push(picked);
  }
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2), SPEC);
  if (args.help) usage(EXIT.OK);
  // 没有跟值的 --out / --sessions-dir 会被解析成空串，resolve('') 会落到当前目录；按用法错误处理。
  for (const key of ['out', 'sessions-dir', 'project', 'project-map']) {
    if (args[key] !== undefined && String(args[key]).trim() === '') usage();
  }
  const out = resolve(args.out ?? './knowledge');
  const home = dshHome();
  const sessionsDir = resolve(args['sessions-dir'] ?? join(home, 'sessions'));
  const sessionsRoots = [sessionsDir];
  const since = parseSince(args.since);
  if (args.since && since === undefined) usage();
  const until = parseSince(args.until);
  if (args.until && until === undefined) usage();
  const limit = Number(args.limit ?? 0) || 0;
  const projectMap = args['project-map'] ? JSON.parse(await readFile(args['project-map'], 'utf8')) : {};
  const designer = { id: designerPseudonym(home), scheme: 'sha256(DSH_HOME + OS user) → d_xxxxxxxxxxxx；不含真实身份' };

  const statePath = join(out, '_state', 'collector.json');
  const state = (await readJsonIfExists(statePath)) ?? { version: 1, files: {} };
  const runId = compactTimestamp();
  const run = {
    run_id: runId,
    source: 'dsh',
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

  const candidates = await discoverSessions(sessionsDir);
  // 按修改时间倒序：配合 --limit 取最近的会话。
  const withStat = [];
  for (const { file, info } of candidates) {
    try {
      const s = await stat(file);
      withStat.push({ file, info, size: s.size, mtimeMs: s.mtimeMs });
    } catch (error) {
      run.warnings.push({ file, error: error.message });
    }
  }
  withStat.sort((a, b) => b.mtimeMs - a.mtimeMs);
  run.discovered_files = withStat.length;

  const collectedSessions = [];
  const includeSubagents = !!args['include-subagents'];
  for (const { file, info, size, mtimeMs } of withStat) {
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
      record = await parseSessionLog(readSessionLog(file, info), { rel: relative(sessionsDir, file), file, bytes: size, format: info });
    } catch (error) {
      run.warnings.push({ file, error: error.message });
      continue;
    }
    if (record.is_subagent && !includeSubagents) {
      run.excluded_subagents += 1;
      state.files[file] = { size, mtimeMs, sessionId: record.session_id, includeSubagents, status: 'subagent' };
      continue;
    }
    if (args.cwd && !isUnderCwd(record.cwd, args.cwd)) {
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
    const sessionsOut = join(out, '_inbox', 'sessions');
    await mkdirp(sessionsOut);
    for (const { record, file, size, mtimeMs } of selected) {
      await writeFileAtomic(join(sessionsOut, `${safeName(record.session_id)}.json`), `${JSON.stringify(record)}\n`);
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
        `采集完成 ${runId}：发现 ${run.discovered_files} 个会话文件，跳过未变化 ${run.skipped_unchanged}，`,
        `采集 ${run.collected}${limitedOut > 0 ? `（超出 --limit 未写入 ${limitedOut}）` : ''}，`,
        `排除子代理 ${run.excluded_subagents}、空会话 ${run.excluded_empty}、过滤条件 ${run.excluded_filters}${args['dry-run'] ? '（--dry-run，未写入）' : ''}。`,
      ].join('') + '\n',
    );
    for (const session of run.sessions.slice(0, 20)) {
      const label = session.title ?? '';
      process.stdout.write(`  - ${session.session_id.slice(0, 16)}  ${session.project_id.padEnd(24)} 用户 ${String(session.user_messages).padStart(3)} 条  ${session.started_at ?? ''}  ${label.slice(0, 40)}\n`);
    }
    if (run.sessions.length > 20) process.stdout.write(`  … 共 ${run.sessions.length} 个会话，详见 _inbox/runs/${runId}.json\n`);
    for (const warning of run.warnings) process.stdout.write(`  ! ${warning.file}: ${warning.error}\n`);
  }
  process.exit(run.warnings.length > 0 && run.collected === 0 ? EXIT.INVALID : EXIT.OK);
}

function summarize(record) {
  return {
    session_id: record.session_id,
    title: record.title,
    log: record.log.rel,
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
// 比较真实路径：经符号链接（例如 ~/.dsh/profiles/<profile>/node_modules/@local/... 链接到源码目录）
// 调用时，argv[1] 是链接路径，而 import.meta.url 已被 Node 解析成真实路径，直接比较会让脚本
// 静默退出（退出码 0、无产物）。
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
    process.stderr.write(`collect-dsh-sessions: ${error.stack ?? error}\n`);
    process.exit(EXIT.USAGE);
  });
}
