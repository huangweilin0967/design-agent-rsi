'use strict'
const express = require('express')
const multer = require('multer')
const path = require('path')
const svc = require('../services/importService')
const router = express.Router()

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 20 * 1024 * 1024 } })

/**
 * POST /api/v1/import
 *  - application/json: { type: 'auto'|'articles'|'rules'|'changes', content: '<jsonl>', source?, operator? }
 *  - multipart/form-data: file=<*.jsonl>, source?, operator?
 */
router.post('/', upload.single('file'), async (req, res, next) => {
  try {
    let type = 'auto'
    let content = ''
    let source = 'manual'
    let operator = null
    if (req.file) {
      source = req.file.originalname || 'upload'
      content = req.file.buffer.toString('utf8')
      // 文件名提示类型：articles.json(l) / rules.json(l) / changes.json(l)
      const base = path.basename(source).replace(/\.(jsonl?|txt)$/i, '').toLowerCase()
      if (base === 'articles') type = 'articles'
      else if (base === 'rules') type = 'rules'
      else if (base === 'changes') type = 'changes'
    } else {
      const body = req.body || {}
      type = body.type || 'auto'
      content = body.content || ''
      source = body.source || 'manual'
      operator = body.operator || null
    }
    if (!content.trim()) {
      return res.status(400).json({ error: { code: 'EMPTY', message: '没有可导入的内容（file 或 content 二选一）' } })
    }
    const result = await svc.importJsonl(content, type, source, operator)
    res.json(result)
  } catch (e) { next(e) }
})

module.exports = router
