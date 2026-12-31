/**
 * 校验器测试：迷你 JSON Schema 与 schema.json 等价性（对照 ajv 的结论）、跨文件约束、证据定位反查、CLI。
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileSchema } from '../plugin/skills/knowledge-extraction/scripts/json-schema-mini.mjs';
import { crossCheck, locatorCheck, parseLocator } from '../plugin/skills/knowledge-extraction/scripts/validate-knowledge.mjs';
import { EXIT, readJsonlRecordsSync } from '../plugin/skills/knowledge-extraction/scripts/lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const refs = join(here, '..', 'plugin', 'skills', 'knowledge-extraction', 'references');
const script = join(here, '..', 'plugin', 'skills', 'knowledge-extraction', 'scripts', 'validate-knowledge.mjs');
const schema = JSON.parse(readFileSync(join(refs, 'schema.json'), 'utf8'));
const sample = {
  articles: readJsonlRecordsSync(join(refs, 'articles.json')).records,
  rules: readJsonlRecordsSync(join(refs, 'rules.json')).records,
  changes: readJsonlRecordsSync(join(refs, 'changes.json')).records,
};
const root = mkdtempSync(join(tmpdir(), 'opencode-validate-test-'));
after(() => rmSync(root, { recursive: true, force: true }));

const rows = (records, file = 'x.jsonl') => records.map((record, i) => ({ record, line: i + 1, file }));

function writeStaging(name, records) {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  for (const [type, list] of Object.entries(records)) writeFileSync(join(dir, `${type}.jsonl`), list.map((r) => `${JSON.stringify(r)}\n`).join(''));
  return dir;
}

test('迷你校验器：示例数据 73 条全部通过，与 schema.json 一致', () => {
  const validate = compileSchema(schema).validate;
  for (const list of Object.values(sample)) for (const record of list) assert.ok(validate(record).valid, `${record.id}: ${JSON.stringify(validate(record).errors)}`);
});

test('迷你校验器：条件约束的反例都被拒绝（与 ajv 结论一致）', () => {
  const validate = compileSchema(schema).validate;
  const rule = sample.rules[0];
  const cases = [
    [{ ...rule, use: '验证', checks: [] }, '验证用途必须有检查项'],
    [{ ...rule, checks: [{ ...rule.checks[0], result: '通过' }] }, '通过必须有运行证据'],
    [{ ...rule, checks: [{ ...rule.checks[0], result: '不通过', run_evidence: [{ run: 1 }], observed: null }] }, '不通过时 observed 不能为 null'],
    [{ ...sample.articles[0], scope: { level: 'project' } }, 'project 级必须有 project_id'],
    [{ ...rule, status: '暂停', use: '生成' }, '非可用规则用途必须仅供查阅'],
    [{ ...rule, evidence_ids: ['S01', 'S01'] }, 'evidence_ids 不能重复'],
    [{ ...rule, revision: 0 }, 'revision 至少为 1'],
    [{ ...rule, schema_version: '1.0' }, 'schema_version 恒为 2.0'],
  ];

  for (const [record, label] of cases) {
    const result = validate(record);
    assert.equal(result.valid, false, label);
    assert.ok(result.errors.length > 0 && result.errors.every((e) => typeof e.path === 'string' && typeof e.message === 'string'));
  }
  // 允许的情况：可用 + 生成（schema 允许；是否授权是业务判断）
  assert.equal(validate({ ...rule, status: '可用', use: '生成' }).valid, true);
  // oneOf：根 schema 必须恰好匹配一种类型
  assert.equal(validate({ ...sample.articles[0], when: 'x' }).valid, true);
  assert.equal(validate({ id: 'x' }).valid, false);
});

test('crossCheck：示例数据跨文件通过，example=true 只给警告；real-only 下成为错误', () => {
  const loaded = { articles: rows(sample.articles), rules: rows(sample.rules), changes: rows(sample.changes) };
  const lenient = crossCheck(loaded);
  assert.deepEqual(lenient.errors, []);
  assert.equal(lenient.warnings.length, sample.articles.length + sample.rules.length + sample.changes.length);
  const strict = crossCheck(loaded, { realOnly: true });
  assert.equal(strict.errors.length, 73);
  assert.equal(strict.warnings.length, 0);
});

test('crossCheck：悬空引用、rule_ids 不一致、重复、范围差异', () => {
  const article = { ...sample.articles[0] };
  const rule = { ...sample.rules[0], article_id: 'A-99' };
  const change = { ...sample.changes[0], rule_ids: ['A-01-R99'] };
  const dup = { ...article };
  const { errors, warnings } = crossCheck({
    articles: rows([article, dup, { ...article, id: 'A-02', rule_ids: ['A-01-R01'], evidence: [{ ...article.evidence[0], locator: 'opencode-session:bad' }] }]),
    rules: rows([rule, { ...sample.rules[1] }, { ...sample.rules[2], article_id: 'A-02', evidence_ids: ['S02'] }]),
    changes: rows([change, { ...change, id: 'C-02', scope: { ...change.scope, context: 'x' } }]),
  });
  const messages = errors.map((e) => e.message).join('\n');
  assert.match(messages, /指向不存在的文章修订 A-99@1/);
  assert.match(messages, /建议 C-01 引用了文章 A-01@1 之外的规则：A-01-R99/);
  assert.match(messages, /文章 A-01@1 重复/);
  assert.match(messages, /rule_ids 含不存在的规则/);
  assert.match(messages, /未声明实际存在的规则/);
  assert.match(messages, /引用了文章 A-02@1 中不存在的证据/);
  // 只给一种类型时不对缺失的引用报错，但 example 与重复仍检查
  const only = crossCheck({ rules: rows([rule]) }, { realOnly: true });
  assert.equal(only.errors.some((e) => /不存在/.test(e.message)), false);
  assert.ok(only.errors.some((e) => /example 为 true/.test(e.message)));
  const warningText = warnings.map((w) => w.message).join('\n');
  assert.match(warningText, /定位应为 opencode-session/);
  assert.match(warningText, /scope 与文章/);
});

test('parseLocator 与 locatorCheck：inbox 反查、excerpt 核对、strict 升级为错误', async () => {
  assert.deepEqual(parseLocator('opencode-session:abc-123#L42'), { sessionId: 'abc-123', line: 42 });
  assert.equal(parseLocator('opencode-session:abc#L'), undefined);
  assert.equal(parseLocator('D1'), undefined);
  const inbox = join(root, 'knowledge');
  mkdirSync(join(inbox, '_inbox', 'sessions'), { recursive: true });
  writeFileSync(join(inbox, '_inbox', 'sessions', 'abc-123.json'), JSON.stringify({ session_id: 'abc-123', messages: [
    { id: 'abc-123#L42', role: 'user', text: '待复核圆点改为  橙色，文字保留' },
  ] }));
  const article = { ...sample.articles[0], example: false, evidence: [
    { id: 'S01', kind: '对话', locator: 'opencode-session:abc-123#L42', excerpt: '待复核圆点改为 橙色' },
    { id: 'S02', kind: '对话', locator: 'opencode-session:abc-123#L99', excerpt: '不存在的行' },
    { id: 'S03', kind: '对话', locator: 'opencode-session:zzz#L1', excerpt: '别的会话' },
  ] };
  const lenient = await locatorCheck({ articles: rows([article]) }, inbox);
  assert.equal(lenient.checked, 3);
  assert.equal(lenient.errors.length, 0);
  assert.equal(lenient.warnings.length, 2);
  const strict = await locatorCheck({ articles: rows([article]) }, inbox, { strict: true });
  assert.equal(strict.errors.length, 2);
  assert.deepEqual(strict.warnings, []);
  // excerpt 不是该消息的子串 → 警告
  const off = await locatorCheck({ articles: rows([{ ...article, evidence: [{ ...article.evidence[0], excerpt: '完全不同的话' }] }]) }, inbox);
  assert.equal(off.warnings.length, 1);
  assert.match(off.warnings[0].message, /excerpt 开头 60 字未出现/);
});

test('CLI：--dir / --staging / 位置参数 / --type / --json / --inbox / --real-only / 退出码', { timeout: 60_000 }, () => {
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  const sampleDir = run('--dir', refs);
  assert.equal(sampleDir.status, EXIT.OK, sampleDir.stdout + sampleDir.stderr);
  assert.match(sampleDir.stdout, /articles 共\s+18 条，结构有效 18/);
  assert.match(sampleDir.stdout, /通过：0 个错误，73 个警告/);
  const realOnly = run('--dir', refs, '--real-only', '--json');
  assert.equal(realOnly.status, EXIT.INVALID);
  assert.equal(JSON.parse(realOnly.stdout).errors.length, 73);
  assert.equal(JSON.parse(realOnly.stdout).ok, false);

  const staging = writeStaging('staging-bad', {
    articles: [{ ...sample.articles[0], example: false }],
    rules: [{ ...sample.rules[0], use: '验证', checks: [] }],
    changes: [{ ...sample.changes[0], rule_ids: ['A-01-R99'] }],
  });
  const bad = run('--staging', staging, '--json');
  assert.equal(bad.status, EXIT.INVALID);
  const report = JSON.parse(bad.stdout);
  assert.match(report.errors.map((e) => e.message).join('\n'), /checks/);
  assert.ok(report.errors.some((e) => /A-01-R99/.test(e.message)));
  assert.equal(report.counts.rules.invalid, 1);

  // 位置参数：只给文章与规则（没有 changes 也可以）；--type 只看一种
  const ok = run(join(refs, 'articles.json'), join(refs, 'rules.json'), join(refs, 'changes.json'), '--real-only');
  assert.equal(ok.status, EXIT.INVALID);
  const only = run('--dir', refs, '--type', 'rules');
  assert.equal(only.status, EXIT.OK, only.stdout + only.stderr);
  assert.match(only.stdout, /^rules\s+共\s+37 条/m);
  assert.equal(run('--dir', join(root, 'nope')).status, EXIT.USAGE);
  assert.equal(run('--dir', refs, '--type', 'bogus').status, EXIT.USAGE);

  // 坏行被报错而不是崩溃
  const broken = join(root, 'broken');
  mkdirSync(broken);
  writeFileSync(join(broken, 'articles.jsonl'), `${JSON.stringify(sample.articles[0])}\nnot json\n`);
  const brokenRun = run('--dir', broken);
  assert.equal(brokenRun.status, EXIT.INVALID);
  assert.match(brokenRun.stdout, /不是合法 JSON/);
  // 放错文件的类型被识别
  const misplaced = writeStaging('misplaced', { articles: [sample.rules[0]] });
  assert.match(run('--staging', misplaced).stdout, /rule 类型的记录，却放在 articles 文件里/);
});
