/**
 * 共享脚本的回归测试（在 DSH 包里守护）：
 *   1. merge canonicalizeIds 把 checks[].id 里的临时规则 ID 一起改写——
 *      旧版只改写文章 / 规则 / 建议 ID，合并后的检查项仍叫 `A-tmp-…-R01-T01`，指向不存在的文章；
 *   2. 经符号链接路径（如 ~/.dsh/profiles/<p>/node_modules/@local/… → 源码目录）调用脚本时 main 真正执行——
 *      旧判断拿未解析的 argv[1] 与已被 Node 解析成真实路径的 import.meta.url 比较，静默退出 0 且无产物。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonicalizeIds } from '../skills/knowledge-extraction/scripts/merge-knowledge.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const scripts = resolve(here, '..', 'skills', 'knowledge-extraction', 'scripts');

test('canonicalizeIds：检查项 ID 随规则 ID 一起改写，不再残留 A-tmp 前缀', () => {
  const out = canonicalizeIds({
    articles: [
      {
        id: 'A-tmp-demo', revision: 1, title: '演示', category: '设计规范', subcategory: '布局与适配规范',
        scope: { level: 'project', project_id: 'p' }, rule_ids: ['A-tmp-demo-R01', 'A-tmp-demo-R02'],
      },
    ],
    rules: [
      {
        id: 'A-tmp-demo-R01', article_id: 'A-tmp-demo', article_revision: 1,
        checks: [{ id: 'A-tmp-demo-R01-T01' }, { id: 'A-tmp-demo-R01-T02' }, { id: 'custom-check' }],
      },
      { id: 'A-tmp-demo-R02', article_id: 'A-tmp-demo', article_revision: 1 },
    ],
    changes: [{ id: 'C-A-tmp-demo', article_id: 'A-tmp-demo', article_revision: 1, rule_ids: ['A-tmp-demo-R01'] }],
  });
  const aid = out.articles[0].id;
  assert.match(aid, /^A-[0-9a-f]{10}$/);
  const [r01, r02] = out.rules;
  assert.equal(r01.id, `${aid}-R01`);
  assert.deepEqual(r01.checks.map((t) => t.id), [`${aid}-R01-T01`, `${aid}-R01-T02`, 'custom-check']);
  assert.equal(r02.id, `${aid}-R02`);
  assert.ok(!('checks' in r02), '原本没有 checks 的规则不应被加上 checks 键');
  assert.equal(out.changes[0].id, `C-${aid}`);
  assert.deepEqual(out.articles[0].rule_ids, [`${aid}-R01`, `${aid}-R02`]);
});

test('经符号链接目录调用三个脚本时 main 真正执行（不再静默退出）', (t) => {
  const tmp = mkdtempSync(join(tmpdir(), 'dsh-kx-link-'));
  t.after(() => rmSync(tmp, { recursive: true, force: true }));
  // 模拟 profile 目录下 node_modules/@local/dsh-knowledge-extractor 链接到源码目录的情形。
  const link = join(tmp, 'linked-scripts');
  symlinkSync(scripts, link, 'dir');
  mkdirSync(join(tmp, 'sessions'));

  const silent = (r) => r.status === 0 && r.stdout === '' && r.stderr === '';
  for (const [name, args] of [
    ['collect-dsh-sessions.mjs', ['--dry-run', '--json', '--out', join(tmp, 'out'), '--sessions-dir', join(tmp, 'sessions')]],
    ['validate-knowledge.mjs', ['--help']],
    ['merge-knowledge.mjs', ['--help']],
  ]) {
    const r = spawnSync(process.execPath, [join(link, name), ...args], { encoding: 'utf8' });
    assert.ok(!silent(r), `${name} 经符号链接调用时静默退出（退出码 0 且无任何输出）`);
  }

  // 采集脚本还要真的产出 run 报告。
  const r = spawnSync(
    process.execPath,
    [join(link, 'collect-dsh-sessions.mjs'), '--dry-run', '--json', '--out', join(tmp, 'out'), '--sessions-dir', join(tmp, 'sessions')],
    { encoding: 'utf8' },
  );
  assert.equal(r.status, 0, r.stderr);
  const run = JSON.parse(r.stdout);
  assert.equal(run.source, 'dsh');
  assert.equal(run.collected, 0);
});
