'use strict'
const express = require('express')
const svc = require('../services/ruleService')
const router = express.Router()

router.get('/', async (req, res, next) => {
  try {
    const f = {
      status: req.query.status, use: req.query.use, article_id: req.query.article_id,
      q: req.query.q, page: Number(req.query.page || 1), page_size: Number(req.query.page_size || 20),
    }
    res.json(await svc.listRules(f))
  } catch (e) { next(e) }
})

/** 用例总览（质量评估页）。注意：必须注册在 /:id 之前 */
router.get('/checks/overview', async (req, res, next) => {
  try { res.json(await svc.checksOverview()) } catch (e) { next(e) }
})

router.get('/:id', async (req, res, next) => {
  try {
    const r = await svc.getRule(req.params.id, req.query.revision ? Number(req.query.revision) : undefined)
    if (!r) return res.status(404).json({ error: { code: 'NOT_FOUND', message: `规则 ${req.params.id} 不存在` } })
    res.json(r)
  } catch (e) { next(e) }
})

router.get('/:id/checks', async (req, res, next) => {
  try {
    const r = await svc.getChecksWithRuns(req.params.id, req.query.revision ? Number(req.query.revision) : undefined)
    if (!r) return res.status(404).json({ error: { code: 'NOT_FOUND', message: `规则 ${req.params.id} 不存在` } })
    res.json(r)
  } catch (e) { next(e) }
})

/** 追加一次执行记录 */
router.post('/:id/checks/:checkId/runs', async (req, res, next) => {
  try {
    const r = await svc.appendCheckRun(req.params.id, req.params.checkId, req.body || {},
      req.query.revision ? Number(req.query.revision) : undefined)
    if (r.error === 'NOT_FOUND_RULE') return res.status(404).json({ error: { code: 'NOT_FOUND', message: `规则 ${req.params.id} 不存在` } })
    if (r.error === 'NOT_FOUND_CHECK') return res.status(404).json({ error: { code: 'NOT_FOUND', message: `规则 ${req.params.id} 下没有用例 ${req.params.checkId}` } })
    if (r.error === 'BAD_RESULT') return res.status(400).json({ error: { code: 'BAD_RESULT', message: 'result 必须是 未执行/通过/不通过/无法判断 之一' } })
    if (r.error === 'MISSING_OBSERVED') return res.status(400).json({ error: { code: 'MISSING_OBSERVED', message: '通过/不通过 必须填写 observed' } })
    if (r.error === 'MISSING_RUN_EVIDENCE') return res.status(400).json({ error: { code: 'MISSING_RUN_EVIDENCE', message: '通过/不通过 必须附至少 1 条 run_evidence' } })
    res.status(201).json(r)
  } catch (e) { next(e) }
})

module.exports = router
