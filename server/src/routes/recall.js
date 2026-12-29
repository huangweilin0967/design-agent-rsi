'use strict'
/**
 * AI 召回接口（下游 AI 使用知识时调用）
 *   GET  /api/v1/recall?project_id=P&domain=D&q=…&category=…&limit=20[&include_checks=1]
 *        → 只返回 status=可用 且 use 含「生成」的规则；命中规则连带带回范围/版本/前提/例外/依赖/证据/文章条件
 *   GET  /api/v1/recall/rules/:id[?revision=N]
 *        → 查阅单条规则（不受授权限制，但 executable=false 标明不可执行）
 *   POST /api/v1/recall/rules/:id/authorize  { revision?, use: '生成'|'生成与验证'|'验证'|'仅供查阅', by }
 *        → 把规则置为「可用」并指定用途（文档 F06/F23：获授权的设计师确认后才可被 AI 使用）
 *   POST /api/v1/recall/rules/:id/revoke     { revision?, by }
 *        → 撤回授权（status→候选，use→仅供查阅）
 */
const express = require('express')
const svc = require('../services/recallService')
const { q, exec } = require('../db/pool')
const router = express.Router()

router.get('/', async (req, res, next) => {
  try {
    const r = await svc.recall({
      project_id: req.query.project_id, domain: req.query.domain,
      q: req.query.q, category: req.query.category, subcategory: req.query.subcategory,
      limit: Number(req.query.limit || 20), include_checks: req.query.include_checks === '1'
    })
    res.json(r)
  } catch (e) { next(e) }
})

router.get('/rules/:id', async (req, res, next) => {
  try {
    const r = await svc.lookup(req.params.id, req.query.revision ? Number(req.query.revision) : undefined)
    if (!r) return res.status(404).json({ error: { code: 'NOT_FOUND', message: `规则 ${req.params.id} 不存在` } })
    res.json(r)
  } catch (e) { next(e) }
})

const USES = ['生成', '生成与验证', '验证', '仅供查阅']
const revOf = async (id, revision) => {
  if (revision) return Number(revision)
  const r = await q('SELECT MAX(revision) n FROM kb_rule WHERE id = ?', [id])
  return r[0].n
}

router.post('/rules/:id/authorize', async (req, res, next) => {
  try {
    const id = req.params.id
    const use = (req.body || {}).use || '生成'
    if (!USES.includes(use)) return res.status(400).json({ error: { code: 'BAD_USE', message: `use 必须是 ${USES.join('/')}` } })
    const rev = await revOf(id, (req.body || {}).revision)
    if (!rev) return res.status(404).json({ error: { code: 'NOT_FOUND', message: `规则 ${id} 不存在` } })
    const now = new Date()
    const { affectedRows } = await exec(
      `UPDATE kb_rule SET status = '可用', use_type = ?, decision_json = JSON_MERGE_PATCH(COALESCE(decision_json, '{}'), ?), authorized_at = ?, authorized_by = ? WHERE id = ? AND revision = ?`,
      [use, JSON.stringify({ authorized: true, use, by: (req.body || {}).by || null, at: now.toISOString() }), now, (req.body || {}).by || null, id, rev])
    if (!affectedRows) return res.status(404).json({ error: { code: 'NOT_FOUND', message: `规则 ${id} 修订 ${rev} 不存在` } })
    res.json({ ok: true, id, revision: rev, status: '可用', use })
  } catch (e) { next(e) }
})

router.post('/rules/:id/revoke', async (req, res, next) => {
  try {
    const id = req.params.id
    const rev = await revOf(id, (req.body || {}).revision)
    if (!rev) return res.status(404).json({ error: { code: 'NOT_FOUND', message: `规则 ${id} 不存在` } })
    const now = new Date()
    await exec(
      `UPDATE kb_rule SET status = '候选', use_type = '仅供查阅', decision_json = JSON_MERGE_PATCH(COALESCE(decision_json, '{}'), ?), authorized_at = NULL, authorized_by = NULL WHERE id = ? AND revision = ?`,
      [JSON.stringify({ authorized: false, revoked_by: (req.body || {}).by || null, revoked_at: now.toISOString() }), id, rev])
    res.json({ ok: true, id, revision: rev, status: '候选', use: '仅供查阅' })
  } catch (e) { next(e) }
})

module.exports = router
