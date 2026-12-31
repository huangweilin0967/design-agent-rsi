/**
 * OpenCode v2 采集器测试：SQLite 读取、消息过滤（synthetic / system / tool / reasoning 剔除）、seq 作为稳定 ID、
 * 子代理 / 归档 / 空会话排除、增量状态、过滤、--dry-run，以及校验器对 opencode-session: 定位的反查。
 * 需要 node:sqlite（Node ≥ 22.5）或本机 sqlite3 命令；都没有时跳过需要写库的用例。
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assistantText, opencodeDataDir, parseSession, userText } from '../plugin/skills/knowledge-extraction/scripts/collect-opencode-sessions.mjs';
import { createDatabase, openDatabaseSync, tableExists } from '../plugin/skills/knowledge-extraction/scripts/opencode-db.mjs';
import { crossCheck, locatorCheck, locatorScheme, parseLocator } from '../plugin/skills/knowledge-extraction/scripts/validate-knowledge.mjs';
import { EXIT, readJsonlRecordsSync } from '../plugin/skills/knowledge-extraction/scripts/lib.mjs';
import { FIXTURE_SCHEMA, writeOpencodeDb } from '../testcases/opencode-fixture.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const script = join(here, '..', 'plugin', 'skills', 'knowledge-extraction', 'scripts', 'collect-opencode-sessions.mjs');
const root = mkdtempSync(join(tmpdir(), 'opencode-collect-test-'));
after(() => rmSync(root, { recursive: true, force: true }));

/** 本机能否写 SQLite（node:sqlite 或 sqlite3 CLI）。 */
const sqliteAvailable = (() => {
  const path = join(root, 'probe.db');
  try {
    const db = createDatabase(path);
    db.exec(FIXTURE_SCHEMA);
    const ok = tableExists(db, 'session_v2');
    db.close();
    return ok;
  } catch {
    return false;
  }
})();
const skip = sqliteAvailable ? false : '需要 node:sqlite（Node ≥ 22.5）或 sqlite3 命令';

const SID = {
  alpha: '0a1b2c3d-4e5f-4678-9abc-def012345678',
  beta: 'bbbbbbbb-1111-2222-3333-444455556666',
  child: 'cccccccc-0000-0000-0000-000000000000',
  archived: 'dddddddd-0000-0000-0000-000000000000',
  empty: 'eeeeeeee-7777-7777-7777-777777777777',
  old: 'ffffffff-8888-8888-8888-888888888888',
};
const turns = (n) => Array.from({ length: n }, (_, i) => (i % 2 === 0 ? { role: 'user', text: `第 ${i + 1} 句用户话 ${SID.alpha.slice(0, 4)}` } : { role: 'assistant', text: `第 ${i + 1} 句助手话` }));

test('userText / assistantText：只取真实文字，剥离注入块，忽略 reasoning / tool', () => {
  assert.equal(userText({ text: '改一下按钮<system-reminder>提示</system-reminder>' }), '改一下按钮');
  assert.equal(userText({ text: '<environment_context>\n<cwd>/x</cwd>\n</environment_context>' }), '');
  assert.equal(userText({ text: '   ' }), '');
  assert.equal(userText({}), '');
  assert.equal(userText({ files: [{ data: 'iVBORw0KGgo' }] }), '', '附件不带文字');
  assert.equal(assistantText({ content: [{ type: 'reasoning', text: '思考' }, { type: 'tool', tool: 'bash' }, { type: 'text', text: '回复一' }, { type: 'text', text: '回复二' }] }), '回复一\n回复二');
  assert.equal(assistantText({ content: [{ type: 'tool' }] }), '');
  assert.equal(assistantText({}), '');
});

