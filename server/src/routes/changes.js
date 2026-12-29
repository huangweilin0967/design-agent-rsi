'use strict'
const express = require('express')
const svc = require('../services/changeService')
const router = express.Router()

router.get('/', async (req, res, next) => {
  try {
    const f = {
      status: req.query.status, action: req.query.action, article_id: req.query.article_id,
      q: req.query.q, page: Number(req.query.page || 1), page_size: Number(req.query.page_size || 20),
    }
    res.json(await svc.listChanges(f))
  } catch (e) { next(e) }
})

router.get('/:id', async (req, res, next) => {
  try {
    const c = await svc.getChange(req.params.id)
    if (!c) return res.status(404).json({ error: { code: 'NOT_FOUND', message: `建议 ${req.params.id} 不存在` } })
    res.json(c)
  } catch (e) { next(e) }
})

module.exports = router
