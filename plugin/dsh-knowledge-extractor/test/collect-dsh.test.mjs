/**
 * DSH 采集器与 DSH 定位前缀的测试（node --test，零第三方依赖）。
 *
 *   npm test   = node --test test/*.test.mjs
 *
 * 合成会话按真实格式写盘：<cwd 目录>/session-<id>/session.v4.jsonl.zstd，每批一个 zstd 帧。
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { zstdCompressSync, zstdDecompressSync } from 'node:zlib';
import {
  dshHome,
  cleanUserText,
  isSubagentSession,
  isUnderCwd,
  messageText,
  parseSessionFileName,
  parseSessionLog,
  pickSessionFile,
  readSessionLog,
  splitZstdFrames,
} from '../skills/knowledge-extraction/scripts/collect-dsh-sessions.mjs';
import { LOCATOR_RE, parseLocator } from '../skills/knowledge-extraction/scripts/validate-knowledge.mjs';
import { EXIT } from '../skills/knowledge-extraction/scripts/lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const scripts = resolve(here, '..', 'skills', 'knowledge-extraction', 'scripts');
const collect = join(scripts, 'collect-dsh-sessions.mjs');
const validate = join(scripts, 'validate-knowledge.mjs');

// 自包含的合成会话定义（cwd + 对话轮次），不再依赖外部测试案例。
const CASE = {
  cwd: '/Users/me/proj-alpha',
  turns: [
    { role: 'user', text: '把登录页主按钮改成品牌蓝，圆角 8px' },
    { role: 'assistant', text: '好的，已改为品牌蓝 #1677FF、圆角 8px' },
    { role: 'user', text: '再确认一下导航栏间距用 16px' },
    { role: 'assistant', text: '导航栏间距按 16px 处理' },
  ],
};

let root;
before(() => {
  root = mkdtempSync(join(process.env.TMPDIR ?? '/tmp', 'dsh-collect-test-'));
});
after(() => {
  rmSync(root, { recursive: true, force: true });
});

// ---- 合成 DSH 会话 ------------------------------------------------------------------

/** 按真实 v4 日志的形状生成事件行：元数据、注入的 user 角色消息、用户/助手消息、工具调用、压缩。 */
function buildLines({ id, cwd, createdAt = Date.parse('2026-12-20T10:00:00Z'), delegationDepth = 0, origin, parentSession, agentPreset = 'standard', turns, title = '标题' }) {
  const lines = [];
  let seq = 0;
  const time = (n) => createdAt + n * 1000;
  const userMessage = (kind, text, t) => ({ type: 'user/message', seq: seq++, time: time(t), data: { content: [{ type: 'text', text }], source: { kind, ...(kind === 'user' ? { rpcId: `rpc-${seq}`, clientTimeZone: 'Asia/Shanghai' } : {}) }, role: 'user', id: `msg-${seq}` } });
  lines.push({ type: 'session', version: 4, id, createdAt, cwd, isSeeded: false, delegationDepth, ...(agentPreset ? { agentPreset } : {}), ...(origin ? { origin } : {}), ...(parentSession ? { parentSession } : {}) });
  lines.push({ type: 'permission/preset', seq: seq++, time: time(0), data: { preset: 'danger-full-access' } });
  lines.push({ type: 'approval/policy', seq: seq++, time: time(0), data: { policy: 'never' } });
  lines.push({ type: 'sandbox/mode', seq: seq++, time: time(0), data: { mode: 'danger-full-access' } });
  lines.push({ type: 'turn/start', seq: seq++, time: time(1), data: { turn: 1 } });
  lines.push({ type: 'request/context', seq: seq++, time: time(1), data: { provider: 'huawei', model: 'baidu/glm-5.4', contextWindow: 1048576 } });
  lines.push(userMessage('runtime-context', 'Current runtime context. This snapshot supersedes earlier runtime-context snapshots.', 1));
  lines.push(userMessage('skill-catalog', '<system-reminder>\nA skill is a reusable set of task-specific instructions.\n</system-reminder>', 1));
  turns.forEach((turn, index) => {
    if (turn.role === 'user') {
      lines.push(userMessage('time-context', 'Time sampled while preparing turn 1, step 1: 2026-12-20T10:00:00+08:00[Asia/Shanghai]', 2 + index * 2));
      lines.push(userMessage('user', turn.text, 2 + index * 2));
    } else {
      lines.push({ type: 'assistant/message', seq: seq++, time: time(3 + index * 2), data: { turn: 1, step: index + 1, message: { role: 'assistant', content: [{ type: 'reasoning', text: '（推理不进 inbox）' }, { type: 'text', text: turn.text }, { type: 'tool-call', id: 'call-1', name: 'bash', arguments: '{}' }], source: { kind: 'model', provider: 'huawei', model: 'baidu/glm-5.4' } } } });
      lines.push({ type: 'tool/call', seq: seq++, time: time(3 + index * 2), data: { turn: 1, step: index + 1, callId: 'call-1', name: 'bash', arguments: '{}' } });
      if (index === 1) {
        lines.push({ type: 'compaction/start', seq: seq++, time: time(4 + index * 2), data: {} });
        lines.push({ type: 'compaction/summary', seq: seq++, time: time(4 + index * 2), data: { summary: '…' } });
      }
    }
  });
  lines.push({ type: 'session/title', seq: seq++, time: time(90), data: { title, messageSeqs: [], source: { kind: 'fallback' } } });
  lines.push({ type: 'turn/end', seq: seq++, time: time(91), data: { turn: 1, reason: { kind: 'completed' } } });
  return lines;
}