test('parseSession：消息 ID 用 seq，系统消息与片段不进入 messages，统计正确', () => {
  const data = (o) => JSON.stringify(o);
  const rows = [
    { type: 'system', seq: 4, time_created: 1, data: data({ text: '<environment_context>…' }) },
    { type: 'user', seq: 11, time_created: 2, data: data({ text: '待复核的圆点改成橙色 #F28C28，文字保留。', files: [{ data: 'iVBOR' }] }) },
    { type: 'assistant', seq: 12, time_created: 3, data: data({ model: { id: 'm', providerID: 'p' }, content: [{ type: 'reasoning', text: '…' }, { type: 'tool', tool: 'shell' }, { type: 'text', text: '已改好。' }] }) },
    { type: 'synthetic', seq: 20, time_created: 4, data: data({ text: '<background-result kind="subagent">子代理回执</background-result>' }) },
    { type: 'assistant', seq: 25, time_created: 5, data: data({ content: [{ type: 'tool', tool: 'read' }] }) },
    { type: 'user', seq: 30, time_created: 6, data: data({ text: '   ' }) },
    { type: 'compaction', seq: 35, time_created: 7, data: data({ status: 'complete', summary: '…' }) },
    { type: 'idle', seq: 40, time_created: 8, data: data({ outcome: 'idle' }) },
    { type: 'user', seq: 50, time_created: 9, data: 'not json' },
    { type: 'user', seq: 55, time_created: 10, data: data({ text: '确认异常时切回告警色。' }) },
    { type: 'assistant', seq: 60, time_created: 11, data: data({ model: { id: 'm2', providerID: 'p2', variant: 'high' }, content: [{ type: 'text', text: '明白。' }] }) },
  ];
  const record = parseSession({ id: SID.alpha, parent_id: null, directory: '/Users/me/proj-alpha', title: '用色', agent: 'build', model: null, time_created: 1000, time_updated: 2000, time_archived: null }, rows);
  assert.equal(record.session_id, SID.alpha);
  assert.equal(record.is_subagent, false);
  assert.equal(record.cwd, '/Users/me/proj-alpha');
  assert.equal(record.model, 'p2/m2#high', '会话没有 model 列时退回最后一条助手消息的模型');
  assert.equal(record.source.title, '用色');
  assert.deepEqual(record.messages.map((m) => [m.id.slice(-4), m.role, m.text]), [
    ['#L11', 'user', '待复核的圆点改成橙色 #F28C28，文字保留。'],
    ['#L12', 'assistant', '已改好。'],
    ['#L55', 'user', '确认异常时切回告警色。'],
    ['#L60', 'assistant', '明白。'],
  ]);
  assert.deepEqual(record.stats, { user_messages: 2, assistant_messages: 2, tool_calls: 2, compactions: 1, synthetic_messages: 1, system_messages: 3 });
  assert.equal(record.started_at, new Date(1000).toISOString());
  // 子代理会话与归档会话的标记
  assert.equal(parseSession({ id: 'c', parent_id: 'p', directory: '/x', time_created: 1, time_updated: 2, time_archived: null }, []).is_subagent, true);
  assert.equal(parseSession({ id: 'd', parent_id: null, directory: '/x', time_created: 1, time_updated: 2, time_archived: 5 }, []).source.archived, true);
});

test('opencodeDataDir：$XDG_DATA_HOME 优先', () => {
  assert.equal(opencodeDataDir(), join(process.env.HOME, '.local', 'share', 'opencode'));
});

