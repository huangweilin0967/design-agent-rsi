#!/usr/bin/env node
'use strict'
/** 导入 seed/*.jsonl 到运行中的服务端（npm run seed） */
const path = require('path')
const fs = require('fs')

const BASE = process.env.API_BASE || 'http://127.0.0.1:5190'
const SEED = path.join(__dirname, '..', 'seed')

async function main() {
  for (const name of ['articles.jsonl', 'rules.jsonl', 'changes.jsonl']) {
    const content = fs.readFileSync(path.join(SEED, name), 'utf8')
    const r = await fetch(`${BASE}/api/v1/import`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: name.replace('s.jsonl', 's'), content, source: `seed/${name}` })
    })
    const j = await r.json()
    if (!r.ok) {
      console.error(`✗ ${name}: HTTP ${r.status}`, JSON.stringify(j).slice(0, 400))
      process.exit(1)
    }
    const rep = j.report
    console.log(`✓ ${name}: articles=${rep.articles} rules=${rep.rules} changes=${rep.changes} errors=${rep.errors.length}`)
    if (rep.errors.length) console.log('  首个错误:', JSON.stringify(rep.errors[0]).slice(0, 300))
    if (rep.consistency.unresolved_rules.length || rep.consistency.rule_id_mismatch.length) {
      console.log('  ⚠ 一致性：', JSON.stringify(rep.consistency).slice(0, 300))
    }
  }
  console.log('seed 完成。抽查: curl "' + BASE + '/api/v1/articles/A-01"')
}
main().catch(e => { console.error(e); process.exit(1) })