/** 写一个会话目录；默认每批一个 zstd 帧（与 DSH 持久化一致），compression: 'none' 写明文。 */
function writeSession(homeDir, { id, cwd, lines, compression = 'zstd', version = 4, torn = false }) {
  const dir = join(homeDir, 'sessions', `--${cwd.replace(/[^A-Za-z0-9.-]+/g, '-')}--`, id);
  mkdirSync(dir, { recursive: true });
  const name = `session${version ? `.v${version}` : ''}.jsonl${compression === 'zstd' ? '.zstd' : ''}`;
  const file = join(dir, name);
  if (compression === 'zstd') {
    const frames = lines.map((l) => zstdCompressSync(Buffer.from(`${JSON.stringify(l)}\n`)));
    if (torn) frames.push(zstdCompressSync(Buffer.from('{"type":"turn/start"')).subarray(0, 6));
    writeFileSync(file, Buffer.concat(frames));
  } else {
    writeFileSync(file, `${lines.map((l) => `${JSON.stringify(l)}\n`).join('')}${torn ? '{"type":"turn/st' : ''}`);
  }
  return file;
}

const inboxFile = (out, id) => join(out, '_inbox', 'sessions', `${id.replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
const run = (script, args, env) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { ...process.env, DSH_HOME: root, ...env } });
const json = (result) => JSON.parse(result.stdout);

// ---- 纯函数 --------------------------------------------------------------------------

test('splitZstdFrames：切分逐批追加的帧，识别撕裂尾部，解压后逐行还原', () => {
  const lines = buildLines({ id: 'session-frames', cwd: '/Users/me/p', turns: [{ role: 'user', text: '你好' }, { role: 'assistant', text: '你好！' }] });
  const frames = lines.map((l) => zstdCompressSync(Buffer.from(`${JSON.stringify(l)}\n`)));
  const whole = Buffer.concat(frames);
  const { frames: split, partial } = splitZstdFrames(whole);
  assert.equal(split.length, lines.length);
  assert.equal(partial, null);
  assert.deepEqual(split.map((f) => zlibLine(f)), lines.map((l) => JSON.stringify(l)));
  // 整体一次解压只会得到第一帧（这正是要切帧的原因）。
  assert.equal(zstdDecompressSync(whole).toString().trim().split('\n').length, 1);
  // 撕裂尾部：最后一帧只写了一半 → 前面完整帧全部切出，partial 指向尾部。
  const torn = Buffer.concat([...frames.slice(0, -1), frames.at(-1).subarray(0, 5)]);
  const r = splitZstdFrames(torn);
  assert.equal(r.frames.length, lines.length - 1);
  assert.equal(typeof r.partial, 'number');
  // 跨帧魔数误判：压缩数据里恰好出现魔数字节也不会被当成新帧（按帧头解析块边界）。
  const ok = splitZstdFrames(Buffer.concat([zstdCompressSync(Buffer.from('28b52ffd'.repeat(50))), ...frames]));
  assert.equal(ok.frames.length, lines.length + 1);
  assert.throws(() => splitZstdFrames(Buffer.from('not-zstd-data')), /魔数/);
});

function zlibLine(frame) {
  return zstdDecompressSync(frame).toString('utf8').trim();
}

test('parseSessionFileName / pickSessionFile：版本最高者胜，同版本取压缩版', () => {
  assert.deepEqual(parseSessionFileName('session.v4.jsonl.zstd'), { version: 4, compression: 'zstd' });
  assert.deepEqual(parseSessionFileName('session.v3.jsonl'), { version: 3, compression: 'none' });
  assert.deepEqual(parseSessionFileName('session.jsonl'), { version: 0, compression: 'none' });
  assert.equal(parseSessionFileName('session.lock'), undefined);
  assert.equal(parseSessionFileName('events.jsonl'), undefined);
  const dir = '/x/--cwd--/session-1';
  assert.equal(pickSessionFile([`${dir}/session.v3.jsonl.zstd`, `${dir}/session.v4.jsonl.zstd`, `${dir}/session.v2.jsonl`]).file, `${dir}/session.v4.jsonl.zstd`);
  assert.equal(pickSessionFile([`${dir}/session.v4.jsonl`, `${dir}/session.v4.jsonl.zstd`]).file, `${dir}/session.v4.jsonl.zstd`);
  assert.equal(pickSessionFile([`${dir}/session.lock`]), undefined);
});

test('isSubagentSession：delegationDepth > 0、origin subagent 或带 parentSession 都是子代理/分叉会话', () => {
  assert.equal(isSubagentSession({ delegationDepth: 0 }), false);
  assert.equal(isSubagentSession({ delegationDepth: 1 }), true);
  assert.equal(isSubagentSession({ origin: 'subagent' }), true);
  assert.equal(isSubagentSession({ parentSession: 'session-parent' }), true);
  assert.equal(isSubagentSession({}), false);
});

test('isUnderCwd：--cwd 按路径段匹配，/a/proj 不命中 /a/proj-2，也不命中 /a/proj 的兄弟目录', () => {
  assert.equal(isUnderCwd('/Users/me/proj-alpha', '/Users/me/proj-alpha'), true);
  assert.equal(isUnderCwd('/Users/me/proj-alpha/packages/web', '/Users/me/proj-alpha'), true);
  assert.equal(isUnderCwd('/Users/me/proj-alpha', '/Users/me'), true);
  assert.equal(isUnderCwd('/Users/me/proj-alpha', '/Users/me/'), true, '过滤目录带尾斜杠也一样');
  assert.equal(isUnderCwd('/Users/me/proj-alpha', '/Users/me/proj'), false, '裸 startsWith 会误命中');
  assert.equal(isUnderCwd('/Users/me/proj-alpha', '/Users/me/proj-alph'), false);
  assert.equal(isUnderCwd('/Users/me/proj-alpha', '/Users/other'), false);
  assert.equal(isUnderCwd('/', '/'), true);
  assert.equal(isUnderCwd(undefined, '/Users/me'), false);
  assert.equal(isUnderCwd('', '/Users/me'), false);
});

test('messageText / cleanUserText：只取 text 块；嵌入的注入块被剥离', () => {
  assert.equal(messageText([{ type: 'reasoning', text: 'r' }, { type: 'text', text: 'a' }, { type: 'tool-call' }, { type: 'text', text: 'b' }]), 'a\nb');
  assert.equal(messageText('plain'), 'plain');
  assert.equal(messageText(undefined), '');
  // 块后的换行一并去掉。
  assert.equal(cleanUserText('x <environment_context>\n  <cwd>/a</cwd>\n</environment_context>\ny'), 'x y');
  assert.equal(cleanUserText('<system-reminder>\ncat\n</system-reminder>\n'), '');
  assert.equal(cleanUserText('正文\n# AGENTS.md instructions\n更多注入'), '正文');
});

test('parseSessionLog：只留真实用户输入与助手正文，ID 为 <会话 id>#L<seq>，统计正确', async () => {
  const lines = buildLines({ id: 'session-parse', cwd: '/Users/me/proj', turns: [{ role: 'user', text: 'Q1' }, { role: 'assistant', text: 'A1' }, { role: 'user', text: 'Q2' }, { role: 'assistant', text: 'A2' }, { role: 'assistant', text: '' }] });
  const record = await parseSessionLog(lines.map((l) => ({ line: 1, record: l })), { file: '/f', rel: 'r', bytes: 1, format: { version: 4, compression: 'zstd' } });
  assert.deepEqual(record.messages.map((m) => [m.role, m.text]), [['user', 'Q1'], ['assistant', 'A1'], ['user', 'Q2'], ['assistant', 'A2']]);
  const userSeqs = lines.filter((l) => l.type === 'user/message' && l.data.source.kind === 'user').map((l) => l.seq);
  assert.deepEqual(record.messages.filter((m) => m.role === 'user').map((m) => m.id), userSeqs.map((s) => `session-parse#L${s}`));
  assert.equal(record.stats.user_messages, 2);
  assert.equal(record.stats.assistant_messages, 2);
  assert.equal(record.stats.tool_calls, 3); // 每个助手轮次一次 tool/call（含正文为空那轮）
  assert.equal(record.stats.compactions, 1);
  assert.equal(record.stats.injected_context_blocks, 4); // runtime-context、skill-catalog、time-context ×2
  assert.equal(record.model, 'baidu/glm-5.4');
  assert.equal(record.provider, 'huawei');
  assert.equal(record.title, '标题');
  assert.equal(record.approval_policy, 'never');
  assert.equal(record.sandbox, 'danger-full-access');
  assert.equal(record.is_subagent, false);
  assert.equal(record.log.compression, 'zstd');
  assert.equal(record.format_version, 4);
  await assert.rejects(parseSessionLog([{ line: 1, record: { type: 'turn/start', seq: 0 } }]), /缺少 session 头/);
});

