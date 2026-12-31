'use strict'
/**
 * 知识目录管理接口（专家模式，前端目录树「管理」按钮调用）：
 *   GET    /api/v1/category                 目录树（含文章数）
 *   POST   /api/v1/category                 新增一级        { name }
 *   PATCH  /api/v1/category/:id             重命名一级      { name }   （同步文章表 category）
 *   DELETE /api/v1/category/:id             删除一级        （有二级则拒绝）
 *   POST   /api/v1/category/:id/sub         新增二级        { name }
 *   PATCH  /api/v1/category/sub/:subId      重命名二级      { name }   （同步文章表 subcategory）
 *   DELETE /api/v1/category/sub/:subId      删除二级        （有文章则拒绝）
 *   POST   /api/v1/category/:kind/:id/move  排序            { dir: 'up'|'down' }   kind: cat|sub
 * 响应统一 { ok, tree } 返回操作后的最新目录；校验失败 400 { error:{message} }
 */
const express = require('express')
const svc = require('../services/categoryService')
const router = express.Router()

const bad = (res, msg) => res.status(400).json({ error: { code: 'BAD_REQUEST', message: msg } })
const notFound = res => res.status(404).json({ error: { code: 'NOT_FOUND', message: '目录项不存在' } })
const respond = async (res, r) => {
  if (r.error === 'NOT_FOUND') return notFound(res)
  if (r.error) return bad(res, r.error)
  return res.json({ ok: true, ...r, tree: await svc.tree() })
}

router.get('/', async (_req, res, next) => { try { res.json({ ok: true, tree: await svc.tree() }) } catch (e) { next(e) } })
router.post('/', async (req, res, next) => { try { await respond(res, await svc.addCategory(String((req.body || {}).name || '').trim())) } catch (e) { next(e) } })
router.patch('/:id', async (req, res, next) => { try { await respond(res, await svc.renameCategory(Number(req.params.id), String((req.body || {}).name || '').trim())) } catch (e) { next(e) } })
router.delete('/:id', async (req, res, next) => { try { await respond(res, await svc.deleteCategory(Number(req.params.id))) } catch (e) { next(e) } })
router.post('/:id/sub', async (req, res, next) => { try { await respond(res, await svc.addSubcategory(Number(req.params.id), String((req.body || {}).name || '').trim())) } catch (e) { next(e) } })
router.patch('/sub/:subId', async (req, res, next) => { try { await respond(res, await svc.renameSubcategory(Number(req.params.subId), String((req.body || {}).name || '').trim())) } catch (e) { next(e) } })
router.delete('/sub/:subId', async (req, res, next) => { try { await respond(res, await svc.deleteSubcategory(Number(req.params.subId))) } catch (e) { next(e) } })
router.post('/:kind/:id/move', async (req, res, next) => {
  try {
    const kind = req.params.kind === 'cat' ? 'category' : req.params.kind === 'sub' ? 'subcategory' : null
    const dir = (req.body || {}).dir
    if (!kind || !['up', 'down'].includes(dir)) return bad(res, 'kind 须为 cat|sub，dir 须为 up|down')
    await respond(res, await svc.move(kind, Number(req.params.id), dir))
  } catch (e) { next(e) }
})

module.exports = router