test('CLI：采集、匿名化、排除子代理 / 归档 / 空会话、增量状态、过滤、--dry-run', { timeout: 60_000, skip }, () => {
  const db = join(root, 'data', 'opencode.db');
  const fixture = writeOpencodeDb(db, [
    { id: SID.alpha, cwd: '/Users/me/proj-alpha', title: 'proj alpha 会话', turns: turns(4) },
    { id: SID.beta, cwd: '/Users/me/proj-beta', turns: turns(2) },
    { id: SID.child, cwd: '/Users/me/proj-alpha', parent_id: SID.alpha, turns: turns(2) },
    { id: SID.archived, cwd: '/Users/me/proj-gamma', archived_at: '2026-12-21T00:00:00Z', turns: turns(2) },
    { id: SID.empty, cwd: '/Users/me/empty', turns: [{ role: 'assistant', text: '只有助手说话' }] },
    { id: SID.old, cwd: '/Users/me/proj-old', started_at: '2026-11-01T10:00:00Z', turns: turns(2) },
  ]);
  const out = join(root, 'knowledge');
  const run = (...extra) => spawnSync(process.execPath, [script, '--db', db, '--out', out, '--json', ...extra], { encoding: 'utf8' });
  assert.equal(spawnSync(process.execPath, [script, '--help']).status, EXIT.OK);

  const first = run();
  assert.equal(first.status, EXIT.OK, first.stderr);
  const report1 = JSON.parse(first.stdout);
  assert.equal(report1.backend, 'node:sqlite');
  assert.equal(report1.discovered_sessions, 6);
  assert.equal(report1.collected, 3, '两个当前用户会话 + 一个较早的会话');
  assert.equal(report1.excluded_subagents, 1);
  assert.equal(report1.excluded_archived, 1);
  assert.equal(report1.excluded_empty, 1);
  const inbox = join(out, '_inbox', 'sessions');
  assert.deepEqual(readdirSync(inbox).sort(), [`${SID.alpha}.json`, `${SID.beta}.json`, `${SID.old}.json`].sort());
  const session = JSON.parse(readFileSync(join(inbox, `${SID.alpha}.json`), 'utf8'));
  assert.equal(session.project_id, 'proj-alpha');
  assert.match(session.designer.id, /^d_[0-9a-f]{12}$/);
  assert.equal(session.source.kind, 'opencode-v2');
  assert.equal(session.source.title, 'proj alpha 会话');
  assert.equal(session.model, 'huawei/deepseek-v4-flash');
  assert.equal(session.stats.user_messages, 2, 'synthetic / system / 空白 user 不算用户消息');
  assert.equal(session.stats.synthetic_messages, 2);
  assert.ok(session.messages.every((m) => !/<system-reminder>|<background-result>|<environment_context>/.test(m.text)), '系统注入的文本不得进入消息');
  // 消息 ID 就是 OpenCode 的 seq（稀疏、与过滤无关），与 fixture 记录的一致
  const expected = fixture.sessions.find((s) => s.id === SID.alpha).messages;
  assert.deepEqual(session.messages.map((m) => m.id), expected.map((m) => `${SID.alpha}#L${m.seq}`));
  assert.deepEqual(session.messages.map((m) => m.role), expected.map((m) => m.role));
  const beta = JSON.parse(readFileSync(join(inbox, `${SID.beta}.json`), 'utf8'));
  assert.equal(beta.designer.id, session.designer.id, '同一台机器的使用者化名稳定');
  assert.equal(beta.project_id, 'proj-beta');
  const manifest = readFileSync(join(out, '_inbox', 'manifest.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(manifest.length, 3);
  assert.ok(manifest.every((m) => m.run_id === report1.run_id));
  assert.equal(manifest.find((m) => m.session_id === SID.alpha).title, 'proj alpha 会话', 'manifest 带会话标题');
  assert.equal(manifest.find((m) => m.session_id === SID.beta).title, null);
  assert.deepEqual(readdirSync(join(out, '_inbox', 'runs')), [`${report1.run_id}.json`]);
  const state = JSON.parse(readFileSync(join(out, '_state', 'collector-opencode.json'), 'utf8'));
  assert.equal(Object.keys(state.sessions).length, 6);
  assert.deepEqual(Object.values(state.sessions).map((s) => s.status).sort(), ['archived', 'collected', 'collected', 'collected', 'empty', 'subagent']);

  // 第二次运行：没有变化就全部跳过，不再追加 manifest
  const second = JSON.parse(run().stdout);
  assert.equal(second.collected, 0);
  assert.equal(second.skipped_unchanged, 6);
  assert.equal(readFileSync(join(out, '_inbox', 'manifest.jsonl'), 'utf8').trim().split('\n').length, 3);

  // 会话继续增长（追加一条用户消息）后会被重新采集，旧消息 ID 保持不变
  const handle = createDatabase(db);
  handle.run('INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)', [`msg_${SID.alpha}_x`, SID.alpha, 'user', 900, 1, 1, JSON.stringify({ text: '再补一句' })]);
  handle.run('UPDATE session_v2 SET time_updated = ? WHERE id = ?', [Date.parse('2026-12-21T00:00:00Z'), SID.alpha]);
  handle.close();
  const third = JSON.parse(run().stdout);
  assert.equal(third.collected, 1);
  assert.equal(third.skipped_unchanged, 5);
  const grown = JSON.parse(readFileSync(join(inbox, `${SID.alpha}.json`), 'utf8'));
  assert.deepEqual(grown.messages.slice(0, session.messages.length).map((m) => m.id), session.messages.map((m) => m.id));
  assert.equal(grown.messages.at(-1).id, `${SID.alpha}#L900`);
  assert.equal(grown.stats.user_messages, 3);

  // 开关打开后重新扫描被排除的会话
  const withSubs = JSON.parse(run('--include-subagents').stdout);
  assert.equal(withSubs.collected, 1);
  assert.ok(existsSync(join(inbox, `${SID.child}.json`)));
  assert.equal(JSON.parse(readFileSync(join(inbox, `${SID.child}.json`), 'utf8')).is_subagent, true);
  const withArchived = JSON.parse(run('--include-archived').stdout);
  assert.equal(withArchived.collected, 1);
  assert.ok(existsSync(join(inbox, `${SID.archived}.json`)));

  // 过滤：--cwd 与 --since；--dry-run 不写入
  const cwdFiltered = JSON.parse(run('--force', '--cwd', '/Users/me/proj-beta').stdout);
  assert.equal(cwdFiltered.collected, 1);
  assert.equal(cwdFiltered.sessions[0].project_id, 'proj-beta');
  const future = JSON.parse(run('--force', '--since', '2999-01-01').stdout);
  assert.equal(future.collected, 0);
  assert.equal(future.excluded_filters, 6);
  const recent = JSON.parse(run('--force', '--since', '2026-12-01').stdout);
  assert.equal(recent.collected, 2, '11 月的旧会话被 --since 过滤，只剩 12 月的两个会话');
  assert.equal(recent.excluded_filters, 1);
  const dryOut = join(root, 'dry');
  const dry = spawnSync(process.execPath, [script, '--db', db, '--out', dryOut, '--dry-run'], { encoding: 'utf8' });
  assert.equal(dry.status, EXIT.OK, dry.stderr);
  assert.match(dry.stdout, /--dry-run/);
  assert.throws(() => readdirSync(dryOut), /ENOENT/);

  // --project / --project-map / --limit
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

test('CLI：--cwd 按目录边界匹配，不误配前缀相同的其他目录', { timeout: 60_000, skip }, () => {
  const db = join(root, 'data-cwd', 'opencode.db');
  writeOpencodeDb(db, [
    { id: SID.alpha, cwd: '/Users/me/ux', turns: turns(2) },
    { id: SID.beta, cwd: '/Users/me/ux-knowledge', turns: turns(2) },
    { id: SID.child, cwd: '/Users/me/ux/sub', turns: turns(2) },
  ]);
  const out = join(root, 'knowledge-cwd');
  const run = (...extra) => spawnSync(process.execPath, [script, '--db', db, '--out', out, '--force', '--json', ...extra], { encoding: 'utf8' });
  const filtered = JSON.parse(run('--cwd', '/Users/me/ux').stdout);
  assert.equal(filtered.collected, 2, '只采集 /Users/me/ux 本身与其子目录');
  assert.ok(filtered.sessions.every((s) => s.cwd !== '/Users/me/ux-knowledge'), '前缀相同的不同目录不得混入');
  const exact = JSON.parse(run('--cwd', '/Users/me/ux-knowledge').stdout);
  assert.equal(exact.collected, 1);
  assert.equal(exact.sessions[0].cwd, '/Users/me/ux-knowledge');
});

test('CLI：经符号链接调用照常执行（main 判定按真实路径比较）；--dry-run 也带 excluded_limit', { timeout: 60_000, skip }, () => {
  const db = join(root, 'data-sym', 'opencode.db');
  writeOpencodeDb(db, [
    { id: SID.alpha, cwd: '/Users/me/proj-alpha', turns: turns(2) },
    { id: SID.beta, cwd: '/Users/me/proj-beta', turns: turns(2) },
    { id: SID.old, cwd: '/Users/me/proj-old', turns: turns(2) },
  ]);
  const link = join(root, 'collect-opencode-sessions.mjs');
  symlinkSync(script, link);
  const out = join(root, 'knowledge-sym');
  const result = spawnSync(process.execPath, [link, '--db', db, '--out', out, '--dry-run', '--json', '--limit', '2'], { encoding: 'utf8' });
  assert.equal(result.status, EXIT.OK, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.collected, 2, 'main 已执行并输出统计（经符号链接调用不得静默不执行）');
  assert.equal(report.excluded_limit, 1, '--dry-run 也带 excluded_limit');
  assert.throws(() => readdirSync(join(out, '_inbox')), /ENOENT/, '--dry-run 不写输出目录');
  // 直接调用的行为不变：正常写入
  const direct = spawnSync(process.execPath, [script, '--db', db, '--out', out, '--json'], { encoding: 'utf8' });
  assert.equal(direct.status, EXIT.OK, direct.stderr);
  assert.equal(JSON.parse(direct.stdout).collected, 3);
});

test('CLI：库不存在或不是 OpenCode v2 会话库时按用法错误退出并给出提示', { skip }, () => {  const out = join(root, 'knowledge-x');
  const missing = spawnSync(process.execPath, [script, '--db', join(root, 'nope.db'), '--out', out], { encoding: 'utf8' });
  assert.equal(missing.status, EXIT.USAGE);
  assert.match(missing.stderr, /打不开 OpenCode 会话库/);
  const v1 = join(root, 'v1.db');
  const handle = createDatabase(v1);
  handle.exec('CREATE TABLE session (id text PRIMARY KEY)');
  handle.close();
  const wrong = spawnSync(process.execPath, [script, '--db', v1, '--out', out], { encoding: 'utf8' });
  assert.equal(wrong.status, EXIT.USAGE);
  assert.match(wrong.stderr, /没有 session_v2 \/ session_message 表/);
  assert.throws(() => readdirSync(out), /ENOENT/, '失败时不写输出目录');
  // 默认库路径与 opencode-db 句柄
  assert.equal(typeof openDatabaseSync(v1).all('SELECT id FROM session'), 'object');
});

test('校验器：opencode-session:<id>#L<seq> 能在 inbox 里反查并核对 excerpt', { skip }, async () => {
  assert.equal(locatorScheme(`opencode-session:${SID.alpha}#L11`), 'opencode-session');
  assert.equal(locatorScheme(`opencode-session:${SID.alpha}#L11`), 'opencode-session');
  assert.deepEqual(parseLocator(`opencode-session:${SID.alpha}#L11`), { sessionId: SID.alpha, line: 11 });
  assert.equal(parseLocator('opencode-session:abc#L'), undefined);
  const db = join(root, 'data2', 'opencode.db');
  const fixture = writeOpencodeDb(db, [{ id: SID.alpha, cwd: '/Users/me/proj-alpha', turns: turns(2), noise: false }]);
  const out = join(root, 'knowledge2');
  const run = spawnSync(process.execPath, [script, '--db', db, '--out', out, '--json'], { encoding: 'utf8' });
  assert.equal(run.status, EXIT.OK, run.stderr);
  const [m1, m2] = fixture.sessions[0].messages;
  const evidence = [
    { id: 'S01', kind: '对话', locator: `opencode-session:${SID.alpha}#L${m1.seq}`, excerpt: m1.text },
    { id: 'S02', kind: '对话', locator: `opencode-session:${SID.alpha}#L${m2.seq}`, excerpt: '完全不同的 excerpt' },
    { id: 'S03', kind: '对话', locator: `opencode-session:${SID.beta}#L1`, excerpt: '别的会话' },
  ];
  const article = { id: 'A-x', revision: 1, example: false, rule_ids: [], evidence };
  const rowsOf = (records) => records.map((record, i) => ({ record, line: i + 1, file: 'x.jsonl' }));
  const { warnings } = crossCheck({ articles: rowsOf([article]) });
  assert.deepEqual(warnings, [], '格式正确的 opencode-session 定位不产生跨文件警告');
  const lenient = await locatorCheck({ articles: rowsOf([article]) }, out);
  assert.equal(lenient.checked, 3);
  assert.equal(lenient.errors.length, 0);
  assert.equal(lenient.warnings.length, 2, 'excerpt 不是该消息子串 + 会话不在 inbox → 两个警告');
  const strict = await locatorCheck({ articles: rowsOf([article]) }, out, { strict: true });
  assert.equal(strict.errors.length, 1, '不在 inbox 的会话在 strict 下成为错误');
  assert.equal(strict.warnings.length, 1);
  assert.equal(strict.warnings[0].where, 'x.jsonl:1 证据 S02');
  assert.match(strict.warnings[0].message, /excerpt 开头 60 字未出现/);
  assert.equal(readJsonlRecordsSync(join(out, '_inbox', 'sessions', `${SID.alpha}.json`)).malformed, 0);
  // 顺手确认 validator CLI 对 opencode-session 定位的知识库能通过
  const validate = join(here, '..', 'plugin', 'skills', 'knowledge-extraction', 'scripts', 'validate-knowledge.mjs');
  const refs = join(here, '..', 'plugin', 'skills', 'knowledge-extraction', 'references');
  const sample = readJsonlRecordsSync(join(refs, 'articles.json')).records[0];
  const sampleRule = readJsonlRecordsSync(join(refs, 'rules.json')).records[0];
  const staging = join(root, 'staging');
  mkdirSync(staging, { recursive: true });
  writeFileSync(join(staging, 'articles.jsonl'), `${JSON.stringify({ ...sample, example: false, rule_ids: [sampleRule.id], evidence: [evidence[0]] })}\n`);
  writeFileSync(join(staging, 'rules.jsonl'), `${JSON.stringify({ ...sampleRule, example: false, evidence_ids: ['S01'] })}\n`);
  const v = spawnSync(process.execPath, [validate, '--staging', staging, '--inbox', out, '--real-only', '--strict-locators', '--json'], { encoding: 'utf8' });
  assert.equal(v.status, EXIT.OK, v.stdout + v.stderr);
  assert.equal(JSON.parse(v.stdout).locators_checked, 1);
});
