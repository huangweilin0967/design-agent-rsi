#!/usr/bin/env node
/** 删除接口验收：用临时测试数据，不触碰真实数据。npm run test:delete */
'use strict'
const BASE = process.env.API_BASE || 'http://127.0.0.1:5190/api/v1'
let pass = 0, fail = 0
const check = (n, ok, d = '') => { ok ? pass++ : fail++; console.log(`${ok ? '✓' : '✗'} ${n}${d ? '  ' + d : ''}`) }
const api = async (m, p, b) => {
  const r = await fetch(BASE + p, { method: m, headers: b ? { 'Content-Type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined })
  return { status: r.status, body: await r.json().catch(() => null) }
}
const art = (id, cat, sub, ruleIds) => ({ schema_version: '2.0', example: true, id, revision: 1, title: '删除测试', category: cat, subcategory: sub, tag: null,
  scope: { level: 'project', project_id: 'DEMO-D', context: 'x', version: 'v1', domain: null }, status: '候选', overview: 'o', scenario: 's', boundary: null, rationale: null, rationale_type: null,
  examples: [], resources: [], rule_ids: ruleIds, evidence: [{ id: 'S01', kind: '任务依据', locator: 'l', excerpt: 'e' }], gaps: [], interpretation: null })
const rule = (id, artId, rev = 1) => ({ schema_version: '2.0', example: true, id, article_id: artId, article_revision: rev, revision: rev, status: '候选', use: '仅供查阅',
  target: 't', when: 'w', then: 'x', exception: null, why: null, fields: {}, evidence_ids: ['S01'],
  checks: [{ id: id + '-T01', precondition: 'p', action: 'a', expected: 'e', method: '人工', result: '未执行', observed: null, run_evidence: [] }], artifact_verified: false })
const chg = (id, artId, ruleIds) => ({ schema_version: '2.0', example: true, id, article_id: artId, article_revision: 1,
  scope: { level: 'project', project_id: 'DEMO-D', context: 'x', version: 'v1', domain: null }, rule_ids: ruleIds, action: '待比对',
  baseline: { checked: false, match: null, ref: null, before: null }, change: 'c', counts: null, minimum: null, window: null, route: 'r', review_question: null, missing: null,
  status: '待处理', evidence_ids: ['S01'], published_delta: 0 })

async function main() {
  console.log(`\n== 删除接口验收 → ${BASE}\n`)
  const base = (await api('POST', '/delete/verify')).body
  console.log('基线计数:', JSON.stringify(base))

  // 造 3 篇文章（2 篇在「删除测试类/甲」，1 篇在「删除测试类/乙」），各 1 规则 1 建议，D-A1 规则有执行记录 + 第 2 修订
  const lines = [
    art('D-A1', '删除测试类', '甲', ['D-A1-R1']), rule('D-A1-R1', 'D-A1'), chg('D-C1', 'D-A1', ['D-A1-R1']),
    art('D-A2', '删除测试类', '甲', ['D-A2-R1']), rule('D-A2-R1', 'D-A2'), chg('D-C2', 'D-A2', ['D-A2-R1']),
    art('D-A3', '删除测试类', '乙', ['D-A3-R1']), rule('D-A3-R1', 'D-A3'), chg('D-C3', 'D-A3', ['D-A3-R1'])
  ]
  let r = await api('POST', '/import', { type: 'auto', content: lines.map(x => JSON.stringify(x)).join('\n') })
  check('造测试数据', r.status === 200 && r.body.report.articles === 3 && r.body.report.rules === 3 && r.body.report.changes === 3 && !r.body.report.errors.length)
  // 第 2 修订 + 一条执行记录
  await api('POST', '/import', { type: 'auto', content: JSON.stringify({ ...art('D-A1', '删除测试类', '甲', ['D-A1-R1']), revision: 2 }) })
  await api('POST', '/import', { type: 'auto', content: JSON.stringify(rule('D-A1-R1', 'D-A1', 2)) })
  await api('POST', '/rules/D-A1-R1/checks/D-A1-R1-T01/runs', { result: '无法判断', observed: '环境无法复现', run_evidence: [] })

  // ---- 单条：删文章（级联） ----
  let imp = (await api('GET', '/delete/articles/D-A1/impact')).body
  check('文章影响预览：2 修订 / 2 规则 / 1 建议 / 1 执行记录', imp.revisions === 2 && imp.rules === 2 && imp.changes === 1 && imp.check_runs === 1, JSON.stringify(imp))
  r = await api('DELETE', '/delete/articles/D-A1')
  check('删文章 D-A1 级联计数', r.status === 200 && r.body.articles === 2 && r.body.rules === 2 && r.body.changes === 1 && r.body.check_runs === 1, JSON.stringify(r.body))
  check('删后 GET 文章 → 404', (await api('GET', '/articles/D-A1')).status === 404)
  check('删后 GET 规则 → 404', (await api('GET', '/rules/D-A1-R1')).status === 404)
  check('删后 GET 建议 → 404', (await api('GET', '/changes/D-C1')).status === 404)
  check('再删同一篇 → 404（幂等）', (await api('DELETE', '/delete/articles/D-A1')).status === 404)
  check('其他文章未受影响', (await api('GET', '/articles/D-A2')).status === 200)

  // ---- 单条：删规则（只删规则+执行记录，文章/建议保留） ----
  r = await api('DELETE', '/delete/rules/D-A2-R1')
  check('删规则 D-A2-R1', r.status === 200 && r.body.rules === 1)
  check('规则删后文章仍在', (await api('GET', '/articles/D-A2')).status === 200)
  check('规则删后建议仍在（不级联）', (await api('GET', '/changes/D-C2')).status === 200)
  // ---- 单条：删建议 ----
  r = await api('DELETE', '/delete/changes/D-C2')
  check('删建议 D-C2', r.status === 200 && r.body.changes === 1)
  check('建议删后文章仍在', (await api('GET', '/articles/D-A2')).status === 200)

  // ---- 按分类：删「删除测试类/甲」（此时只剩 D-A2 一篇） ----
  imp = (await api('GET', '/delete/category/impact?category=' + encodeURIComponent('删除测试类') + '&subcategory=' + encodeURIComponent('甲'))).body
  check('分类影响预览（甲）：1 文章 0 规则 0 建议', imp.articles === 1 && imp.rules === 0 && imp.changes === 0, JSON.stringify(imp))
  imp = (await api('GET', '/delete/category/impact?category=' + encodeURIComponent('删除测试类'))).body
  check('分类影响预览（整个类）：2 文章 1 规则 1 建议', imp.articles === 2 && imp.rules === 1 && imp.changes === 1, JSON.stringify(imp))
  r = await api('DELETE', '/delete/category?category=' + encodeURIComponent('删除测试类') + '&subcategory=' + encodeURIComponent('甲'))
  check('删分类「甲」只删甲的文章', r.status === 200 && r.body.articles === 1 && r.body.rules === 0)
  check('「乙」的文章仍在', (await api('GET', '/articles/D-A3')).status === 200)
  r = await api('DELETE', '/delete/category?category=' + encodeURIComponent('删除测试类'))
  check('删整个分类「删除测试类」级联', r.status === 200 && r.body.articles === 1 && r.body.rules === 1 && r.body.changes === 1, JSON.stringify(r.body))
  check('删不存在的分类 → 404', (await api('DELETE', '/delete/category?category=' + encodeURIComponent('不存在类'))).status === 404)
  check('缺 category 参数 → 400', (await api('DELETE', '/delete/category')).status === 400)

  // ---- 回到基线 ----
  const after = (await api('POST', '/delete/verify')).body
  check('删后计数回到基线', JSON.stringify(after) === JSON.stringify(base), `${JSON.stringify(base)} → ${JSON.stringify(after)}`)

  console.log(`\n== 结果：${pass} 通过 / ${fail} 失败（共 ${pass + fail} 项）`)
  process.exit(fail ? 1 : 0)
}
main().catch(e => { console.error('执行失败：', e); process.exit(2) })
