'use strict'
const { q, parseJson } = require('../db/pool')
const categoryService = require('./categoryService')

/** 分类树：从 kb_category / kb_subcategory 读（专家可编辑，首次自动种子）；每个分类带文章数 */
async function taxonomy() {
  const list = await categoryService.tree()
  return { categories: list.map(c => ({ id: c.id, name: c.name, icon: c.icon, count: c.count, subcategories: c.subcategories })) }
}

/** 状态/动作计数（徽标、看板） */
async function stats() {
  const ex = ''
  const cnt = async (sql, params = []) => {
    const rows = await q(sql, params)
    return rows
  }
  const [articles, rules, changes, checks, latest] = await Promise.all([
    cnt(`SELECT status, COUNT(*) AS n FROM (
          SELECT a.status FROM kb_article a
          JOIN (SELECT id, MAX(revision) AS r FROM kb_article ${ex} GROUP BY id) m
            ON a.id = m.id AND a.revision = m.r) t GROUP BY status`),
    cnt(`SELECT status, COUNT(*) AS n FROM kb_rule r ${ex} GROUP BY status`),
    cnt('SELECT status, COUNT(*) AS n FROM kb_change GROUP BY status'),
    // 用例当前态从 kb_rule.checks_json 聚合（MySQL 5.7 JSON_EXTRACT 数组遍历不便，改在 Node 侧聚合）
    q(`SELECT r.checks_json FROM kb_rule r
       JOIN (SELECT id, MAX(revision) AS rv FROM kb_rule ${ex} GROUP BY id) m
         ON r.id = m.id AND r.revision = m.rv`),
    cnt(`SELECT use_type, COUNT(*) AS n FROM (
          SELECT r.use_type FROM kb_rule r
          JOIN (SELECT id, MAX(revision) AS rv FROM kb_rule ${ex} GROUP BY id) m
            ON r.id = m.id AND r.revision = m.rv) t GROUP BY use_type`)
  ])
  const checkCount = { 未执行: 0, 通过: 0, 不通过: 0, 无法判断: 0 }
  for (const row of checks) {
    let arr = parseJson(row.checks_json) || []
    for (const c of arr) if (c && c.result in checkCount) checkCount[c.result]++
  }
  const pick = rows => Object.fromEntries(rows.map(r => [r.status ?? r.use_type, r.n]))
  return {
    articles: pick(articles),
    rules: pick(rules),
    rules_by_use: pick(latest),
    changes: pick(changes),
    checks: checkCount
  }
}

/** 证据反向检索：谁引用了这条证据 */
async function evidenceReferences(articleId, evidenceId) {
  const artRows = await q(
    'SELECT * FROM kb_article WHERE id = ? ORDER BY revision DESC LIMIT 1', [articleId]
  )
  if (!artRows.length) return { error: 'NOT_FOUND_ARTICLE' }
  const evidence = (parseJson(artRows[0].evidence_json) || []).find(e => e.id === evidenceId)
  if (!evidence) return { error: 'NOT_FOUND_EVIDENCE' }

  const ruleRows = await q(
    `SELECT * FROM kb_rule WHERE article_id = ?
     AND JSON_SEARCH(evidence_ids_json, 'one', ?) IS NOT NULL ORDER BY id`, [articleId, evidenceId]
  )
  const rules = ruleRows.map(r => ({ id: r.id, revision: r.revision, status: r.status, target: r.target }))
  const checks = []
  for (const r of ruleRows) {
    let arr = parseJson(r.checks_json) || []
    for (const c of arr) checks.push({ rule_id: r.id, check_id: c.id, result: c.result })
  }
  const changeRows = await q(
    `SELECT * FROM kb_change WHERE article_id = ?
     AND JSON_SEARCH(evidence_ids_json, 'one', ?) IS NOT NULL ORDER BY id`, [articleId, evidenceId]
  )
  const changes = changeRows.map(c => ({ id: c.id, action: c.action, change: c.change_text, status: c.status }))
  return { evidence, rules, checks, changes }
}

/** 业务领域 / 维护团队 去重列表（知识库筛选行用） */
async function facets() {
  const domains = (await q('SELECT domain, COUNT(*) n FROM kb_article WHERE domain IS NOT NULL GROUP BY domain ORDER BY n DESC')).map(r => ({ name: r.domain, count: r.n }))
  const teams = (await q('SELECT owner_team, COUNT(*) n FROM kb_article WHERE owner_team IS NOT NULL GROUP BY owner_team ORDER BY n DESC')).map(r => ({ name: r.owner_team, count: r.n }))
  // MySQL 5.7 无 JSON_TABLE，在 Node 侧聚合证据类型
  const rows = await q('SELECT evidence_json FROM kb_article WHERE evidence_json IS NOT NULL')
  const m = new Map()
  for (const r of rows) for (const e of (parseJson(r.evidence_json) || [])) if (e && e.kind) m.set(e.kind, (m.get(e.kind) || 0) + 1)
  const kinds = [...m.entries()].sort((a, b) => b[1] - a[1]).map(([name, count]) => ({ name, count }))
  return { domains, owner_teams: teams, evidence_kinds: kinds }
}

module.exports = { taxonomy, stats, evidenceReferences, facets }
