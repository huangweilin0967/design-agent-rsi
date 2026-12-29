'use strict'
/**
 * 删除服务：单条删除 + 按分类删除。
 *
 * 级联规则（按主键稳定 ID，删全部修订）：
 *   文章  → 该文章全部修订 + 绑定它的全部规则修订 + 执行记录 + 指向它的建议
 *   规则  → 该规则全部修订 + 执行记录（建议保留，只记录 text，不级联）
 *   建议  → 仅自身
 *   分类  → 文章及其级联（同上）；只匹配该分类下文章绑定的规则/建议
 *
 * 全部在事务里执行；返回各类删除计数供调用方展示。
 */
const { pool, q } = require('../db/pool')

async function tx(fn) {
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()
    const res = await fn(conn)
    await conn.commit()
    return res
  } catch (e) {
    await conn.rollback()
    throw e
  } finally { conn.release() }
}
const run = (conn, sql, params = []) => conn.query(sql, params).then(r => r[0].affectedRows)

/** 文章的关联统计（供确认框展示） */
async function articleImpact(id) {
  const rows = await q('SELECT id, revision, title FROM kb_article WHERE id = ? ORDER BY revision DESC', [id])
  if (!rows.length) return null
  const rules = (await q('SELECT COUNT(*) n FROM kb_rule WHERE article_id = ?', [id]))[0].n
  const changes = (await q('SELECT COUNT(*) n FROM kb_change WHERE article_id = ?', [id]))[0].n
  const runs = (await q('SELECT COUNT(*) n FROM kb_check_run WHERE rule_id IN (SELECT id FROM kb_rule WHERE article_id = ?)', [id]))[0].n
  return { id, revisions: rows.length, title: rows[0].title, rules, changes, check_runs: runs }
}

async function ruleImpact(id) {
  const rows = await q('SELECT id, revision, target FROM kb_rule WHERE id = ? ORDER BY revision DESC', [id])
  if (!rows.length) return null
  const runs = (await q('SELECT COUNT(*) n FROM kb_check_run WHERE rule_id = ?', [id]))[0].n
  const changes = (await q(`SELECT COUNT(*) n FROM kb_change WHERE JSON_SEARCH(rule_ids_json, 'one', ?) IS NOT NULL`, [id]))[0].n
  return { id, revisions: rows.length, target: rows[0].target, check_runs: runs, changes_referencing: changes }
}

async function deleteArticle(id) {
  return tx(async conn => {
    const existed = (await conn.query('SELECT COUNT(*) n FROM kb_article WHERE id = ?', [id]))[0][0].n
    if (!existed) return { code: 'NOT_FOUND', id }
    const ruleIds = (await conn.query('SELECT id FROM kb_rule WHERE article_id = ?', [id]))[0].map(r => r.id)
    let check_runs = 0
    if (ruleIds.length) check_runs = await run(conn, `DELETE FROM kb_check_run WHERE rule_id IN (${ruleIds.map(() => '?').join(',')})`, ruleIds)
    const rules = await run(conn, 'DELETE FROM kb_rule WHERE article_id = ?', [id])
    const changes = await run(conn, 'DELETE FROM kb_change WHERE article_id = ?', [id])
    const articles = await run(conn, 'DELETE FROM kb_article WHERE id = ?', [id])
    return { id, articles, rules, changes, check_runs }
  })
}

async function deleteRule(id) {
  return tx(async conn => {
    const existed = (await conn.query('SELECT COUNT(*) n FROM kb_rule WHERE id = ?', [id]))[0][0].n
    if (!existed) return { code: 'NOT_FOUND', id }
    const check_runs = await run(conn, 'DELETE FROM kb_check_run WHERE rule_id = ?', [id])
    const rules = await run(conn, 'DELETE FROM kb_rule WHERE id = ?', [id])
    return { id, rules, check_runs }
  })
}

async function deleteChange(id) {
  return tx(async conn => {
    const changes = await run(conn, 'DELETE FROM kb_change WHERE id = ?', [id])
    return changes ? { id, changes } : { code: 'NOT_FOUND', id }
  })
}

/** 分类影响（供确认框展示）：只删该分类文章及其级联 */
async function categoryImpact(category, subcategory = null) {
  const where = subcategory ? 'category = ? AND subcategory = ?' : 'category = ?'
  const params = subcategory ? [category, subcategory] : [category]
  const arts = await q(`SELECT id FROM kb_article WHERE ${where}`, params)
  if (!arts.length) return { category, subcategory, articles: 0, rules: 0, changes: 0, check_runs: 0 }
  const ids = arts.map(a => a.id)
  const ph = ids.map(() => '?').join(',')
  const rules = (await q(`SELECT COUNT(*) n FROM kb_rule WHERE article_id IN (${ph})`, ids))[0].n
  const changes = (await q(`SELECT COUNT(*) n FROM kb_change WHERE article_id IN (${ph})`, ids))[0].n
  const runs = (await q(`SELECT COUNT(*) n FROM kb_check_run WHERE rule_id IN (SELECT id FROM kb_rule WHERE article_id IN (${ph}))`, ids))[0].n
  return { category, subcategory, articles: ids.length, rules, changes, check_runs: runs }
}

async function deleteCategory(category, subcategory = null) {
  return tx(async conn => {
    const where = subcategory ? 'category = ? AND subcategory = ?' : 'category = ?'
    const params = subcategory ? [category, subcategory] : [category]
    const arts = (await conn.query(`SELECT id FROM kb_article WHERE ${where}`, params))[0]
    if (!arts.length) return { code: 'NOT_FOUND', category, subcategory }
    const ids = arts.map(a => a.id)
    const ph = ids.map(() => '?').join(',')
    const ruleIds = (await conn.query(`SELECT id FROM kb_rule WHERE article_id IN (${ph})`, ids))[0].map(r => r.id)
    let check_runs = 0
    if (ruleIds.length) check_runs = await run(conn, `DELETE FROM kb_check_run WHERE rule_id IN (${ruleIds.map(() => '?').join(',')})`, ruleIds)
    const rules = await run(conn, `DELETE FROM kb_rule WHERE article_id IN (${ph})`, ids)
    const changes = await run(conn, `DELETE FROM kb_change WHERE article_id IN (${ph})`, ids)
    const articles = await run(conn, `DELETE FROM kb_article WHERE id IN (${ph})`, ids)
    return { category, subcategory, articles, rules, changes, check_runs }
  })
}

module.exports = {
  articleImpact, ruleImpact, categoryImpact,
  deleteArticle, deleteRule, deleteChange, deleteCategory
}
