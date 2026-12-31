/**
 * 以 OpenCode v2 会话库为数据源的验收案例测试：
 *   - 每个案例的合成对话都能写成 OpenCode v2 会话库并被 OpenCode 采集器正确采集
 *     （用户消息数 = 轮次中的用户数，OpenCode 注入的 synthetic / system 文本不进入消息，消息 ID = seq）；
 *   - 运行器 all --golden 的全链路（生成 → 采集 → 黄金答案合并 → 自动判定）对 T01、T09 成立。
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALL_CASES } from '../testcases/cases.mjs';
import { FIXTURE_SCHEMA, generateOpencodeCase } from '../testcases/opencode-fixture.mjs';
import { sessionIdFor } from '../testcases/run-cases.mjs';
import { createDatabase, tableExists } from '../plugin/skills/knowledge-extraction/scripts/opencode-db.mjs';
import { EXIT } from '../plugin/skills/knowledge-extraction/scripts/lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, '..');
const SCRIPTS = join(ROOT, 'plugin', 'skills', 'knowledge-extraction', 'scripts');
const runner = join(ROOT, 'testcases', 'run-cases-opencode.mjs');
const root = mkdtempSync(join(tmpdir(), 'opencode-cases-test-'));
after(() => rmSync(root, { recursive: true, force: true }));

const sqliteAvailable = (() => {
  try {
    const db = createDatabase(join(root, 'probe.db'));
    db.exec(FIXTURE_SCHEMA);
    const ok = tableExists(db, 'session_v2');
    db.close();
    return ok;
  } catch {
    return false;
  }
})();
const skip = sqliteAvailable ? false : '需要 node:sqlite（Node ≥ 22.5）或 sqlite3 命令';

test('每个案例的合成对话都能写成 OpenCode v2 会话库并被采集器正确采集', { timeout: 120_000, skip }, () => {
  for (const caseObj of ALL_CASES) {
    const caseDir = join(root, caseObj.id);
    const fixture = generateOpencodeCase(caseObj, caseDir);
    assert.equal(fixture.sessions.length, caseObj.sessions.length, `${caseObj.id} 会话数`);
    const result = spawnSync(process.execPath, [join(SCRIPTS, 'collect-opencode-sessions.mjs'), '--db', fixture.db, '--out', join(caseDir, 'knowledge'), '--json'], { encoding: 'utf8' });
    assert.equal(result.status, EXIT.OK, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.collected, caseObj.sessions.length, `${caseObj.id} 采集会话数`);
    for (const session of caseObj.sessions) {
      const id = sessionIdFor(caseObj.id, session.key);
      const record = JSON.parse(readFileSync(join(caseDir, 'knowledge', '_inbox', 'sessions', `${id}.json`), 'utf8'));
      const userTurns = session.turns.filter((t) => t.role === 'user').length;
      assert.equal(record.stats.user_messages, userTurns, `${caseObj.id}/${session.key} 用户消息数`);
      assert.equal(record.stats.assistant_messages, session.turns.length - userTurns, `${caseObj.id}/${session.key} 助手消息数`);
      assert.deepEqual(record.messages.map((m) => m.text), session.turns.map((t) => t.text), '对话原文逐字保留');
      assert.deepEqual(record.messages.map((m) => m.id), fixture.sessions.find((s) => s.key === session.key).messages.map((m) => `${id}#L${m.seq}`), '消息 ID 就是 seq');
      assert.ok(record.messages.every((m) => !/<system-reminder>|<background-result>|<environment_context>|子代理已完成/.test(m.text)), '系统注入的文本不得进入消息');
      assert.equal(record.project_id, session.cwd.split('/').pop());
      assert.equal(record.is_subagent, false);
    }
  }
});

test('CLI：all --golden --case T01 全链路通过；T09 幂等；篡改知识库后 check 报失败', { timeout: 120_000, skip }, () => {
  const work = join(root, 'work');
  const all = spawnSync(process.execPath, [runner, 'all', '--golden', '--case', 'T01', '--work', work], { encoding: 'utf8' });
  assert.equal(all.status, EXIT.OK, all.stdout + all.stderr);
  assert.match(all.stdout, /合计：1\/1 个案例通过，12\/12 项判定通过/);
  const checkJson = JSON.parse(readFileSync(join(work, 'T01', 'check.json'), 'utf8'));
  assert.equal(checkJson.ok, true);
  assert.equal(checkJson.checks.length, 12);
  const stored = readFileSync(join(work, 'T01', 'knowledge', 'articles.jsonl'), 'utf8');
  assert.match(stored, /opencode-session:/, '证据定位是 OpenCode 会话');
  const t09 = spawnSync(process.execPath, [runner, 'all', '--golden', '--case', 'T09', '--work', work], { encoding: 'utf8' });
  assert.equal(t09.status, EXIT.OK, t09.stdout + t09.stderr);
  assert.match(t09.stdout, /最新合并报告为无变化/);
  const list = spawnSync(process.execPath, [runner, 'list'], { encoding: 'utf8' });
  assert.equal(list.status, EXIT.OK);
  for (const c of ALL_CASES) assert.ok(list.stdout.includes(`${c.id}  ${c.title}`));

  // 篡改：删掉一条规则并写入一条含渐变的规则 → 共享判定器的 check 应报失败而不是放行
  const rulesPath = join(work, 'T01', 'knowledge', 'rules.jsonl');
  const lines = readFileSync(rulesPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const tampered = [{ ...lines[0], id: lines[0].id.replace(/R01$/, 'R03'), then: '背景改为渐变' }];
  writeFileSync(rulesPath, `${tampered.map((r) => `${JSON.stringify(r)}\n`).join('')}`);
  const check = spawnSync(process.execPath, [runner, 'check', '--case', 'T01', '--work', work], { encoding: 'utf8' });
  assert.equal(check.status, EXIT.INVALID, check.stdout + check.stderr);
  assert.match(check.stdout, /规则中不得出现「渐变」/);
  assert.equal(JSON.parse(readFileSync(join(work, 'T01', 'check.json'), 'utf8')).ok, false, 'check.json 记录失败');
});

test('run-cases-opencode：generate / collect 阶段可单独运行，check 阶段转发给共享判定器', { timeout: 120_000, skip }, async () => {
  const { stageCollect, stageGenerate } = await import('../testcases/run-cases-opencode.mjs');
  const caseObj = ALL_CASES.find((c) => c.id === 'T05');
  const work = join(root, 'w');
  const caseDir = join(work, 'T05');
  const generated = stageGenerate(caseObj, caseDir);
  assert.equal(generated.ok, true);
  assert.ok(existsSync(join(caseDir, 'opencode-data', 'opencode.db')));
  const collected = stageCollect(caseObj, caseDir);
  assert.equal(collected.ok, true, collected.message);
  assert.equal(collected.report.collected, 2, 'T05 两个会话');
  assert.equal(stageCollect(caseObj, join(root, 'nothing')).ok, false, '尚未 generate 时 collect 失败');
  assert.deepEqual(readdirSync(join(caseDir, 'knowledge', '_inbox', 'sessions')).sort(), caseObj.sessions.map((s) => `${sessionIdFor('T05', s.key)}.json`).sort());
  // 原运行器的 check 可直接复用（它只读 knowledge/ 与 _inbox）：此时还没有提取结果，判定应失败而不是崩溃
  const check = spawnSync(process.execPath, [join(ROOT, 'testcases', 'run-cases.mjs'), 'check', '--case', 'T05', '--work', work], { encoding: 'utf8' });
  assert.equal(check.status, EXIT.INVALID, check.stdout + check.stderr);
  assert.equal(JSON.parse(readFileSync(join(caseDir, 'check.json'), 'utf8')).ok, false);
  const own = spawnSync(process.execPath, [runner, 'check', '--case', 'T05', '--work', work], { encoding: 'utf8' });
  assert.equal(own.status, EXIT.INVALID, own.stdout + own.stderr);
  assert.match(own.stdout, /文章数量 count=1/);
});
