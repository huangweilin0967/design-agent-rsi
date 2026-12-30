/**
 * 采集脚本测试：rollout 解析、上下文剥离、子代理识别、匿名化、增量状态与 CLI 行为。
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { appendFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanUserText, isSubagentSource, messageText, parseRollout } from '../plugin/skills/knowledge-extraction/scripts/collect-codex-sessions.mjs';
import { parseArgs, parseSince, readJsonl } from '../plugin/skills/knowledge-extraction/scripts/lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, '..', 'plugin', 'skills', 'knowledge-extraction', 'scripts', 'collect-codex-sessions.mjs');
const root = mkdtempSync(join(tmpdir(), 'codex-collect-test-'));
after(() => rmSync(root, { recursive: true, force: true }));

/** 把 rollout 行数组写成 JSONL 文件。 */
function writeRollout(file, lines) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, lines.map((l) => `${JSON.stringify({ timestamp: l.timestamp ?? '2026-12-28T10:00:00.000Z', ...l })}\n`).join(''));
}

/** 一个典型的用户会话 rollout：含注入上下文、事件重复、工具调用与 turn_context。 */
function userSession({ id = '0a1b2c3d-4e5f-4678-9abc-def012345678', cwd = '/Users/me/proj-alpha', source = 'cli' } = {}) {
  return [
    { type: 'session_meta', timestamp: '2026-12-28T10:00:00.000Z', payload: { id, timestamp: '2026-12-28T10:00:00.000Z', cwd, originator: 'codex_cli_rs', cli_version: '0.63.0', instructions: 'be terse', source } },
    { timestamp: '2026-12-28T10:00:01.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '把待复核的圆点改成橙色 #F28C28，文字保留。' }, { type: 'input_text', text: '<environment_context>\n  <cwd>/Users/me/proj-alpha</cwd>\n</environment_context>' }] } },
    { timestamp: '2026-12-28T10:00:01.500Z', type: 'event_msg', payload: { type: 'user_message', message: '把待复核的圆点改成橙色 #F28C28，文字保留。', kind: 'plain' } },
    { timestamp: '2026-12-28T10:00:05.000Z', type: 'turn_context', payload: { cwd, model: 'gpt-5.1-codex', approval_policy: 'on-request', sandbox_policy: { type: 'workspace-write' } } },
    { timestamp: '2026-12-28T10:00:09.000Z', type: 'response_item', payload: { type: 'reasoning', summary: [{ type: 'summary_text', text: '编辑 tokens' }] } },
    { timestamp: '2026-12-28T10:00:10.000Z', type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: '{"command":["sed","-i","s/x/y/","tokens.css"]}', call_id: 'c1' } },
    { timestamp: '2026-12-28T10:00:11.000Z', type: 'response_item', payload: { type: 'function_call_output', call_id: 'c1', output: 'ok' } },
    { timestamp: '2026-12-28T10:00:12.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '已改好，深色主题没动。' }] } },
    { timestamp: '2026-12-28T10:01:00.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '好的，确认异常时切回告警色。' }] } },
    { timestamp: '2026-12-28T10:01:02.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '明白。' }] } },
    { timestamp: '2026-12-28T10:02:00.000Z', type: 'compacted', payload: { message: 'summary' } },
  ];
}

test('cleanUserText 剥离注入上下文，只保留用户真正说的话', () => {
  assert.equal(cleanUserText('<environment_context>\n<cwd>/x</cwd>\n</environment_context>'), '');
  assert.equal(cleanUserText('改一下按钮<user_instructions>\nAGENTS 内容\n</user_instructions>'), '改一下按钮');
  assert.equal(cleanUserText('# AGENTS.md instructions for /proj\n\n很长的说明\n<environment_context>…</environment_context>'), '');
  assert.equal(cleanUserText('先改标题\n# AGENTS.md instructions for /proj\n说明……'), '先改标题');
  assert.equal(cleanUserText('   '), '');
});

test('isSubagentSource 识别子代理线程来源', () => {
  assert.equal(isSubagentSource('cli'), false);
  assert.equal(isSubagentSource('subagent'), true);
  assert.equal(isSubagentSource({ subagent: { thread_id: 't1', depth: 1 } }), true);
  assert.equal(isSubagentSource(undefined), false);
});

test('messageText 兼容字符串与分段内容', () => {
  assert.equal(messageText({ content: 'x' }), 'x');
  assert.equal(messageText({ content: [{ type: 'input_text', text: 'a' }, { type: 'output_text', text: 'b' }, { type: 'image', image_url: 'x' }] }), 'a\nb');
  assert.equal(messageText({}), '');
});

test('parseRollout：去重事件、剔除注入、ID 绑定真实行号、统计工具调用', async () => {
  const lines = userSession();
  const file = join(root, 'rollout-parse.jsonl');
  writeRollout(file, lines);
  const record = await parseRollout(readJsonl(file), { rel: '2026/12/28/rollout-parse.jsonl', file, bytes: 0 });
  assert.equal(record.session_id, '0a1b2c3d-4e5f-4678-9abc-def012345678');
  assert.equal(record.is_subagent, false);
  assert.equal(record.cwd, '/Users/me/proj-alpha');
  assert.equal(record.model, 'gpt-5.1-codex');
  assert.equal(record.sandbox, 'workspace-write');
  assert.deepEqual(record.messages.map((m) => [m.role, m.text]), [
    ['user', '把待复核的圆点改成橙色 #F28C28，文字保留。'],
    ['assistant', '已改好，深色主题没动。'],
    ['user', '好的，确认异常时切回告警色。'],
    ['assistant', '明白。'],
  ]);
  // 事件流里的重复用户消息没有再计一次；消息 ID 指向 response_item 所在行。
  assert.deepEqual(record.messages.map((m) => m.id), [
    '0a1b2c3d-4e5f-4678-9abc-def012345678#L2',
    '0a1b2c3d-4e5f-4678-9abc-def012345678#L8',
    '0a1b2c3d-4e5f-4678-9abc-def012345678#L9',
    '0a1b2c3d-4e5f-4678-9abc-def012345678#L10',
  ]);
  assert.equal(record.stats.user_messages, 2);
  assert.equal(record.stats.assistant_messages, 2);
  assert.equal(record.stats.tool_calls, 1);
  assert.equal(record.stats.compactions, 1);
  assert.equal(record.stats.injected_context_blocks, 0);
});

test('parseRollout：子代理来源与纯注入会话', async () => {
  const file = join(root, 'rollout-sub.jsonl');
  writeRollout(file, [
    { type: 'session_meta', payload: { id: 'sub-1', cwd: '/p', source: { subagent: { thread_id: 't', depth: 1 } } } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '去检查 A 模块' }] } },
  ]);
  const record = await parseRollout(readJsonl(file), { file });
  assert.equal(record.is_subagent, true);
  assert.equal(record.stats.user_messages, 1);

  const emptyFile = join(root, 'rollout-empty.jsonl');
  writeRollout(emptyFile, [
    { type: 'session_meta', payload: { id: 'empty-1', cwd: '/p', source: 'cli' } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>…</environment_context>' }] } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '# AGENTS.md instructions for /p\n\n说明' }] } },
  ]);
  const empty = await parseRollout(readJsonl(emptyFile), { file: emptyFile });
  assert.equal(empty.stats.user_messages, 0);
  assert.equal(empty.stats.injected_context_blocks, 2);
});

test('parseRollout：没有 response_item 用户消息时，回退到事件流用户消息', async () => {
  const file = join(root, 'rollout-fallback.jsonl');
  writeRollout(file, [
    { type: 'session_meta', payload: { id: 'fb-1', cwd: '/p', source: 'vscode' } },
    { type: 'event_msg', payload: { type: 'user_message', message: '帮我看看布局', kind: 'plain' } },
  ]);
  const record = await parseRollout(readJsonl(file), { file });
  assert.equal(record.stats.user_messages, 1);
  assert.equal(record.messages[0].id, 'fb-1#L2');
});

test('parseArgs / parseSince 基础行为', () => {
  const args = parseArgs(['--since', '7d', '--limit=5', '--json', '--no-force', '--include-subagents', 'positional'], { json: { flag: true }, force: { flag: true }, 'include-subagents': { flag: true } });
  assert.deepEqual(args, { _: ['positional'], since: '7d', limit: '5', json: true, force: false, 'include-subagents': true });
  assert.equal(typeof parseSince('7d'), 'number');
  assert.equal(parseSince('2026-12-01'), Date.parse('2026-12-01'));
  assert.equal(parseSince('soon'), undefined);
});

test('CLI：采集、匿名化、排除子代理与空会话、增量状态、过滤、--dry-run', { timeout: 60_000 }, () => {
  const codexHome = join(root, 'codex-home');
  const sessions = join(codexHome, 'sessions', '2026', '12', '28');
  writeRollout(join(sessions, 'rollout-2026-12-28T10-00-00-aaaa.jsonl'), userSession());
  writeRollout(join(sessions, 'rollout-2026-12-28T09-00-00-bbbb.jsonl'), userSession({ id: 'bbbbbbbb-1111-2222-3333-444455556666', cwd: '/Users/me/proj-beta' }));
  writeRollout(join(sessions, 'rollout-2026-12-28T08-00-00-cccc.jsonl'), userSession({ id: 'cccccccc-0000-0000-0000-000000000000', source: 'subagent' }));
  writeRollout(join(sessions, 'rollout-2026-12-28T07-00-00-dddd.jsonl'), [
    { type: 'session_meta', payload: { id: 'dddddddd-0000-0000-0000-000000000000', cwd: '/Users/me/empty', source: 'cli' } },
  ]);
  writeRollout(join(codexHome, 'archived_sessions', 'rollout-2026-11-01T00-00-00-eeee.jsonl'), userSession({ id: 'eeeeeeee-7777-7777-7777-777777777777', cwd: '/Users/me/proj-old' }));
  const out = join(root, 'knowledge');

  const run = (...extra) => spawnSync(process.execPath, [script, '--sessions-dir', join(codexHome, 'sessions'), '--out', out, '--json', ...extra], { encoding: 'utf8', env: { ...process.env, CODEX_HOME: codexHome } });
  assert.equal(run('--help').status, 0);

  const first = run();
  assert.equal(first.status, 0, first.stderr);
  const report1 = JSON.parse(first.stdout);
  assert.equal(report1.collected, 3, '两个用户会话 + 一个归档会话');
  assert.equal(report1.excluded_subagents, 1);
  assert.equal(report1.excluded_empty, 1);
  assert.equal(report1.discovered_files, 5);
  const inbox = join(out, '_inbox', 'sessions');
  assert.deepEqual(readdirSync(inbox).sort(), ['0a1b2c3d-4e5f-4678-9abc-def012345678.json', 'bbbbbbbb-1111-2222-3333-444455556666.json', 'eeeeeeee-7777-7777-7777-777777777777.json']);
  const session = JSON.parse(readFileSync(join(inbox, '0a1b2c3d-4e5f-4678-9abc-def012345678.json'), 'utf8'));
  assert.equal(session.project_id, 'proj-alpha');
  assert.match(session.designer.id, /^d_[0-9a-f]{12}$/);
  assert.equal(session.messages[0].id.endsWith('#L2'), true);
  const beta = JSON.parse(readFileSync(join(inbox, 'bbbbbbbb-1111-2222-3333-444455556666.json'), 'utf8'));
  assert.equal(beta.designer.id, session.designer.id, '同一台机器的使用者化名稳定');
  assert.equal(beta.project_id, 'proj-beta');
  const manifest = readFileSync(join(out, '_inbox', 'manifest.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(manifest.length, 3);
  assert.ok(manifest.every((m) => m.run_id === report1.run_id));
  assert.deepEqual(readdirSync(join(out, '_inbox', 'runs')), [`${report1.run_id}.json`]);
  const state = JSON.parse(readFileSync(join(out, '_state', 'collector.json'), 'utf8'));
  assert.equal(Object.keys(state.files).length, 5);
  assert.equal(Object.values(state.files).filter((f) => f.status === 'collected').length, 3);
  assert.equal(Object.values(state.files).filter((f) => f.status === 'subagent').length, 1);

  // 第二次运行：没有变化就全部跳过，不再追加 manifest。
  const second = JSON.parse(run().stdout);
  assert.equal(second.collected, 0);
  assert.equal(second.skipped_unchanged, 5);
  assert.equal(readFileSync(join(out, '_inbox', 'manifest.jsonl'), 'utf8').trim().split('\n').length, 3);

  // 会话继续增长（追加一条消息）后会被重新采集，消息 ID 保持不变。
  appendFileSync(join(sessions, 'rollout-2026-12-28T10-00-00-aaaa.jsonl'), `${JSON.stringify({ timestamp: '2026-12-28T11:00:00.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '再补一句' }] } })}\n`);
  const third = JSON.parse(run().stdout);
  assert.equal(third.collected, 1);
  assert.equal(third.skipped_unchanged, 4);
  const grown = JSON.parse(readFileSync(join(inbox, '0a1b2c3d-4e5f-4678-9abc-def012345678.json'), 'utf8'));
  assert.equal(grown.stats.user_messages, 3);
  assert.deepEqual(grown.messages.slice(0, 4).map((m) => m.id), session.messages.map((m) => m.id));
  assert.equal(grown.messages[4].id, '0a1b2c3d-4e5f-4678-9abc-def012345678#L12');

  // 子代理开关改变后重新扫描被排除的会话。
  const withSubs = JSON.parse(run('--include-subagents').stdout);
  assert.equal(withSubs.collected, 1);
  assert.equal(withSubs.skipped_unchanged, 4);
  assert.ok(readFileSync(join(inbox, 'cccccccc-0000-0000-0000-000000000000.json'), 'utf8'));

  // 过滤：--cwd 与 --since；--dry-run 不写入。
  const cwdFiltered = JSON.parse(run('--force', '--cwd', '/Users/me/proj-beta').stdout);
  assert.equal(cwdFiltered.collected, 1);
  assert.equal(cwdFiltered.sessions[0].project_id, 'proj-beta');
  const future = JSON.parse(run('--force', '--since', '2999-01-01').stdout);
  assert.equal(future.collected, 0);
  assert.equal(future.excluded_filters, 5);
  const dryOut = join(root, 'dry');
  const dry = spawnSync(process.execPath, [script, '--sessions-dir', join(sessions, '..'), '--out', dryOut, '--dry-run'], { encoding: 'utf8', env: { ...process.env, CODEX_HOME: join(root, 'nope') } });
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /--dry-run/);
  assert.throws(() => readdirSync(dryOut), /ENOENT/);

  // --project 与 --project-map 决定 project_id；--json 输出完整报告。
  const forced = JSON.parse(run('--force', '--project', 'P-1', '--limit', '2').stdout);
  assert.ok(forced.sessions.every((s) => s.project_id === 'P-1'));
  assert.equal(forced.sessions.length, 2);
  assert.equal(forced.excluded_limit, 1);
  const mapFile = join(root, 'map.json');
  writeFileSync(mapFile, JSON.stringify({ '/Users/me/proj-alpha': 'alpha-proj' }));
  const mapped = JSON.parse(run('--force', '--project-map', mapFile).stdout);
  assert.equal(mapped.sessions.find((s) => s.cwd === '/Users/me/proj-alpha').project_id, 'alpha-proj');
  assert.equal(mapped.sessions.find((s) => s.cwd === '/Users/me/proj-beta').project_id, 'proj-beta');
});
