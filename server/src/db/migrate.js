'use strict'
/**
 * 启动时自动建表（运维零手工）：服务启动 → 执行 sql/schema.sql（全部 IF NOT EXISTS，幂等）
 * → 补历史增量列（老库升级）→ 在 kb_schema_migrations 记版本。全部可重复执行。
 *
 * 权限说明：DB_USER 需要对 DB_NAME 有 CREATE/ALTER/INDEX 权限；若账号没有 CREATE DATABASE 权限，
 * 需 DBA 先建好库（utf8mb4），代码会跳过建库步骤继续建表。
 */
const fs = require('fs')
const path = require('path')
const { pool } = require('../db/pool')
const config = require('../config')

const SCHEMA_FILE = path.join(__dirname, '..', '..', 'sql', 'schema.sql')

/** 增量迁移：老库升级用（schema.sql 的 IF NOT EXISTS 不会给已有表补列，所以单独 ALTER）
 *  每项幂等：列已存在则跳过（MySQL 5.7 无 ADD COLUMN IF NOT EXISTS，靠 information_schema 判断） */
const INCREMENTAL = [
  { table: 'kb_article', column: 'domain',         ddl: "VARCHAR(64) DEFAULT '通用设计'   COMMENT '业务领域（取 scope.domain，无则默认「通用设计」）' AFTER tag" },
  { table: 'kb_article', column: 'owner_team',     ddl: "VARCHAR(64) DEFAULT '平台规范组' COMMENT '维护团队（取 scope.owner_team，无则默认「平台规范组」）' AFTER domain" },
  { table: 'kb_rule',    column: 'depends_on_json', ddl: "JSON NULL COMMENT '依赖的其他规则 ID（文档 2.2：规则之间有依赖时）' AFTER artifact_verified" },
  { table: 'kb_rule',    column: 'authorized_at', ddl: "DATETIME DEFAULT NULL COMMENT '授权为可生成的时间（recall/authorize 写入）' AFTER depends_on_json" },
  { table: 'kb_rule',    column: 'authorized_by', ddl: "VARCHAR(64) DEFAULT NULL COMMENT '授权人' AFTER authorized_at" },
  { table: 'kb_rule',    column: 'decision_json', ddl: "JSON DEFAULT NULL COMMENT '授权/撤回决定记录' AFTER authorized_by" }
]
const INDEXES = [
  { table: 'kb_rule',    name: 'idx_rule_recall',  ddl: '(is_example, status, use_type)' },
  { table: 'kb_article', name: 'idx_article_recall', ddl: '(is_example, status)' },
  { table: 'kb_article', name: 'idx_article_domain', ddl: '(domain)' }
]

async function columnExists(conn, table, column) {
  const [rows] = await conn.query(
    'SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ? LIMIT 1',
    [table, column])
  return rows.length > 0
}
async function indexExists(conn, table, name) {
  const [rows] = await conn.query('SHOW INDEX FROM ?? WHERE Key_name = ?', [table, name])
  return rows.length > 0
}

async function migrate() {
  const conn = await pool.getConnection()
  const log = []
  try {
    // 1) 建库（没权限就跳过，由 DBA 预建）
    try {
      await conn.query(`CREATE DATABASE IF NOT EXISTS \`${config.db.database}\` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`)
      log.push(`database ok: ${config.db.database}`)
    } catch (e) {
      if (e.code === 'ER_DBACCESS_DENIED_ERROR' || e.code === 'ER_ACCESS_DENIED_ERROR') log.push(`database skipped (no CREATE privilege, expect pre-created): ${e.message}`)
      else throw e
    }
    await conn.query(`USE \`${config.db.database}\``)

    await conn.query(`USE \`${config.db.database}\``)
    // 2) 建表：执行 schema.sql（多条语句，multipleStatements）
    const sql = fs.readFileSync(SCHEMA_FILE, 'utf8')
    await conn.query(sql)
    const [tables] = await conn.query('SHOW TABLES')
    log.push(`schema applied: ${tables.length} tables (${tables.map(t => Object.values(t)[0]).join(', ')})`)

    // 3) 增量补列 / 补索引（老库升级）
    for (const m of INCREMENTAL) {
      if (!(await columnExists(conn, m.table, m.column))) {
        await conn.query(`ALTER TABLE \`${m.table}\` ADD COLUMN \`${m.column}\` ${m.ddl}`)
        log.push(`column added: ${m.table}.${m.column}`)
      }
    }
    for (const ix of INDEXES) {
      if (!(await indexExists(conn, ix.table, ix.name))) {
        await conn.query(`ALTER TABLE \`${ix.table}\` ADD INDEX \`${ix.name}\` ${ix.ddl}`)
        log.push(`index added: ${ix.table}.${ix.name}`)
      }
    }

    // 4) 记录版本（INSERT IGNORE：version 有 UNIQUE 键，重复启动不报错，比先查再插更稳）
    const [res] = await conn.query(
      'INSERT IGNORE INTO kb_schema_migrations (version, note) VALUES (?, ?)', [1, 'initial auto-migration'])
    if (res.affectedRows) log.push('migration record: v1')
    return log
  } finally { conn.release() }
}

module.exports = migrate
