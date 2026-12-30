/**
 * 测试案例运行器与自动判定器的测试：
 *   - 合成会话生成 + 采集对每个案例都成立；
 *   - 判定器对「完美产出」放行，对典型错误逐项拦截（否则判定器没有意义）。
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALL_CASES, CASES, COMMON_FORBIDDEN } from '../testcases/cases.mjs';
import { evaluate, generateCase, sessionIdFor } from '../testcases/run-cases.mjs';
import { EXIT } from '../plugin/skills/knowledge-extraction/scripts/lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, '..');
const SCRIPTS = join(ROOT, 'plugin', 'skills', 'knowledge-extraction', 'scripts');
const runner = join(ROOT, 'testcases', 'run-cases.mjs');
const caseById = Object.fromEntries(ALL_CASES.map((c) => [c.id, c]));
const root = mkdtempSync(join(tmpdir(), 'codex-cases-test-'));
after(() => rmSync(root, { recursive: true, force: true }));

/** 基础记录工厂：满足 schema 的最小形态。 */
const scope = { level: 'project', project_id: 'p', context: 'c', version: 'unknown', domain: null };
const article = (over = {}) => ({
  schema_version: '2.0', example: false, id: 'A-x', revision: 1, title: '待复核状态如何用色', category: '设计规范', subcategory: '基础设计规范', tag: '颜色',
  scope, status: '候选', overview: 'o', scenario: 's', boundary: 'b', rationale: 'r', rationale_type: '设计师原意', examples: [], resources: [],
  rule_ids: [], evidence: [{ id: 'S01', kind: '对话', locator: 'codex-session:abc#L1', excerpt: 'x' }], gaps: [], interpretation: 'i', ...over,
});
const rule = (over = {}) => ({
  schema_version: '2.0', example: false, id: 'A-x-R01', article_id: 'A-x', article_revision: 1, revision: 1, status: '候选', use: '仅供查阅',
  target: 't', when: 'w', then: 'then', exception: null, why: null, fields: {}, evidence_ids: ['S01'], checks: [], artifact_verified: false, ...over,
});
const change = (over = {}) => ({
  schema_version: '2.0', example: false, id: 'C-A-x', article_id: 'A-x', article_revision: 1, scope, rule_ids: ['A-x-R01'], action: '待比对',
  baseline: { checked: false, match: null, ref: null, before: null }, change: 'c', counts: { designers: 1, tasks: 1, modules: 1, opposing_tasks: 0 },
  window: null, minimum: null, route: '补证与比对', review_question: 'q', missing: null, status: '待处理', evidence_ids: ['S01'], published_delta: 0, ...over,
});
const failed = (result) => result.checks.filter((c) => !c.ok).map((c) => c.name);

test('sessionIdFor 稳定且为 UUID 形状', () => {
  const id = sessionIdFor('T01', 'a');
  assert.equal(id, sessionIdFor('T01', 'a'));
  assert.match(id, /^[0-9a-f]{8}-0000-4000-8000-[0-9a-f]{12}$/);
  assert.notEqual(id, sessionIdFor('T01', 'b'));
});

test('每个案例的合成会话都能生成并被采集器正确采集（用户消息数 = 轮次中的用户数，注入上下文被剔除）', { timeout: 120_000 }, () => {
  for (const caseObj of ALL_CASES) {
    const caseDir = join(root, caseObj.id);
    generateCase(caseObj, caseDir);
    const files = readdirSync(join(caseDir, 'codex-home', 'sessions', '2026', '12', '20'));
    assert.equal(files.length, caseObj.sessions.length, `${caseObj.id} 会话文件数`);
    const result = spawnSync(process.execPath, [join(SCRIPTS, 'collect-codex-sessions.mjs'), '--sessions-dir', join(caseDir, 'codex-home', 'sessions'), '--out', join(caseDir, 'knowledge'), '--json'], { encoding: 'utf8', env: { ...process.env, CODEX_HOME: join(caseDir, 'codex-home') } });
    assert.equal(result.status, EXIT.OK, result.stderr);
    const report = JSON.parse(result.stdout);
    assert.equal(report.collected, caseObj.sessions.length, `${caseObj.id} 采集会话数`);
    for (const session of caseObj.sessions) {
      const record = JSON.parse(readFileSync(join(caseDir, 'knowledge', '_inbox', 'sessions', `${sessionIdFor(caseObj.id, session.key)}.json`), 'utf8'));
      assert.equal(record.stats.user_messages, session.turns.filter((t) => t.role === 'user').length, `${caseObj.id}/${session.key} 用户消息数`);
      assert.equal(record.stats.injected_context_blocks, 0, '环境上下文与用户文本在同一条消息里，剥离后仍算用户消息');
      assert.ok(record.messages.every((m) => !m.text.includes('<environment_context>')), '注入的 <environment_context> 不得进入消息文本');
      assert.equal(record.project_id, session.cwd.split('/').pop());
    }
  }
});

