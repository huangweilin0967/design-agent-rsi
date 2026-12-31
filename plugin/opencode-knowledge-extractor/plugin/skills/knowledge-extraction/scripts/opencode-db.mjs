/**
 * opencode-db.mjs —— 读写 OpenCode v2 会话库（SQLite）的最小封装，零 npm 依赖。
 *
 * 优先使用 Node 内置的 node:sqlite（Node ≥ 22.5）；不可用时回退到 sqlite3 命令行（macOS 与多数 Linux 自带）。
 * 采集器只用 all() 做只读查询；createDatabase() 仅供测试生成合成会话库。两种句柄接口一致：
 *   all(sql, params) → 行对象数组（参数用 ? 占位，按位置绑定）
 *   run(sql, params) / exec(sql) / close()
 *   kind → 'node:sqlite' | 'sqlite3-cli'
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';

const nodeRequire = createRequire(import.meta.url);

/** Node 内置的 node:sqlite（Node ≥ 22.5）；不存在（Node 20）或被禁用时返回 undefined，调用方回退到 sqlite3 CLI。 */
function loadNodeSqlite() {
  try {
    return nodeRequire('node:sqlite');
  } catch {
    return undefined;
  }
}

/** 把参数以 SQL 字面量内联（只给 sqlite3 CLI 回退用；参数都来自脚本内部或白名单，不直接来自用户输入）。 */
function literal(value) {
  if (value === null || value === undefined) return 'NULL';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NULL';
  if (typeof value === 'bigint') return String(value);
  if (typeof value === 'boolean') return value ? '1' : '0';
  return `'${String(value).replace(/'/g, "''")}'`;
}

function inline(sql, params = []) {
  let index = 0;
  return sql.replace(/\?/g, () => literal(params[index++]));
}

class NodeHandle {
  constructor(db) {
    this.db = db;
    this.kind = 'node:sqlite';
  }
  all(sql, params = []) {
    return this.db.prepare(sql).all(...params).map((row) => ({ ...row }));
  }
  run(sql, params = []) {
    return this.db.prepare(sql).run(...params);
  }
  exec(sql) {
    this.db.exec(sql);
  }
  close() {
    this.db.close();
  }
}

class CliHandle {
  constructor(path) {
    this.path = path;
    this.kind = 'sqlite3-cli';
  }
  #invoke(flags, sql) {
    const result = spawnSync('sqlite3', [...flags, this.path, sql], { encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
    if (result.error) throw new Error(`无法执行 sqlite3（${result.error.message}）；请改用 Node ≥ 22.5，或安装 sqlite3 命令行`);
    if (result.status !== 0) throw new Error((result.stderr || '').trim() || `sqlite3 退出码 ${result.status}`);
    return result.stdout;
  }
  all(sql, params = []) {
    const text = this.#invoke(['-readonly', '-json'], inline(sql, params)).trim();
    return text ? JSON.parse(text) : [];
  }
  run(sql, params = []) {
    this.#invoke([], inline(sql, params));
  }
  exec(sql) {
    this.#invoke([], sql);
  }
  close() {}
}

/**
 * 打开数据库句柄（同步）。默认只读：只读打开 WAL 库失败时退回普通模式（本模块从不执行写语句），再失败则回退到 sqlite3 CLI。
 * @param path - opencode.db 路径
 * @param {{ readOnly?: boolean }} options
 */
export function openDatabaseSync(path, { readOnly = true } = {}) {
  const sqlite = loadNodeSqlite();
  if (sqlite) {
    try {
      return new NodeHandle(new sqlite.DatabaseSync(path, { readOnly }));
    } catch (error) {
      // 只读打开失败：库文件不存在就按打不开报错（不能退回普通模式，否则会凭空创建一个空库）
      if (!readOnly || !existsSync(path)) throw error;
    }
    try {
      return new NodeHandle(new sqlite.DatabaseSync(path));
    } catch {
      // 落到 CLI 回退
    }
  }
  return new CliHandle(path);
}

/** 打开数据库句柄（异步形式，供采集器 main() 里 await 使用；内部就是同步打开）。 */
export async function openDatabase(path, options) {
  return openDatabaseSync(path, options);
}

/** 测试用：创建（或覆盖）一个可写的空库文件，返回句柄。 */
export function createDatabase(path) {
  const handle = openDatabaseSync(path, { readOnly: false });
  handle.exec('PRAGMA foreign_keys = OFF');
  return handle;
}

/** 判断表是否存在。 */
export function tableExists(db, name) {
  return db.all("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?", [name]).length > 0;
}
