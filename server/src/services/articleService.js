'use strict'
const { q } = require('../db/pool')
const { articleRowToApi, articleRowToListApi } = require('./rows')

/** 文章列表：筛选 + 关键词 + 分页 */
async function listArticles(f) {
  const where = []
  const params = []
  const push = (col, val) => { where.push(`${col} = ?`); params.push(val) }
  if (f.category) push('category', f.category)
  if (f.domain) push('domain', f.domain)
  if (f.owner_team) push('owner_team', f.owner_team)
  if (f.subcategory) push('subcategory', f.subcategory)
  if (f.status) push('status', f.status)
  if (f.level) push('scope_level', f.level)
  if (f.project_id) push('scope_project_id', f.project_id)
  if (f.evidence_kind) where.push('JSON_SEARCH(evidence_json, \'one\', ?) IS NOT NULL'), params.push(f.evidence_kind)
  if (f.q) {
    where.push('(title LIKE ? OR overview LIKE ? OR id LIKE ?)')
    const kw = `%${f.q}%`
    params.push(kw, kw, kw)
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
  // 排序：recent（默认）/ name / rules（关联规则最多）
  const ORDERS = { recent: 'a.updated_at DESC, a.id ASC', name: 'a.title ASC', rules: 'JSON_LENGTH(a.rule_ids_json) DESC, a.id ASC' }
  const orderBy = ORDERS[f.order] || ORDERS.recent

  const totalRows = await q(`SELECT COUNT(*) AS n FROM kb_article ${whereSql}`, params)
  const total = totalRows[0].n

  // 同 id 多修订时只取最新修订（列出的是文章，不是修订流水）
  const pageSize = Math.min(Math.max(1, f.page_size || 20), 100)
  const page = Math.max(1, f.page || 1)
  const offset = (page - 1) * pageSize
  const rows = await q(
    `SELECT a.* FROM kb_article a
     JOIN (SELECT id, MAX(revision) AS r FROM kb_article ${whereSql} GROUP BY id) m
       ON a.id = m.id AND a.revision = m.r
     ORDER BY ${orderBy}
     LIMIT ? OFFSET ?`,
    [...params, pageSize, offset]
  )
  return { total, page, page_size: pageSize, items: rows.map(articleRowToListApi) }
}

/** 文章详情（revision 缺省 = 最新） */
async function getArticle(id, revision) {
  const rows = revision
    ? await q(`SELECT * FROM kb_article WHERE id = ? AND revision = ?`, [id, revision])
    : await q(`SELECT * FROM kb_article WHERE id = ? ORDER BY revision DESC LIMIT 1`, [id])
  return articleRowToApi(rows[0]) || null
}

/** 指定文章修订下的规则 */
async function getRulesByArticle(id, revision) {
  let artRev = revision
  if (!artRev) {
    const r = await q('SELECT MAX(revision) AS r FROM kb_article WHERE id = ?', [id])
    artRev = r[0].r
  }
  if (!artRev) return []
  const rows = await q(
    'SELECT * FROM kb_rule WHERE article_id = ? AND article_revision = ? ORDER BY id',
    [id, artRev]
  )
  return rows.map(require('./rows').ruleRowToListApi)
}

/**
 * 同类知识（原版 reader() 的加权算法，V2 无「场景」维度故去掉 15 分那一项）：
 *   weight = 8×(二级分类相同) + 4×(业务领域相同) + 2×(一级分类相同)
 *   从全部已发布文章中排除自己，按权重降序取前 N；同分按更新时间排。
 */
async function relatedArticles(id, limit = 4) {
  const me = (await getArticle(id))
  if (!me) return []
  const rows = await q(`SELECT a.* FROM kb_article a
     JOIN (SELECT id, MAX(revision) AS r FROM kb_article GROUP BY id) m ON a.id = m.id AND a.revision = m.r
     WHERE a.id <> ? AND a.status <> '已归档'`, [id])
  const score = x =>
    8 * Number(x.subcategory && x.subcategory === me.subcategory) +
    4 * Number(x.domain && x.domain === me.domain) +
    2 * Number(x.category === me.category)
  return rows
    .map(x => ({ x, w: score(x) }))
    .sort((a, b) => b.w - a.w || String(b.x.updated_at).localeCompare(String(a.x.updated_at)))
    .slice(0, limit)
    .map(({ x, w }) => ({ ...articleRowToListApi(x), weight: w }))
}

/** 指定文章下的建议 */
async function getChangesByArticle(id) {
  const rows = await q('SELECT * FROM kb_change WHERE article_id = ? ORDER BY id', [id])
  return rows.map(require('./rows').changeRowToApi)
}

module.exports = { listArticles, getArticle, getRulesByArticle, getChangesByArticle, relatedArticles }