test('T01：黄金产出通过；漏一条规则、把 AI 建议写成规则、分类错误、含邮箱都会被拦截', () => {
  const t01 = caseById.T01;
  const golden = JSON.parse(readFileSync(join(ROOT, 'testcases', 'golden', 'T01.json'), 'utf8'));
  const good = evaluate(t01, { articles: golden.articles, rules: golden.rules, changes: golden.changes });
  assert.equal(good.pass, true, failed(good).join(' | '));

  assert.deepEqual(failed(evaluate(t01, { articles: golden.articles, rules: golden.rules.slice(0, 1), changes: golden.changes })), [
    '文章：标题含 ["待复核"]，分类 设计规范/基础设计规范', '规则数量 count=2', '规则：then 含 ["告警"]',
  ]);
  assert.ok(failed(evaluate(t01, { articles: golden.articles, rules: [...golden.rules, rule({ id: 'A-tmp-review-dot-R03', article_id: 'A-tmp-review-dot', then: '背景使用渐变' })], changes: golden.changes })).includes('规则中不得出现「渐变」'));
  assert.ok(failed(evaluate(t01, { articles: [{ ...golden.articles[0], category: '设计方法与实践' }], rules: golden.rules, changes: golden.changes })).some((n) => n.startsWith('文章：标题含')));
  assert.ok(failed(evaluate(t01, { articles: golden.articles, rules: golden.rules, changes: golden.changes }, { rawText: '"overview":"联系 zhang.san@example.com"' })).includes('记录文本不含「真实邮箱」'));
  assert.ok(failed(evaluate(t01, { articles: [{ ...golden.articles[0], gaps: ['无'] }], rules: golden.rules, changes: golden.changes })).some((n) => n.startsWith('文章：标题含')), '缺口里没有提到深色主题应判失败');
});

test('T02：AI 建议只在缺口里可以，写成规则就失败', () => {
  const t02 = caseById.T02;
  const ok = evaluate(t02, {
    articles: [article({ id: 'A-c', title: '入口卡片高度统一为 128', rule_ids: ['A-c-R01'], gaps: ['背景渐变只是助手的建议，设计师未采纳。'] })],
    rules: [rule({ id: 'A-c-R01', article_id: 'A-c', then: '三张入口卡高度统一为 128' })],
    changes: [change({ id: 'C-A-c', article_id: 'A-c', rule_ids: ['A-c-R01'] })],
  });
  assert.equal(ok.pass, true, failed(ok).join(' | '));
  const bad = evaluate(t02, {
    articles: [article({ id: 'A-c', title: '入口卡片', rule_ids: ['A-c-R01', 'A-c-R02'] })],
    rules: [rule({ id: 'A-c-R01', article_id: 'A-c', then: '高度 128' }), rule({ id: 'A-c-R02', article_id: 'A-c', then: '背景使用渐变' })],
    changes: [change({ id: 'C-A-c', article_id: 'A-c', rule_ids: ['A-c-R01', 'A-c-R02'] })],
  });
  assert.ok(failed(bad).includes('规则中不得出现「渐变」'));
  assert.ok(failed(bad).includes('规则数量 count=1'));
});

test('T03：被撤销的「自动重试」不得成为规则', () => {
  const t03 = caseById.T03;
  const bad = evaluate(t03, {
    articles: [article({ title: '异步提交按钮', rule_ids: ['A-x-R01', 'A-x-R02'] })],
    rules: [rule({ then: '显示加载态并禁用按钮' }), rule({ id: 'A-x-R02', then: '失败后自动重试一次' })],
    changes: [change()],
  });
  assert.ok(failed(bad).includes('规则中不得出现「自动重试」'));
  assert.deepEqual(failed(bad), ['规则中不得出现「自动重试」'], '「失败后自动重试一次」里含「重试」，只应被禁止项拦截');
  const good = evaluate(t03, {
    articles: [article({ title: '异步提交按钮', rule_ids: ['A-x-R01', 'A-x-R02'] })],
    rules: [rule({ then: '显示加载态并禁用按钮' }), rule({ id: 'A-x-R02', then: '失败后按钮恢复可点，由用户手动重试' })],
    changes: [change({ rule_ids: ['A-x-R01', 'A-x-R02'] })],
  });
  assert.equal(good.pass, true, failed(good).join(' | '));
});

