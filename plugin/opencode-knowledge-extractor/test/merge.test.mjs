/**
 * 合并器测试：稳定 ID、合并决策、引用完整性、CLI（写入/幂等/替换/修订/阻塞/备份/扩展名）。
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalizeIds, checkIntegrity, planMerge } from '../plugin/skills/knowledge-extraction/scripts/merge-knowledge.mjs';
import { EXIT, readJsonlRecordsSync } from '../plugin/skills/knowledge-extraction/scripts/lib.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const refs = join(here, '..', 'plugin', 'skills', 'knowledge-extraction', 'references');
const script = join(here, '..', 'plugin', 'skills', 'knowledge-extraction', 'scripts', 'merge-knowledge.mjs');
const load = (type) => readJsonlRecordsSync(join(refs, `${type}.json`)).records;
const root = mkdtempSync(join(tmpdir(), 'opencode-merge-test-'));
after(() => rmSync(root, { recursive: true, force: true }));

/** 取示例里 A-01 这一篇文章及其规则、建议，转成正式数据（example=false）。 */
function kit(articleIndex = 0) {
  const article = load('articles')[articleIndex];
  const rules = load('rules').filter((r) => r.article_id === article.id);
  const changes = load('changes').filter((c) => c.article_id === article.id);
  const real = (r) => ({ ...r, example: false });
  return { articles: [real(article)], rules: rules.map(real), changes: changes.map(real) };
}

function writeStaging(name, records) {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  for (const [type, list] of Object.entries(records)) writeFileSync(join(dir, `${type}.jsonl`), list.map((r) => `${JSON.stringify(r)}\n`).join(''));
  return dir;
}

const read = (dir, type, ext = 'jsonl') => readJsonlRecordsSync(join(dir, `${type}.${ext}`)).records;

test('canonicalizeIds：A-tmp 文章按内容哈希成稳定 ID，规则与建议引用随之重写', () => {
  const tmp = { ...kit().articles[0], id: 'A-tmp-1' };
  const rules = kit().rules.map((r, i) => ({ ...r, id: `A-tmp-1-R0${i + 1}`, article_id: 'A-tmp-1' }));
  const change = { ...kit().changes[0], id: 'C-A-tmp-1', article_id: 'A-tmp-1', rule_ids: ['A-tmp-1-R01', 'A-tmp-1-R02'] };
  const first = canonicalizeIds({ articles: [tmp], rules, changes: [change] });
  const articleId = first.articles[0].id;
  assert.match(articleId, /^A-[0-9a-f]{10}$/);
  assert.equal(first.rules[0].id, `${articleId}-R01`);
  assert.equal(first.rules[0].article_id, articleId);
  assert.equal(first.changes[0].id, `C-${articleId}`);
  assert.deepEqual(first.changes[0].rule_ids, [`${articleId}-R01`, `${articleId}-R02`]);
  // 同样内容再次提取得到同样 ID（跨次运行去重的基础）；标题变化则是另一篇文章
  assert.equal(canonicalizeIds({ articles: [{ ...tmp, overview: '措辞略变' }] }).articles[0].id, articleId);
  assert.notEqual(canonicalizeIds({ articles: [{ ...tmp, title: '另一个标题' }] }).articles[0].id, articleId);
  // 正式 ID 不改动
  assert.equal(canonicalizeIds({ articles: [kit().articles[0]] }).articles[0].id, kit().articles[0].id);
});

test('planMerge：新增 / 未变化 / 原地替换 / --keep-history 追加修订', () => {
  const [article] = kit().articles;
  const incoming = [article, { ...kit(1).articles[0] }];
  const empty = planMerge('articles', incoming, []);
  assert.deepEqual(empty.decisions.map((d) => d.action), ['added', 'added']);
  assert.equal(empty.rows.length, 2);

  const again = planMerge('articles', [article], incoming);
  assert.deepEqual(again.decisions.map((d) => d.action), ['unchanged']);
  const edited = { ...article, overview: '更新后的概述' };
  const replaced = planMerge('articles', [edited], incoming);
  assert.deepEqual(replaced.decisions.map((d) => d.action), ['replaced']);
  assert.equal(replaced.rows[0].record.overview, '更新后的概述');
  assert.equal(replaced.rows.length, 2, '原地替换不增加行');
  const revised = planMerge('articles', [edited], incoming, { keepHistory: true });
  assert.deepEqual(revised.decisions.map((d) => [d.action, d.revision]), [['revised', 2]]);
  assert.equal(revised.rows.length, 3);
  assert.equal(revised.rows[0].record.overview, article.overview, '旧修订保留');
  // 再来一条内容不同、修订号更大的记录：按 (id, revision) 不存在 → 新增
  const later = planMerge('articles', [{ ...article, revision: 5, overview: 'v5' }], incoming);
  assert.deepEqual(later.decisions.map((d) => d.action), ['added']);
});