test('readSessionLog：zstd 多帧与明文两种文件都能逐行读出；撕裂尾部被标记而不是解析失败', async () => {
  const lines = buildLines({ id: 'session-read', cwd: '/Users/me/r', turns: [{ role: 'user', text: 'q' }] });
  const z = writeSession(root, { id: 'session-read', cwd: '/Users/me/r', lines, torn: true });
  const info = parseSessionFileName('session.v4.jsonl.zstd');
  const items = [];
  for await (const item of readSessionLog(z, info)) items.push(item);
  assert.equal(items.filter((i) => i.record).length, lines.length);
  assert.equal(items.filter((i) => i.partial !== undefined).length, 1);
  assert.equal(items.filter((i) => i.error).length, 0);
  const plain = writeSession(root, { id: 'session-read', cwd: '/Users/me/r2', lines, compression: 'none', version: 0, torn: true });
  const raw = [];
  for await (const item of readSessionLog(plain, parseSessionFileName('session.jsonl'))) raw.push(item);
  assert.equal(raw.filter((i) => i.record).length, lines.length);
  assert.equal(raw.filter((i) => i.partial).length, 1);
});

test('dshHome：优先 $DSH_HOME，否则 ~/.dsh', () => {
  assert.equal(dshHome(), resolve(process.env.DSH_HOME ?? join(homedir(), '.dsh')));
});

