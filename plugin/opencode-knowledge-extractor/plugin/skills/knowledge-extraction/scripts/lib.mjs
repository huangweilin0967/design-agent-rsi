/**
 * 共享工具：命令行参数解析、JSONL 读写、原子写文件、稳定 ID、时间解析。
 * 零依赖，Node ≥ 20，供 collect / validate / merge 三个脚本使用。
 */
import { createHash, randomUUID } from 'node:crypto';
import { constants, createReadStream, readFileSync } from 'node:fs';
import { access, mkdir, readFile, rename, writeFile, readdir, copyFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { userInfo } from 'node:os';

/** 默认输出目录（相对调用时的工作目录）。 */
export const DEFAULT_KNOWLEDGE_DIR = './knowledge';

/** 三个交付对象及其文件名（不含扩展名）。 */
export const RECORD_TYPES = Object.freeze([
  { type: 'articles', schemaRef: 'article', label: '知识文章' },
  { type: 'rules', schemaRef: 'rule', label: '规则' },
  { type: 'changes', schemaRef: 'change', label: '变更建议' },
]);

/**
 * 极简参数解析：`--key value`、`--key=value`、`--flag`、`--no-flag`。
 * 返回对象的键与命令行上的键**完全一致**（保留连字符，如 `sessions-dir`），
 * spec 形如 `{ 'sessions-dir': { value: true }, force: { flag: true } }`；未声明的键按取值处理。
 * @param argv - process.argv.slice(2)
 * @param spec - 声明哪些 key 是布尔开关。
 * @returns 解析后的对象；位置参数放在 `_`。
 */
export function parseArgs(argv, spec = {}) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      out._.push(arg);
      continue;
    }
    const eq = arg.indexOf('=');
    const rawKey = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    // `--no-<flag>` 显式关闭一个布尔开关。
    if (rawKey.startsWith('no-') && spec[rawKey.slice(3)]?.flag === true) {
      out[rawKey.slice(3)] = false;
      continue;
    }
    if (spec[rawKey]?.flag === true) {
      out[rawKey] = eq === -1 ? true : !/^(false|0|no)$/i.test(arg.slice(eq + 1));
      continue;
    }
    if (eq !== -1) out[rawKey] = arg.slice(eq + 1);
    else if (i + 1 < argv.length && !argv[i + 1].startsWith('--')) out[rawKey] = argv[++i];
    else out[rawKey] = '';
  }
  return out;
}