test('checkIntegrity：悬空引用与 rule_ids 不一致会被指出；只合并规则时以知识库现有文章为准', () => {
  const k = kit();
  const planned = {
    articles: planMerge('articles', k.articles, []),
    rules: planMerge('rules', k.rules, []),
    changes: planMerge('changes', k.changes, []),
  };
  assert.deepEqual(checkIntegrity(planned), []);

  const dangling = {
    articles: planMerge('articles', k.articles, []),
    rules: planMerge('rules', [{ ...k.rules[0], article_id: 'A-99' }], []),
    changes: planMerge('changes', [{ ...k.changes[0], article_id: 'A-98', rule_ids: ['A-01-R01'] }], []),
  };
  const problems = checkIntegrity(dangling);
  assert.equal(problems.length, 3, JSON.stringify(problems));
  assert.match(problems.map((p) => p.message).join('\n'), /A-99@1 不存在/);
  assert.match(problems.map((p) => p.message).join('\n'), /A-98@1 不存在/);
  assert.match(problems.map((p) => p.message).join('\n'), /rule_ids 与实际规则不一致/);

  // 只合并一条规则：main 里传给 checkIntegrity 的是「规划后的全集行」——规则用 planned.rows（含现有+incoming），文章用知识库现有记录
  const rowsOf = (records) => records.map((record) => ({ record, state: 'existing' }));
  const sameRule = planMerge('rules', [{ ...k.rules[0] }], k.rules);
  assert.deepEqual(checkIntegrity({ rules: sameRule }, { articles: rowsOf(k.articles), rules: sameRule.rows }), []);
  const extraRule = planMerge('rules', [{ ...k.rules[0], id: 'A-01-R09' }], k.rules);
  const orphan = checkIntegrity({ rules: extraRule }, { articles: rowsOf(k.articles), rules: extraRule.rows });
  assert.equal(orphan.length, 1);
  assert.match(orphan[0].message, /多出 \["A-01-R09"\]/);
});