test('parseLocator：解析 dsh-session 定位；非本格式返回 undefined', () => {
  assert.deepEqual(parseLocator('dsh-session:session-abc_1#L12'), { source: 'dsh-session', sessionId: 'session-abc_1', line: 12 });
  assert.equal(LOCATOR_RE.test('dsh-session:abc#L'), false);
  assert.equal(parseLocator('file:src/a.ts#L1'), undefined);
  assert.equal(parseLocator(undefined), undefined);
});

// ---- CLI：发现、过滤、增量、稳定 ID ---------------------------------------------------

function fixtureHome({ withExtras = true } = {}) {
  const homeDir = join(root, `home-${Math.random().toString(36).slice(2)}`);
  const t01Id = 'session-local-a';
  const cwd = CASE.cwd;
  const files = { t01: writeSession(homeDir, { id: t01Id, cwd, lines: buildLines({ id: t01Id, cwd, turns: CASE.turns, title: '本地合成会话' }) }) };
  if (withExtras) {
    const childId = 'session-local-child';
    const childTurns = [{ role: 'user', text: '子任务：查一下' }, { role: 'assistant', text: '好的' }];
    files.child = writeSession(homeDir, { id: childId, cwd, lines: buildLines({ id: childId, cwd, turns: childTurns, delegationDepth: 1, origin: 'subagent', parentSession: t01Id, agentPreset: 'knowledge-extractor' }) });
    const emptyId = 'session-local-empty';
    files.empty = writeSession(homeDir, { id: emptyId, cwd, lines: buildLines({ id: emptyId, cwd, turns: [{ role: 'assistant', text: '只有助手' }] }) });
    const rawId = 'session-local-raw';
    const rawTurns = [{ role: 'user', text: '明文模式的会话' }, { role: 'assistant', text: '收到' }];
    files.raw = writeSession(homeDir, { id: rawId, cwd: '/Users/me/proj-raw', lines: buildLines({ id: rawId, cwd: '/Users/me/proj-raw', turns: rawTurns, title: 'raw' }), compression: 'none', version: 4 });
  }
  return { homeDir, t01Id, cwd, files };
}