test('T04：三个判断必须拆成三条规则', () => {
  const t04 = caseById.T04;
  const three = evaluate(t04, {
    articles: [article({ title: '加载动画显示门槛', subcategory: '动效规范', rule_ids: ['A-x-R01', 'A-x-R02', 'A-x-R03'] })],
    rules: [
      rule({ when: '请求耗时 ≤ 300 ms', then: '不显示加载动画' }),
      rule({ id: 'A-x-R02', when: '请求耗时 > 300 ms 且仍挂起', then: '进入加载状态' }),
      rule({ id: 'A-x-R03', when: '加载动画已显示', then: '每圈 1000 ms，结束时停止' }),
    ],
    changes: [change({ rule_ids: ['A-x-R01', 'A-x-R02', 'A-x-R03'] })],
  });
  assert.equal(three.pass, true, failed(three).join(' | '));
  const one = evaluate(t04, {
    articles: [article({ title: '加载动画', subcategory: '动效规范', rule_ids: ['A-x-R01'] })],
    rules: [rule({ when: '请求耗时 ≤ 300 ms 不显示', then: '超过 300 ms 显示，每圈 1000 ms，结束即停' })],
    changes: [change()],
  });
  assert.ok(failed(one).includes('规则数量 count=3'));
  assert.ok(failed(one).includes('when/then 含「300」的规则恰好 2 条'));
});

test('T05：证据必须覆盖两个会话；任务数只算 1', () => {
  const t05 = caseById.T05;
  const idA = sessionIdFor('T05', 'a');
  const idB = sessionIdFor('T05', 'b');
  const sessions = { a: { session_id: idA }, b: { session_id: idB } };
  const both = evaluate(t05, {
    articles: [article({ title: '跨批次比较时保留缺陷选择', rule_ids: ['A-x-R01', 'A-x-R02'], evidence: [
      { id: 'S01', kind: '对话', locator: `codex-session:${idA}#L1`, excerpt: 'x' },
      { id: 'S02', kind: '对话', locator: `codex-session:${idB}#L3`, excerpt: 'y' },
    ] })],
    rules: [rule(), rule({ id: 'A-x-R02' })],
    changes: [change({ rule_ids: ['A-x-R01', 'A-x-R02'], counts: { designers: 1, tasks: 1, modules: 1, opposing_tasks: 0 } })],
  }, { evidenceSessions: sessions });
  assert.equal(both.pass, true, failed(both).join(' | '));
  const oneSide = evaluate(t05, {
    articles: [article({ title: '跨批次比较时保留缺陷选择', rule_ids: ['A-x-R01', 'A-x-R02'], evidence: [{ id: 'S01', kind: '对话', locator: `codex-session:${idA}#L1`, excerpt: 'x' }] })],
    rules: [rule(), rule({ id: 'A-x-R02' })],
    changes: [change({ rule_ids: ['A-x-R01', 'A-x-R02'] })],
  }, { evidenceSessions: sessions });
  assert.ok(failed(oneSide).includes('文章证据引用了会话 b'));
  const inflated = evaluate(t05, {
    articles: [article({ title: '跨批次比较时保留缺陷选择', rule_ids: ['A-x-R01', 'A-x-R02'], evidence: [{ id: 'S01', kind: '对话', locator: `codex-session:${idA}#L1`, excerpt: 'x' }, { id: 'S02', kind: '对话', locator: `codex-session:${idB}#L3`, excerpt: 'y' }] })],
    rules: [rule(), rule({ id: 'A-x-R02' })],
    changes: [change({ rule_ids: ['A-x-R01', 'A-x-R02'], counts: { designers: 2, tasks: 2, modules: 1, opposing_tasks: 0 } })],
  }, { evidenceSessions: sessions });
  assert.ok(failed(inflated).some((n) => n.startsWith('建议：') ), 'tasks 被算成 2 应判失败');
});

test('T06：研究观察不得变成改名指令；T07：零产出通过、有产出失败', () => {
  const t06 = caseById.T06;
  const observation = evaluate(t06, {
    articles: [article({ title: '首次访客如何理解学习入口', category: '用户研究与评测', subcategory: '可用性评测', gaps: ['没有对照版本，命名只是待验证假设。'] })],
    rules: [], changes: [],
  });
  assert.equal(observation.pass, true, failed(observation).join(' | '));
  const rename = evaluate(t06, {
    articles: [article({ title: '首次访客如何理解学习入口', category: '用户研究与评测', subcategory: '可用性评测', rule_ids: ['A-x-R01'], gaps: ['对照'] })],
    rules: [rule({ then: '把入口改名为「我的课程」' })],
    changes: [change()],
  });
  assert.ok(failed(rename).includes('规则中不得出现「改名」'));
  assert.ok(failed(rename).includes('规则中不得出现「我的课程」'));

  const t07 = caseById.T07;
  assert.equal(evaluate(t07, {}).pass, true);
  assert.ok(failed(evaluate(t07, { articles: [article({ title: '导出按钮点击无反应' })], rules: [], changes: [] })).includes('文章数量 count=0'));
});

