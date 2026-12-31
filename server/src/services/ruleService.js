'use strict'
const { q, exec, parseJson } = require('../db/pool')
const { ruleRowToApi, ruleRowToListApi } = require('./rows')

/** 规则列表：筛选 + 分页 */
async function listRules(f) {
  const where = []
  const params = []
  if (f.status) { where.push('status = ?'); params.push(f.status) }
  if (f.use) { where.push('use_type = ?'); params.push(f.use) }
  if (f.article_id) { where.push('article_id = ?'); params.push(f.article_id) }
  if (f.q) {
    where.push('(target LIKE ? OR when_cond LIKE ? OR then_text LIKE ?)')
    const kw = `%${f.q}%`
    params.push(kw, kw, kw)
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const totalRows = await q(`SELECT COUNT(*) AS n FROM kb_rule ${whereSql}`, params)
  const pageSize = Math.min(Math.max(1, f.page_size || 20), 100)
  const page = Math.max(1, f.page || 1)

  const rows = await q(
    `SELECT r.* FROM kb_rule r
     JOIN (SELECT id, MAX(revision) AS rv FROM kb_rule ${whereSql} GROUP BY id) m
       ON r.id = m.id AND r.revision = m.rv
     ORDER BY r.id ASC
     LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize]
  )
  return { total: totalRows[0].n, page, page_size: pageSize, items: rows.map(ruleRowToListApi) }
}

/** 规则详情（revision 缺省 = 最新） */
async function getRule(id, revision) {
  const rows = revision
    ? await q(`SELECT * FROM kb_rule WHERE id = ? AND revision = ?`, [id, revision])
    : await q(`SELECT * FROM kb_rule WHERE id = ? ORDER BY revision DESC LIMIT 1`, [id])
  return ruleRowToApi(rows[0]) || null
}

/** 用例列表 + 执行历史 */
async function getChecksWithRuns(id, revision) {
  const rule = await getRule(id, revision)
  if (!rule) return null
  const runs = await q(
    'SELECT * FROM kb_check_run WHERE rule_id = ? AND rule_revision = ? ORDER BY executed_at DESC, id DESC',
    [rule.id, rule.revision]
  )
  const checks = (rule.checks || []).map(c => ({
    ...c,
    runs: runs.filter(r => r.check_id === c.id).map(r => ({
      result: r.result,
      observed: parseJson(r.observed),
      run_evidence: parseJson(r.run_evidence_json) || [],
      environment: r.environment,
      executed_by: r.executed_by,
      executed_at: r.executed_at
    }))
  }))
  return { rule: { ...rule, checks: undefined }, checks }
}

/**
 * 追加一次执行记录：更新 kb_rule.checks_json 当前态 + 写 kb_check_run 历史（事务）。
 * 约束（对齐 schema）：通过/不通过时 run_evidence ≥ 1 且 observed 非空。
 */
async function appendCheckRun(ruleId, checkId, payload, revision) {
  const rule = await getRule(ruleId, revision)
  if (!rule) return { error: 'NOT_FOUND_RULE' }
  const checks = rule.checks || []
  const idx = checks.findIndex(c => c.id === checkId)
  if (idx === -1) return { error: 'NOT_FOUND_CHECK' }

  const result = payload.result
  if (!['未执行', '通过', '不通过', '无法判断'].includes(result)) {
    return { error: 'BAD_RESULT' }
  }
  if (['通过', '不通过'].includes(result)) {
    if (!payload.observed) return { error: 'MISSING_OBSERVED' }
    if (!Array.isArray(payload.run_evidence) || payload.run_evidence.length < 1) {
      return { error: 'MISSING_RUN_EVIDENCE' }
    }
  }

  const now = new Date()
  const updatedCheck = {
    ...checks[idx],
    result,
    observed: payload.observed ?? null,
    run_evidence: payload.run_evidence || []
  }
  checks[idx] = updatedCheck

  const conn = await require('../db/pool').pool.getConnection()
  try {
    await conn.beginTransaction()
    await conn.query('UPDATE kb_rule SET checks_json = ? WHERE id = ? AND revision = ?',
      [JSON.stringify(checks), rule.id, rule.revision])
    await conn.query(
      `INSERT INTO kb_check_run (rule_id, rule_revision, check_id, result, observed, run_evidence_json, environment, executed_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [rule.id, rule.revision, checkId, result,
       JSON.stringify(payload.observed ?? null), JSON.stringify(payload.run_evidence || []),
       payload.environment || null, payload.executed_by || null])
    await conn.commit()
  } catch (e) {
    await conn.rollback()
    throw e
  } finally {
    conn.release()
  }
  return { check: updatedCheck, executed_at: now }
}

/**
 * 全部规则的用例总览（质量评估页）：每条规则最新修订的 checks 当前态 + 执行次数。
 * 一次查询在 Node 侧聚合，避免前端对每条规则各发一次请求。
 */
async function checksOverview() {
  const rows = await q(`SELECT r.id, r.target, r.article_id, r.status, r.use_type, r.checks_json
     FROM kb_rule r JOIN (SELECT id, MAX(revision) AS rv FROM kb_rule GROUP BY id) m ON r.id = m.id AND r.revision = m.rv
     ORDER BY r.id`)
  const runs = await q('SELECT rule_id, rule_revision, check_id, COUNT(*) n FROM kb_check_run GROUP BY rule_id, rule_revision, check_id')
  const runMap = new Map(runs.map(x => [`${x.rule_id}@${x.rule_revision}/${x.check_id}`, x.n]))
  const out = []
  for (const r of rows) {
    const checks = parseJson(r.checks_json) || []
    for (const c of checks) out.push({
      rule_id: r.id, rule_target: r.target, article_id: r.article_id, rule_status: r.status, rule_use: r.use_type,
      check_id: c.id, precondition: c.precondition, action: c.action, expected: c.expected, method: c.method,
      result: c.result || '未执行', runs: runMap.get(`${r.id}@${rows.find(x => x.id === r.id)?.revision}/${c.id}`) || 0
    })
  }
  const byResult = out.reduce((m, c) => (m[c.result] = (m[c.result] || 0) + 1, m), {})
  return { total: out.length, by_result: byResult, rules_with_checks: new Set(out.map(c => c.rule_id)).size, items: out }
}

module.exports = { listRules, getRule, getChecksWithRuns, appendCheckRun, checksOverview }
