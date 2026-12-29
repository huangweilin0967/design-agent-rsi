'use strict'
const { q, parseJson } = require('../db/pool')

/** 分类树（从数据派生，供侧边栏动态化） */
/** 分类/二级分类的人工顺序（沿用 V8 目录；文档：「文件序号只用于查找，不增加网站导航层级」） */
const CATEGORY_ORDER = ['用户研究与评测', '设计规范', '设计架构', '业务知识', '设计方法与实践']
const SUB_ORDER = {
  '用户研究与评测': ['用户画像', '用户旅程', '需求与痛点', '可用性评测', '研究方法'],
  '设计规范': ['基础设计规范', '图标与插画规范', '组件规范', '交互模式与行为', '布局与适配规范', '图表与数据可视化', '动效规范', '内容设计规范', '拓扑规范', '视觉表达规范'],
  '设计架构': ['体验策略', '信息架构', '页面框架', '典型页面', '场景模式', '体验分级'],
  '业务知识': ['业务对象', '指标口径', '业务流程', '业务约束'],
  '设计方法与实践': ['设计方法', 'AI 协作方法', '设计还原', '设计验证', '问题与解决方案']
}
const rank = (list, name) => { const i = list.indexOf(name); return i === -1 ? 999 : i }

async function taxonomy() {
  const rows = await q(
    `SELECT category, subcategory, COUNT(*) AS n
     FROM kb_article a
     JOIN (SELECT id, MAX(revision) AS r FROM kb_article GROUP BY id) m
       ON a.id = m.id AND a.revision = m.r
     GROUP BY category, subcategory`
  )
  // 人工顺序：一级按 CATEGORY_ORDER，二级按各自 SUB_ORDER；不在名单的排末尾（按名）
  rows.sort((x, y) => {
    const c = rank(CATEGORY_ORDER, x.category) - rank(CATEGORY_ORDER, y.category); if (c) return c
    const s = rank(SUB_ORDER[x.category] || [], x.subcategory) - rank(SUB_ORDER[y.category] || [], y.subcategory)
    return s || String(x.subcategory).localeCompare(String(y.subcategory), 'zh')
  })
  const map = new Map()
  for (const r of rows) {
    if (!map.has(r.category)) map.set(r.category, { name: r.category, count: 0, subcategories: [] })
    const c = map.get(r.category)
    c.count += r.n
    if (r.subcategory) c.subcategories.push({ name: r.subcategory, count: r.n })
  }
  return { categories: [...map.values()] }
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
