'use strict'
const express = require('express')
const config = require('./config')

const app = express()
app.disable('x-powered-by')
app.use(express.json({ limit: '20mb' }))

app.use('/api/v1/articles', require('./routes/articles'))
app.use('/api/v1/rules', require('./routes/rules'))
app.use('/api/v1/changes', require('./routes/changes'))
app.use('/api/v1/import', require('./routes/import'))
app.use('/api/v1/recall', require('./routes/recall'))
app.use('/api/v1/delete', require('./routes/delete'))
app.use('/api/v1', require('./routes/misc'))

// 404（API 范围内）
app.use((req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: `${req.method} ${req.path} 不存在` } }))

// 统一错误出口
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error('[error]', err.message)
  if (err.code === 'ER_NO_SUCH_TABLE') {
    return res.status(503).json({ error: { code: 'DB_NOT_READY', message: '数据表未初始化，请先执行 sql/schema.sql' } })
  }
  res.status(500).json({ error: { code: 'INTERNAL', message: String(err.message || err) } })
})

app.listen(config.port, config.host, () => {
  console.log(`[ux-knowledge-server] listening on http://${config.host}:${config.port}`)
  console.log(`[ux-knowledge-server] db: ${config.db.user}@${config.db.host}:${config.db.port}/${config.db.database}`)
})