test('CLI：发现 → 排除子代理与空会话 → 采集；消息 ID 稳定；zstd 与明文都支持', () => {
  const { homeDir, t01Id, files } = fixtureHome();
  const out = join(root, 'knowledge');
  const first = json(run(collect, ['--sessions-dir', join(homeDir, 'sessions'), '--out', out, '--json']));
  assert.equal(first.source, 'dsh');
  assert.equal(first.discovered_files, 4);
  assert.equal(first.collected, 2, '本地会话 + 明文会话');
  assert.equal(first.excluded_subagents, 1);
  assert.equal(first.excluded_empty, 1);
  assert.equal(first.warnings.length, 0);
  const session = JSON.parse(readFileSync(inboxFile(out, t01Id), 'utf8'));
  assert.deepEqual(session.messages.map((m) => m.role), CASE.turns.map((t) => t.role));
  assert.deepEqual(session.messages.map((m) => m.text), CASE.turns.map((t) => t.text));
  assert.match(session.messages[0].id, /^[A-Za-z0-9._-]+#L\d+$/);
  assert.equal(session.title, '本地合成会话');
  assert.equal(session.project_id, 'proj-alpha');
  assert.match(session.designer.id, /^d_[0-9a-f]{12}$/);
  assert.equal(session.stats.injected_context_blocks, CASE.turns.filter((t) => t.role === 'user').length + 2);
  assert.equal(session.stats.compactions, 1);
  assert.equal(existsSync(inboxFile(out, 'session-local-child')), false);
  assert.equal(existsSync(inboxFile(out, 'session-local-empty')), false);
  const raw = JSON.parse(readFileSync(inboxFile(out, 'session-local-raw'), 'utf8'));
  assert.equal(raw.messages[0].text, '明文模式的会话');
  assert.equal(readFileSync(join(out, '_inbox', 'manifest.jsonl'), 'utf8').trim().split('\n').length, 2);
  assert.ok(existsSync(join(out, '_state', 'collector.json')));

  // 第二次：文件未变 → 全部跳过（含上次被排除的子代理与空会话，开关关闭时不重扫），不写新记录。
  const second = json(run(collect, ['--sessions-dir', join(homeDir, 'sessions'), '--out', out, '--json']));
  assert.equal(second.skipped_unchanged, 4);
  assert.equal(second.collected, 0);
  assert.equal(readFileSync(join(out, '_inbox', 'manifest.jsonl'), 'utf8').trim().split('\n').length, 2);
  // --include-subagents 打开后只重扫上次被排除的子代理会话并采集；已采集与空会话仍未变化，照旧跳过。
  const third = json(run(collect, ['--sessions-dir', join(homeDir, 'sessions'), '--out', out, '--include-subagents', '--json']));
  assert.equal(third.skipped_unchanged, 3);
  assert.equal(third.collected, 1);
  assert.equal(third.scanned_files, 1);
  const child = JSON.parse(readFileSync(inboxFile(out, 'session-local-child'), 'utf8'));
  assert.equal(child.is_subagent, true);
  assert.equal(child.parent_session_id, t01Id);
  assert.equal(child.agent_preset, 'knowledge-extractor');

  // 会话追加一批（新用户消息）→ 大小变化 → 只重采该文件，旧消息 ID 不变。
  const before = session.messages.map((m) => m.id);
  const lines = buildLines({ id: t01Id, cwd: session.cwd, turns: [...CASE.turns, { role: 'user', text: '后来补的一句' }] });
  // 只追加新增的用户消息那一批（真实日志是追加），这里直接追加一个独立的完整帧。
  appendFileSync(files.t01, zstdCompressSync(Buffer.from(`${JSON.stringify(lines.at(-3))}\n`)));
  const fourth = json(run(collect, ['--sessions-dir', join(homeDir, 'sessions'), '--out', out, '--json']));
  assert.equal(fourth.scanned_files, 1);
  const after = JSON.parse(readFileSync(inboxFile(out, t01Id), 'utf8')).messages.map((m) => m.id);
  assert.deepEqual(after.slice(0, before.length), before);
  assert.equal(after.length, before.length + 1);
});

test('CLI：--dry-run 不写任何文件；--since/--cwd/--limit 过滤正确；参数错误退出码 2', () => {
  const { homeDir, files, cwd } = fixtureHome();
  const dry = join(root, 'dry-out');
  const dryRun = json(run(collect, ['--sessions-dir', join(homeDir, 'sessions'), '--out', dry, '--dry-run', '--json']));
  assert.equal(dryRun.collected, 2);
  assert.equal(existsSync(dry), false);
  // 时间过滤按文件 mtime。
  const old = new Date('2026-12-20T00:00:00Z');
  for (const f of Object.values(files)) utimesSync(f, old, old);
  const fresh = join(root, 'k-since');
  assert.equal(json(run(collect, ['--sessions-dir', join(homeDir, 'sessions'), '--out', fresh, '--since', '7d', '--json'])).collected, 0);
  assert.equal(json(run(collect, ['--sessions-dir', join(homeDir, 'sessions'), '--out', join(root, 'k-until'), '--until', '2026-12-21', '--json'])).collected, 2);
  assert.equal(json(run(collect, ['--sessions-dir', join(homeDir, 'sessions'), '--out', join(root, 'k-cwd'), '--cwd', cwd, '--json'])).collected, 1);
  // --cwd 是路径前缀但按段匹配：/Users/me/proj 不能同时命中 proj-alpha 与 proj-raw；上一级目录 /Users/me 两者都命中。
  assert.equal(json(run(collect, ['--sessions-dir', join(homeDir, 'sessions'), '--out', join(root, 'k-cwd-seg'), '--cwd', '/Users/me/proj', '--json'])).collected, 0);
  assert.equal(json(run(collect, ['--sessions-dir', join(homeDir, 'sessions'), '--out', join(root, 'k-cwd-parent'), '--cwd', '/Users/me', '--json'])).collected, 2);
  const limited = json(run(collect, ['--sessions-dir', join(homeDir, 'sessions'), '--out', join(root, 'k-limit'), '--limit', '1', '--json']));
  assert.equal(limited.collected, 1);
  assert.equal(limited.excluded_limit, 1);
  const bad = run(collect, ['--sessions-dir', join(homeDir, 'sessions'), '--out', join(root, 'k-bad'), '--since', 'not-a-date', '--json']);
  assert.equal(bad.status, EXIT.USAGE);
  const custom = json(run(collect, ['--sessions-dir', join(homeDir, 'sessions'), '--out', join(root, 'k-project'), '--project', 'my-project', '--json']));
  assert.ok(custom.sessions.every((s) => s.project_id === 'my-project'));
});

test('CLI：没有跟值的 --out / --sessions-dir 按用法错误退出，绝不写到当前目录', () => {
  const cwd = join(root, 'empty-arg-cwd');
  mkdirSync(cwd, { recursive: true });
  const r = spawnSync(process.execPath, [collect, '--sessions-dir', '--out', '--json'], { encoding: 'utf8', cwd, env: { ...process.env, DSH_HOME: root } });
  assert.equal(r.status, EXIT.USAGE);
  assert.match(r.stderr, /用法/);
  assert.deepEqual(readdirSync(cwd), [], '当前目录不应出现 _inbox/_state');
  const r2 = spawnSync(process.execPath, [collect, '--sessions-dir', join(root, 'no-sessions'), '--out', '--json'], { encoding: 'utf8', cwd, env: { ...process.env, DSH_HOME: root } });
  assert.equal(r2.status, EXIT.USAGE);
  assert.deepEqual(readdirSync(cwd), []);
});

test('校验器：dsh-session 定位反查到错误消息或 excerpt 不符时给出警告/错误', () => {
  const { homeDir, t01Id } = fixtureHome({ withExtras: false });
  const out = join(root, 'locator');
  run(collect, ['--sessions-dir', join(homeDir, 'sessions'), '--out', out, '--json']);
  const session = JSON.parse(readFileSync(inboxFile(out, t01Id), 'utf8'));
  const staging = join(out, '_staging', 'bad');
  mkdirSync(staging, { recursive: true });
  const first = session.messages[0];
  // 构造一个结构合法、但证据定位错误 / excerpt 不符的文章，验证定位反查。
  const article = {
    schema_version: '2.0',
    example: false,
    id: 'A-tmp-local',
    revision: 1,
    title: '本地合成文章',
    category: '设计规范',
    subcategory: '组件规范',
    scope: { level: 'project', project_id: 'proj-alpha', version: 'unknown', context: '产品 · 页面' },
    status: '候选',
    overview: '合成概述',
    scenario: '合成场景',
    rule_ids: [],
    evidence: [
      { id: 'S01', kind: '对话', locator: `dsh-session:${first.id}`, excerpt: '这段原文里绝对没有的文字' },
      { id: 'S02', kind: '对话', locator: `dsh-session:${t01Id}#L999999`, excerpt: '不存在' },
    ],
    gaps: [],
  };
  writeFileSync(join(staging, 'articles.jsonl'), `${JSON.stringify(article)}\n`);
  writeFileSync(join(staging, 'rules.jsonl'), '');
  writeFileSync(join(staging, 'changes.jsonl'), '');
  const lenient = JSON.parse(run(validate, ['--staging', staging, '--inbox', out, '--json']).stdout);
  assert.ok(lenient.warnings.some((w) => /没有 999999 对应的消息/.test(w.message)));
  assert.ok(lenient.warnings.some((w) => /未出现在/.test(w.message)));
  const strict = run(validate, ['--staging', staging, '--inbox', out, '--strict-locators', '--json']);
  assert.equal(strict.status, EXIT.INVALID);
  assert.ok(JSON.parse(strict.stdout).errors.some((e) => /999999/.test(e.message)));
});
