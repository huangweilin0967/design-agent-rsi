'use strict'
const { q } = require('../db/pool')
const { changeRowToApi } = require('./rows')

/** 建议列表 */
async function listChanges(f) {
  const where = []
  const params = []
  if (f.status) { where.push('status = ?'); params.push(f.status) }
  if (f.action) { where.push('action = ?'); params.push(f.action) }
  if (f.article_id) { where.push('article_id = ?'); params.push(f.article_id) }
  if (f.q) { where.push('(change_text LIKE ? OR route LIKE ?)'); const kw = `%${f.q}%`; params.push(kw, kw) }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : ''
  const totalRows = await q(`SELECT COUNT(*) AS n FROM kb_change ${whereSql}`, params)
  const pageSize = Math.min(Math.max(1, f.page_size || 20), 100)
  const page = Math.max(1, f.page || 1)
  const rows = await q(
    `SELECT * FROM kb_change ${whereSql} ORDER BY id ASC LIMIT ? OFFSET ?`,
    [...params, pageSize, (page - 1) * pageSize]
  )
  return { total: totalRows[0].n, page, page_size: pageSize, items: rows.map(changeRowToApi) }
}

/** 建议详情 */
async function getChange(id) {
  const rows = await q('SELECT * FROM kb_change WHERE id = ?', [id])
  return changeRowToApi(rows[0]) || null
}

module.exports = { listChanges, getChange }
