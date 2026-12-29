'use strict'
const express = require('express')
const svc = require('../services/articleService')
const router = express.Router()

router.get('/', async (req, res, next) => {
  try {
    const f = {
      category: req.query.category, subcategory: req.query.subcategory,
      domain: req.query.domain, owner_team: req.query.owner_team,
      status: req.query.status, level: req.query.level, order: req.query.order, evidence_kind: req.query.evidence_kind,
      project_id: req.query.project_id, q: req.query.q,
      page: Number(req.query.page || 1), page_size: Number(req.query.page_size || 20)
    }
    res.json(await svc.listArticles(f))
  } catch (e) { next(e) }
})

router.get('/:id', async (req, res, next) => {
  try {
    const a = await svc.getArticle(req.params.id, req.query.revision ? Number(req.query.revision) : undefined)
    if (!a) return res.status(404).json({ error: { code: 'NOT_FOUND', message: `文章 ${req.params.id} 不存在` } })
    res.json(a)
  } catch (e) { next(e) }
})

router.get('/:id/rules', async (req, res, next) => {
  try {
    res.json(await svc.getRulesByArticle(req.params.id, req.query.revision ? Number(req.query.revision) : undefined))
  } catch (e) { next(e) }
})

/** 同类知识：原版加权算法（8×同二级 + 4×同业务领域 + 2×同一级），默认前 4 */
router.get('/:id/related', async (req, res, next) => {
  try {
    const r = await svc.relatedArticles(req.params.id, Math.min(Number(req.query.limit || 4), 20))
    if (!r.length && !(await svc.getArticle(req.params.id))) return res.status(404).json({ error: { code: 'NOT_FOUND', message: `文章 ${req.params.id} 不存在` } })
    res.json(r)
  } catch (e) { next(e) }
})

router.get('/:id/changes', async (req, res, next) => {
  try {
    res.json(await svc.getChangesByArticle(req.params.id))
  } catch (e) { next(e) }
})

module.exports = router