test('CLI：首次写入 → 幂等 → 替换有备份 → --keep-history → 阻塞不写入 → 扩展名沿用', { timeout: 60_000 }, () => {
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
  const into = join(root, 'knowledge');
  const staging = writeStaging('staging-1', kit());
  assert.equal(run('--help').status, EXIT.OK);
  assert.equal(run('--into', into).status, EXIT.USAGE);

  const first = run('--from', staging, '--into', into);
  assert.equal(first.status, EXIT.OK, first.stderr);
  assert.match(first.stdout, /articles\s+新增 1\s+替换 0/);
  assert.match(first.stdout, /已写入/);
  assert.deepEqual(readdirSync(into).sort(), ['_runs', 'articles.jsonl', 'changes.jsonl', 'rules.jsonl']);
  assert.deepEqual(read(into, 'articles'), kit().articles);
  assert.deepEqual(read(into, 'rules'), kit().rules);
  assert.deepEqual(read(into, 'changes'), kit().changes);
  assert.ok(existsSync(join(into, '_runs')), '合并报告写在 _runs/');

  // 幂等：同样内容再合并一次 → 全部未变化，不写盘、不备份
  const second = run('--from', staging, '--into', into, '--json');
  assert.equal(second.status, EXIT.OK, second.stdout + second.stderr);
  const report2 = JSON.parse(second.stdout);
  assert.equal(report2.mode, 'noop');
  assert.equal(report2.types.articles.unchanged, 1);
  assert.equal(report2.types.rules.unchanged, 2);
  assert.equal(report2.types.changes.unchanged, 1);
  assert.equal(existsSync(join(into, '_backup')), false);
  assert.equal(read(into, 'articles').length, 1);

  // 暂存内容改了（overview + 对应建议） → 默认原地替换并备份
  const k2 = kit();
  k2.articles[0] = { ...k2.articles[0], overview: '替换后的概述' };
  k2.changes[0] = { ...k2.changes[0], review_question: '替换后的问题' };
  const staging2 = writeStaging('staging-2', k2);
  const third = run('--from', staging2, '--into', into);
  assert.equal(third.status, EXIT.OK, third.stderr);
  assert.match(third.stdout, /articles\s+新增 0\s+替换 1/);
  assert.match(third.stdout, /changes\s+新增 0\s+替换 1/);
  assert.equal(read(into, 'articles')[0].overview, '替换后的概述');
  const backupDirs = readdirSync(join(into, '_backup'));
  assert.equal(backupDirs.length, 1);
  assert.deepEqual(readdirSync(join(into, '_backup', backupDirs[0])).sort(), ['articles.jsonl', 'changes.jsonl']);
  assert.equal(readJsonlRecordsSync(join(into, '_backup', backupDirs[0], 'articles.jsonl')).records[0].overview, kit().articles[0].overview);

  // --keep-history：同 id 不同内容 → 追加修订号 +1（规则/建议需随之指向新修订，否则阻塞）
  const k3 = kit();
  k3.articles[0] = { ...k3.articles[0], overview: '第二版概述' };
  const staging3 = writeStaging('staging-3', k3);
  const conflict = run('--from', staging3, '--into', into, '--keep-history');
  assert.equal(conflict.status, EXIT.INVALID, '文章升到修订 2 但规则仍指向修订 1 → 不一致，拒绝写入');
  assert.match(conflict.stdout, /rule_ids 与实际规则不一致/);
  const fourth = run('--from', staging3, '--into', into, '--keep-history', '--type', 'articles', '--allow-dangling');
  assert.equal(fourth.status, EXIT.OK, fourth.stderr);
  assert.match(fourth.stdout, /追加修订 1/);
  const history = read(into, 'articles');
  assert.deepEqual(history.map((a) => a.revision), [1, 2]);
  assert.equal(history[1].overview, '第二版概述');

  // 阻塞：example=true、schema_version 不对、悬空引用 → 不写入
  const bad = writeStaging('staging-bad', {
    articles: [{ ...kit(2).articles[0], example: true }],
    rules: [{ ...kit(2).rules[0], article_revision: 9 }],
    changes: [{ ...kit(2).changes[0], id: 'C-bad', schema_version: '1.0' }],
  });
  const blocked = run('--from', bad, '--into', into);
  assert.equal(blocked.status, EXIT.INVALID);
  assert.match(blocked.stdout, /example 为 true/);
  assert.match(blocked.stdout, /schema_version 必须为 2.0/);
  assert.match(blocked.stdout, /引用的文章修订 .*@9 不存在/);
  assert.match(blocked.stdout, /有阻塞项，未写入/);
  assert.equal(read(into, 'articles').length, 2, '阻塞时知识库不变');

  // 临时 ID 经合并变成稳定 ID；再合并同样内容 → 未变化
  const tmpKit = kit(3);
  tmpKit.articles[0] = { ...tmpKit.articles[0], id: 'A-tmp-x' };
  tmpKit.rules = tmpKit.rules.map((r, i) => ({ ...r, id: `A-tmp-x-R0${i + 1}`, article_id: 'A-tmp-x' }));
  tmpKit.changes = tmpKit.changes.map((c) => ({ ...c, id: 'C-A-tmp-x', article_id: 'A-tmp-x', rule_ids: tmpKit.rules.map((r) => r.id) }));
  const stagingTmp = writeStaging('staging-tmp', tmpKit);
  const viaTmp = run('--from', stagingTmp, '--into', into);
  assert.equal(viaTmp.status, EXIT.OK, viaTmp.stdout + viaTmp.stderr);
  const stored = read(into, 'articles').find((a) => a.title === tmpKit.articles[0].title);
  assert.match(stored.id, /^A-[0-9a-f]{10}$/);
  const againTmp = run('--from', stagingTmp, '--into', into, '--json');
  assert.equal(JSON.parse(againTmp.stdout).types.articles.unchanged, 1);

  // --dry-run 与 --report
  const k5 = kit(4);
  const dry = run('--from', writeStaging('staging-5', k5), '--into', into, '--dry-run', '--report', join(root, 'report.json'), '--json');
  assert.equal(JSON.parse(dry.stdout).mode, 'dry-run');
  assert.ok(existsSync(join(root, 'report.json')));
  assert.equal(read(into, 'articles').some((a) => a.id === k5.articles[0].id), false);

  // 已有文件是 .json 扩展名时沿用
  const jsonDir = join(root, 'knowledge-json');
  mkdirSync(jsonDir);
  writeFileSync(join(jsonDir, 'articles.json'), '');
  const asJson = run('--from', staging, '--into', jsonDir);
  assert.equal(asJson.status, EXIT.OK, asJson.stderr);
  assert.deepEqual(readdirSync(jsonDir).filter((f) => /^articles\./.test(f)), ['articles.json']);
  assert.equal(read(jsonDir, 'articles', 'json').length, 1);
  assert.equal(run('--from', join(root, 'nope'), '--into', into).status, EXIT.USAGE);
  assert.equal(run('--from', staging, '--into', into, '--type', 'bogus').status, EXIT.USAGE);
});