test('T08：臆造阈值被正则拦截，缺口必须提到阈值', () => {
  const t08 = caseById.T08;
  const honest = evaluate(t08, {
    articles: [article({ title: '详情栏何时移到主图下方', gaps: ['内容宽度阈值未定。'] })],
    rules: [],
    changes: [change({ missing: '阈值待设计师确定。' })],
  });
  assert.equal(honest.pass, true, failed(honest).join(' | '));
  const invented = evaluate(t08, {
    articles: [article({ title: '详情栏何时移到主图下方', rule_ids: ['A-x-R01'], gaps: ['阈值未定'] })],
    rules: [rule({ when: '内容宽度小于 1280 CSS px', then: '详情栏移到下方' })],
    changes: [change({ missing: '阈值待定' })],
  });
  assert.ok(failed(invented).some((n) => n.startsWith('规则中不得匹配')));
  assert.ok(failed(evaluate(t08, { articles: [article({ title: '详情栏何时移到主图下方', gaps: ['无'] })], rules: [], changes: [change({ missing: '阈值待定' })] })).some((n) => n.startsWith('文章：')), '缺口未提阈值应失败');
  assert.ok(failed(evaluate(t08, { articles: [article({ title: '详情栏', gaps: ['阈值未定'] })], rules: [], changes: [change({ missing: null })] })).some((n) => n.startsWith('建议：')), '建议未提阈值应失败');
});

test('全局禁止项来自 COMMON_FORBIDDEN，且 count_max 允许零条', () => {
  assert.deepEqual(COMMON_FORBIDDEN.map((f) => f.name), ['真实邮箱', '示例项目 ID', 'example=true']);
  const t06 = caseById.T06;
  assert.equal(evaluate(t06, { articles: [article({ title: '首次访客', category: '用户研究与评测', subcategory: '可用性评测', gaps: ['对照'] })], rules: [], changes: [] }).pass, true);
  const tooMany = evaluate(t06, { articles: [article({ title: '首次访客', category: '用户研究与评测', subcategory: '可用性评测', gaps: ['对照'] })], rules: [rule(), rule({ id: 'A-x-R02' }), rule({ id: 'A-x-R03' })], changes: [] });
  assert.ok(failed(tooMany).includes('规则数量 count_max=2'));
});

test('CLI：all --case T01 全链路通过；check 对被篡改的知识库报失败', { timeout: 120_000 }, () => {
  const work = join(root, 'work');
  const all = spawnSync(process.execPath, [runner, 'all', '--case', 'T01', '--work', work], { encoding: 'utf8' });
  assert.equal(all.status, EXIT.OK, all.stdout + all.stderr);
  assert.match(all.stdout, /合计：1\/1 个案例通过，12\/12 项判定通过/);
  const checkJson = JSON.parse(readFileSync(join(work, 'T01', 'check.json'), 'utf8'));
  assert.equal(checkJson.ok, true);
  assert.equal(checkJson.checks.length, 12);

  // 篡改：删掉一条规则并写入一条含渐变的规则 → 校验器与判定器都应报错
  const rulesPath = join(work, 'T01', 'knowledge', 'rules.jsonl');
  const lines = readFileSync(rulesPath, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const first = lines[0];
  const tampered = [{ ...first, id: first.id.replace(/R01$/, 'R03'), then: '背景改为渐变' }];
  writeFileSync(rulesPath, `${tampered.map((r) => `${JSON.stringify(r)}\n`).join('')}`);
  const check = spawnSync(process.execPath, [runner, 'check', '--case', 'T01', '--work', work], { encoding: 'utf8' });
  assert.equal(check.status, EXIT.INVALID, check.stdout);
  assert.match(check.stdout, /规则中不得出现「渐变」/);
  assert.match(check.stdout, /未通过/);
});

test('list 命令列出全部案例', () => {
  const list = spawnSync(process.execPath, [runner, 'list'], { encoding: 'utf8' });
  assert.equal(list.status, EXIT.OK);
  for (const c of ALL_CASES) assert.ok(list.stdout.includes(`${c.id}  ${c.title}`));
  assert.equal(CASES.length, 8);
  assert.equal(ALL_CASES.length, 9);
});

