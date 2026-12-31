/**
 * install.sh 测试：在 UTF-8 locale 下用 POSIX sh 跑安装脚本的各条路径。
 * 背景：macOS 的 /bin/sh 是 bash 3.2，UTF-8 locale 下会把紧跟在 $变量 后面的多字节字符（如全角括号）吞进变量名，
 * 配合 set -u 直接报 "unbound variable"；本测试保证这种写法不会回归。
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, '..');
const script = join(ROOT, 'install.sh');
const root = mkdtempSync(join(tmpdir(), 'opencode-install-test-'));
after(() => rmSync(root, { recursive: true, force: true }));

const shell = existsSync('/bin/sh') ? '/bin/sh' : 'sh';
const run = (...args) => spawnSync(shell, [script, ...args], {
  encoding: 'utf8',
  env: { ...process.env, LC_ALL: 'en_US.UTF-8', LANG: 'en_US.UTF-8', XDG_CONFIG_HOME: join(root, 'xdg') },
});

test('install.sh：源码里没有“裸 $变量 紧跟非 ASCII 字符”的写法（bash 3.2 + UTF-8 + set -u 会把它当变量名的一部分）', () => {
  const text = readFileSync(script, 'utf8');
  const bare = /\$[A-Za-z_][A-Za-z_0-9]*(?=[^\x00-\x7F])/g;
  assert.deepEqual([...text.matchAll(bare)].map((m) => m[0]), []);
  // 对照：带花括号的写法是安全的
  assert.match(text, /\$\{DST\}（\$\{ACTION\}）/);
});

test('install.sh：--help / --dry-run 在 UTF-8 locale 下正常输出', () => {
  const help = run('--help');
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /\.\/install\.sh --link/);
  const dry = run('--dry-run', '--project', join(root, 'p-dry'));
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /（copy）/);
  assert.ok(existsSync(join(root, 'p-dry')) === false || !existsSync(join(root, 'p-dry', '.opencode')), 'dry-run 不创建插件目录');
  const dryUninstall = run('--dry-run', '--uninstall', '--project', join(root, 'p-dry'));
  assert.equal(dryUninstall.status, 0, dryUninstall.stderr);
  assert.match(dryUninstall.stdout, /（卸载）/);
  assert.equal(run('--dry-run').status, 0, '全局路径的 dry-run 也不报错');
});

test('install.sh：复制安装 → 文件齐全且逐字节一致 → 卸载干净', () => {
  const project = join(root, 'p-copy');
  const install = run('--project', project);
  assert.equal(install.status, 0, install.stderr);
  assert.match(install.stdout, /安装完成/);
  const dst = join(project, '.opencode', 'plugins', 'opencode-knowledge-extractor');
  for (const file of ['index.js', 'defs.mjs', 'package.json', 'plugin/agents/knowledge-extractor.md', 'plugin/skills/knowledge-extraction/SKILL.md', 'plugin/skills/knowledge-extraction/scripts/collect-opencode-sessions.mjs']) {
    assert.ok(existsSync(join(dst, file)), `缺少 ${file}`);
    assert.equal(readFileSync(join(dst, file), 'utf8'), readFileSync(join(ROOT, file), 'utf8'), `${file} 应与源文件一致`);
  }
  assert.equal(existsSync(join(dst, 'test')), false, '不复制 test/');
  assert.equal(existsSync(join(dst, 'testcases')), false, '不复制 testcases/');
  const uninstall = run('--uninstall', '--project', project);
  assert.equal(uninstall.status, 0, uninstall.stderr);
  assert.equal(existsSync(dst), false);
  const again = run('--uninstall', '--project', project);
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /未安装/);
});

test('install.sh：--link 用符号链接；缺值 / 未知参数按用法错误退出并给提示', () => {
  const project = join(root, 'p-link');
  const link = run('--link', '--project', project);
  assert.equal(link.status, 0, link.stderr);
  const dst = join(project, '.opencode', 'plugins', 'opencode-knowledge-extractor');
  assert.equal(lstatSync(dst).isSymbolicLink(), true);
  assert.deepEqual(readdirSync(dst).sort(), readdirSync(ROOT).sort(), '链接指向整个包目录');
  const missing = run('--project');
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /选项 --project 后面要跟一个值/);
  const unknown = run('--bogus');
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /未知参数: --bogus/);
});
