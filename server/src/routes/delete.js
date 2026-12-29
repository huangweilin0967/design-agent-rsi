'use strict'
/**
 * 删除接口（前端后续接入）：
 *   GET    /api/v1/delete/articles/:id/impact     预览：删这篇文章会连带删什么
 *   DELETE /api/v1/delete/articles/:id           删文章（全部修订 + 级联规则/建议/执行记录）
 *   GET    /api/v1/delete/rules/:id/impact       预览
 *   DELETE /api/v1/delete/rules/:id              删规则（全部修订 + 执行记录）
 *   DELETE /api/v1/delete/changes/:id            删建议
 *   GET    /api/v1/delete/category/impact        预览：?category=设计规范[&subcategory=动效规范]
 *   DELETE /api/v1/delete/category               删分类下文章及其级联
 *   POST   /api/v1/delete/verify                 删后核对：确认各类记录已清空
 */
const express = require('express')
const svc = require('../services/deleteService')
const { q } = require('../db/pool')
const router = express.Router()

const notFound = (res, what, key) =>
  res.status(404).json({ error: { code: 'NOT_FOUND', message: `${what} ${key} 不存在` } })

router.get('/articles/:id/impact', async (req, res, next) => {
  try {
    const r = await svc.articleImpact(req.params.id)
    r ? res.json(r) : notFound(res, '文章', req.params.id)
  } catch (e) { next(e) }
})
router.delete('/articles/:id', async (req, res, next) => {
  try {
    const r = await svc.deleteArticle(req.params.id)
    r.code ? notFound(res, '文章', req.params.id) : res.json({ ok: true, ...r })
  } catch (e) { next(e) }
})

router.get('/rules/:id/impact', async (req, res, next) => {
  try {
    const r = await svc.ruleImpact(req.params.id)
    r ? res.json(r) : notFound(res, '规则', req.params.id)
  } catch (e) { next(e) }
})
router.delete('/rules/:id', async (req, res, next) => {
  try {
    const r = await svc.deleteRule(req.params.id)
    r.code ? notFound(res, '规则', req.params.id) : res.json({ ok: true, ...r })
  } catch (e) { next(e) }
})

router.delete('/changes/:id', async (req, res, next) => {
  try {
    const r = await svc.deleteChange(req.params.id)
    r.code ? notFound(res, '规则建议', req.params.id) : res.json({ ok: true, ...r })
  } catch (e) { next(e) }
})

// 分类：两个路由共用参数解析
const catParams = req => [req.query.category, req.query.subcategory || null]
router.get('/category/impact', async (req, res, next) => {
  try {
    if (!req.query.category) return res.status(400).json({ error: { code: 'BAD_REQUEST', message: '缺少 category' } })
    res.json(await svc.categoryImpact(...catParams(req)))
  } catch (e) { next(e) }
})
router.delete('/category', async (req, res, next) => {
  try {
    if (!req.query.category) return res.status(400).json({ error: { code: 'BAD_REQUEST', message: '缺少 category' } })
    const r = await svc.deleteCategory(...catParams(req))
    r.code ? notFound(res, '分类', req.query.category) : res.json({ ok: true, ...r })
  } catch (e) { next(e) }
})

/** 删后核对：返回各类剩余计数，便于验收脚本断言 */
router.post('/verify', async (_req, res, next) => {
  try {
    const [a, r, c, run] = await Promise.all([
      q('SELECT COUNT(*) n FROM kb_article'), q('SELECT COUNT(*) n FROM kb_rule'),
      q('SELECT COUNT(*) n FROM kb_change'), q('SELECT COUNT(*) n FROM kb_check_run')
    ])
    res.json({ articles: a[0].n, rules: r[0].n, changes: c[0].n, check_runs: run[0].n })
  } catch (e) { next(e) }
})

module.exports = router