/** 解析 `7d` / `12h` / `2026-12-01` / `2026-12-01T10:00:00Z` 为毫秒时间戳；无法解析返回 undefined。 */
export function parseSince(value, now = Date.now()) {
  if (value === undefined || value === null || value === '') return undefined;
  const match = /^(\d+)([dhwm])$/i.exec(value);
  if (match) {
    const n = Number(match[1]);
    const unit = { d: 86_400_000, h: 3_600_000, w: 7 * 86_400_000, m: 60_000 }[match[2].toLowerCase()];
    return now - n * unit;
  }
  const parsed = Date.parse(value);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/** 规范化 JSON（键排序），用于深比较与稳定哈希。 */
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

/** 结构化深比较。 */
export function deepEqual(a, b) {
  return stableStringify(a) === stableStringify(b);
}

/** sha256 十六进制。 */
export function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

/** 稳定短 ID：前缀 + 内容哈希前 n 位。 */
export function stableId(prefix, key, length = 10) {
  return `${prefix}${sha256(stableStringify(key)).slice(0, length)}`;
}

/** 文件名安全的 slug：英文小写、数字、连字符；非 ASCII 字符按码点转义以保证稳定。 */
export function slugify(text) {
  const lower = String(text).normalize('NFKC').toLowerCase();
  let out = '';
  for (const ch of lower) {
    if (/[a-z0-9]/.test(ch)) out += ch;
    else if (ch === ' ' || ch === '-' || ch === '_' || ch === '.' || ch === '/') out += '-';
    else if (/[\u4e00-\u9fff]/.test(ch)) out += ch; // 保留 CJK，便于阅读
    else out += '-';
  }
  out = out.replace(/-+/g, '-').replace(/^-|-$/g, '');
  return out.length > 0 ? out : 'unknown';
}

/** 会话宿主注入到用户消息里的上下文块，整体剔除。 */
const CONTEXT_BLOCK = /<(environment_context|user_instructions|turn_context|permissions|system-reminder|INSTRUCTIONS)>[\s\S]*?<\/\1>\n?/g;
/** 旧版 AGENTS.md 注入的起始标记，其后全部内容都算注入。 */
const AGENTS_MD_HEADER = /\n# AGENTS\.md instructions[\s\S]*$/;

/**
 * 把用户消息里的注入上下文剥离（<environment_context>、<system-reminder>、AGENTS.md instructions 等）；
 * 剥离后为空则返回 ''，调用方据此把纯注入消息当作没有用户输入。
 */
export function cleanUserText(text) {
  let out = String(text ?? '').replace(CONTEXT_BLOCK, '');
  const header = out.search(AGENTS_MD_HEADER);
  if (header !== -1) out = out.slice(0, header);
  out = out.trim();
  if (/^# AGENTS\.md instructions/.test(out)) return '';
  return out;
}

/** 读取 JSON 文件；不存在返回 undefined。 */
export async function readJsonIfExists(path) {
  try {
    return JSON.parse(await readFile(path, 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return undefined;
    throw error;
  }
}

/** 逐行读取 JSONL（容忍空行），附带 1 起始行号；允许 .json 扩展名的 JSONL 文件。 */
export async function* readJsonl(path) {
  const input = createReadStream(path, { encoding: 'utf8' });
  const lines = createInterface({ input, crlfDelay: Infinity });
  let number = 0;
  for await (const line of lines) {
    number += 1;
    if (line.trim().length === 0) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch (error) {
      yield { line: number, error, raw: line };
      continue;
    }
    yield { line: number, record };
  }
}

/** 读取整个文件并按 JSONL 解析为记录数组（忽略空行；解析失败计数）。 */
export async function readJsonlRecords(path) {
  const records = [];
  let malformed = 0;
  for await (const item of readJsonl(path)) {
    if (item.record === undefined) malformed += 1;
    else records.push(item.record);
  }
  return { records, malformed };
}

/** 同步版本的 readJsonlRecords（小文件、脚本启动路径或测试使用）。 */
export function readJsonlRecordsSync(path) {
  const text = readFileSync(path, 'utf8');
  const records = [];
  let malformed = 0;
  for (const line of text.split('\n')) {
    if (line.trim().length === 0) continue;
    try {
      records.push(JSON.parse(line));
    } catch {
      malformed += 1;
    }
  }
  return { records, malformed };
}

/** 以 JSONL 写出记录（每行一个对象，UTF-8）。 */
export async function writeJsonl(path, records) {
  await mkdirp(dirname(path));
  await writeFileAtomic(path, records.map((r) => `${JSON.stringify(r)}\n`).join(''));
}

/** 写 JSON 文件（2 空格缩进）。 */
export async function writeJson(path, value) {
  await mkdirp(dirname(path));
  await writeFileAtomic(path, `${JSON.stringify(value, null, 2)}\n`);
}

/** 创建目录（含父目录）。 */
export async function mkdirp(path) {
  await mkdir(path, { recursive: true });
}

/** 原子写：先写临时文件再 rename，避免读者看到半截文件。 */
export async function writeFileAtomic(path, content) {
  await mkdirp(dirname(path));
  const temp = `${path}.tmp-${process.pid}-${randomUUID().slice(0, 8)}`;
  await writeFile(temp, content, 'utf8');
  await rename(temp, path);
}

/** 在目录里查找三种记录文件（优先 .jsonl，其次 .json）。 */
export async function findRecordFiles(dir, types = RECORD_TYPES.map((t) => t.type)) {
  const found = {};
  for (const type of types) {
    for (const ext of ['jsonl', 'json']) {
      const path = join(dir, `${type}.${ext}`);
      try {
        await access(path, constants.R_OK);
        found[type] = path;
        break;
      } catch {
        // 不存在，尝试下一个扩展名
      }
    }
  }
  return found;
}

/** 递归列出目录下满足谓词的文件；目录不存在返回空数组。 */
export async function listFiles(root, predicate = () => true) {
  const out = [];
  async function walk(dir) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch (error) {
      if (error.code === 'ENOENT') return;
      throw error;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile() && predicate(full)) out.push(full);
    }
  }
  await walk(root);
  return out.sort();
}

/** ISO 时间戳的紧凑形式，用于 run id / 备份目录。 */
export function compactTimestamp(date = new Date()) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

/** 本地使用者的稳定化名（sha256，不含任何真实身份信息）；salt 由调用方给（OpenCode 采集器用会话库所在目录）。 */
export function designerPseudonym(salt = '') {
  let user = 'unknown';
  try {
    user = userInfo().username;
  } catch {
    // 某些环境无法读取用户名，仍可用
  }
  return `d_${sha256(`${salt}\n${user}`).slice(0, 12)}`;
}

/** 递归复制目录。 */
export async function copyDir(from, to) {
  await mkdirp(to);
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const src = join(from, entry.name);
    const dest = join(to, entry.name);
    if (entry.isDirectory()) await copyDir(src, dest);
    else await copyFile(src, dest);
  }
}

/** 退出码：校验/合并脚本统一用 0 成功、1 校验失败、2 用法错误。 */
export const EXIT = Object.freeze({ OK: 0, INVALID: 1, USAGE: 2 });
