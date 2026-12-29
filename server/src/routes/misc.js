'use strict'
const express = require('express')
const svc = require('../services/statsService')
const { q } = require('../db/pool')
const router = express.Router()

router.get('/taxonomy', async (req, res, next) => {
  try { res.json(await svc.taxonomy()) } catch (e) { next(e) }
})

router.get('/stats', async (req, res, next) => {
  try { res.json(await svc.stats()) } catch (e) { next(e) }
})

router.get('/evidence/:articleId/:evidenceId/references', async (req, res, next) => {
  try {
    const r = await svc.evidenceReferences(req.params.articleId, req.params.evidenceId)
    if (r.error === 'NOT_FOUND_ARTICLE') return res.status(404).json({ error: { code: 'NOT_FOUND', message: `文章 ${req.params.articleId} 不存在` } })
    if (r.error === 'NOT_FOUND_EVIDENCE') return res.status(404).json({ error: { code: 'NOT_FOUND', message: `文章 ${req.params.articleId} 内没有证据 ${req.params.evidenceId}` } })
    res.json(r)
  } catch (e) { next(e) }
})

router.get('/facets', async (req, res, next) => {
  try { res.json(await svc.facets()) } catch (e) { next(e) }
})

router.get('/healthz', async (req, res) => {
  try {
    await q('SELECT 1')
    res.json({ ok: true, db: 'up', service: 'ux-knowledge-server', ts: Date.now() })
  } catch (e) {
    res.status(503).json({ ok: false, db: 'down', error: String(e.message || e) })
  }
})

module.exports = router
