'use strict'
/**
 * 导入服务：JSONL → ajv 结构校验（schema.json, draft 2020-12）→ upsert 入库 → 一致性报告。
 * 逐行处理，单行失败不阻断整批；重复导入按自然键覆盖（同一消息重复导入不增计数）。
 */
const fs = require('fs')
const path = require('path')
const Ajv = require('ajv/dist/2020').default
const addFormats = require('ajv-formats')
const { q, exec, pool, parseJson } = require('../db/pool')
const { articleRecordToRow, ruleRecordToRow, changeRecordToRow } = require('./rows')

const schemaPath = path.join(__dirname, '..', '..', 'schema', 'schema.json')
const schema = JSON.parse(fs.readFileSync(schemaPath, 'utf8'))

const ajv = new Ajv({ strict: false, allErrors: true })
addFormats(ajv)
const validators = {
  article: ajv.compile({ ...schema, $ref: '#/$defs/article' }),
  rule: ajv.compile({ ...schema, $ref: '#/$defs/rule' }),
  change: ajv.compile({ ...schema, $ref: '#/$defs/change' })
}

/** 记录类型识别（顺序敏感：rule/change 都带 article_id） */
function detectType(rec) {
  if (rec.article_id && 'when' in rec && 'then' in rec && 'revision' in rec) return 'rule'
  if (rec.article_id && 'action' in rec && 'baseline' in rec) return 'change'
  if ('rule_ids' in rec && 'scope' in rec && 'overview' in rec) return 'article'
  return null
}

function errText(errors) {
  return (errors || []).map(e => `${e.instancePath || '/'} ${e.message}`).join('; ').slice(0, 300)
}

const ARTICLE_COLS = 'id, revision, schema_version, is_example, category, subcategory, tag, domain, owner_team, scope_level, scope_project_id, scope_domain, scope_version, scope_context, status, title, overview, scenario, boundary, rationale, rationale_type, examples_json, resources_json, rule_ids_json, evidence_json, gaps_json, interpretation'
function upsertArticle(row) {
  const update = ARTICLE_COLS.split(', ').filter(c => c !== 'id' && c !== 'revision')
    .map(c => `\`${c}\` = VALUES(\`${c}\`)`).join(', ')
  const sql = `INSERT INTO kb_article (${ARTICLE_COLS}) VALUES (${ARTICLE_COLS.split(', ').map(() => '?').join(', ')})
    ON DUPLICATE KEY UPDATE ${update}`
  const vals = ARTICLE_COLS.split(', ').map(c => row[c] === undefined ? null : row[c])
  return exec(sql, vals)
}

const RULE_COLS = 'id, revision, article_id, article_revision, schema_version, is_example, status, use_type, target, when_cond, then_text, exception_text, why, fields_json, evidence_ids_json, checks_json, depends_on_json, artifact_verified'
function upsertRule(row) {
  const update = RULE_COLS.split(', ').filter(c => c !== 'id' && c !== 'revision')
    .map(c => `\`${c}\` = VALUES(\`${c}\`)`).join(', ')
  const sql = `INSERT INTO kb_rule (${RULE_COLS}) VALUES (${RULE_COLS.split(', ').map(() => '?').join(', ')})
    ON DUPLICATE KEY UPDATE ${update}`
  const vals = RULE_COLS.split(', ').map(c => row[c] === undefined ? null : row[c])
  return exec(sql, vals)
}

const CHANGE_COLS = 'id, article_id, article_revision, schema_version, is_example, scope_level, scope_project_id, scope_domain, scope_version, scope_context, rule_ids_json, action, baseline_json, change_text, counts_json, minimum_json, window_json, route, review_question, missing, status, evidence_ids_json, published_delta'
function upsertChange(row) {
  const update = CHANGE_COLS.split(', ').filter(c => c !== 'id')
    .map(c => `\`${c}\` = VALUES(\`${c}\`)`).join(', ')
  const sql = `INSERT INTO kb_change (${CHANGE_COLS}) VALUES (${CHANGE_COLS.split(', ').map(() => '?').join(', ')})
    ON DUPLICATE KEY UPDATE ${update}`
  const vals = CHANGE_COLS.split(', ').map(c => row[c] === undefined ? null : row[c])
  return exec(sql, vals)
}

/** 批后一致性检查（开发验收第 1 条） */
async function consistencyReport() {
  const unresolved = await q(
    `SELECT r.id, r.article_id, r.article_revision FROM kb_rule r
     LEFT JOIN kb_article a ON a.id = r.article_id AND a.revision = r.article_revision
     WHERE a.id IS NULL`
  )
  const mismatches = await q('SELECT id, revision, rule_ids_json FROM kb_article')
  const mismatch = []
  for (const a of mismatches) {
    const declared = parseJson(a.rule_ids_json) || []
    const actualRows = await q(
      'SELECT id FROM kb_rule WHERE article_id = ? AND article_revision = ?', [a.id, a.revision]
    )
    const actual = actualRows.map(r => r.id)
    const d = new Set(declared), t = new Set(actual)
    const missing = [...d].filter(x => !t.has(x))
    const extra = [...t].filter(x => !d.has(x))
    if (missing.length || extra.length) {
      mismatch.push({ article: `${a.id} r${a.revision}`, declared, actual, missing, extra })
    }
  }
  return {
    unresolved_rules: unresolved.map(r => ({ rule: r.id, article: `${r.article_id} r${r.article_revision}` })),
    rule_id_mismatch: mismatch
  }
}

/**
 * 导入主入口。
 * @param {string} content JSONL 文本
 * @param {string} typeHint auto|articles|rules|changes
 * @param {string} source 来源说明
 */
async function importJsonl(content, typeHint = 'auto', source = 'manual', operator = null) {
  const lines = content.split(/\r?\n/)
  const report = { articles: 0, rules: 0, changes: 0, skipped: 0, errors: [] }
  const conn = await pool.getConnection()
  try {
    for (let i = 0; i < lines.length; i++) {
      const raw = lines[i].trim()
      if (!raw) continue
      let rec
      try { rec = JSON.parse(raw) } catch (e) {
        report.errors.push({ line: i + 1, message: `JSON 解析失败：${e.message}` })
        continue
      }
      let type = typeHint === 'auto' ? detectType(rec) : typeHint.replace(/s$/, '')
      if (type === 'article' || type === 'rule' || type === 'change') { /* ok */ } else {
        report.errors.push({ line: i + 1, message: `无法识别记录类型（缺 article_id/rule_ids/scope 等判别字段）` })
        continue
      }
      const valid = validators[type](rec)
      if (!valid) {
        report.errors.push({ line: i + 1, message: `schema 校验失败：${errText(validators[type].errors)}` })
        continue
      }
      try {
        if (type === 'article') { await upsertArticle(articleRecordToRow(rec)); report.articles++ }
        else if (type === 'rule') { await upsertRule(ruleRecordToRow(rec)); report.rules++ }
        else { await upsertChange(changeRecordToRow(rec)); report.changes++ }
      } catch (e) {
        report.errors.push({ line: i + 1, message: `入库失败：${e.message}` })
      }
    }
    report.consistency = await consistencyReport()
    const [logRes] = await conn.query(
      'INSERT INTO kb_import_log (source, articles, rules, changes, skipped, errors_json, operator) VALUES (?,?,?,?,?,?,?)',
      [source, report.articles, report.rules, report.changes, report.skipped,
       JSON.stringify(report.errors), operator]
    )
    const logId = logRes.insertId
    return { ok: true, import_id: logId, report }
  } finally {
    conn.release()
  }
}

module.exports = { importJsonl, detectType, consistencyReport }
