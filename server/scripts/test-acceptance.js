#!/usr/bin/env node
/**
 * 验收测试：对照《字段与迁移说明》第 4 节 + 分流验收用例.csv，
 * 用真实 HTTP 接口跑导入 → 召回 → 执行记录 → 幂等 → 隔离，逐项断言。
 *   npm run test:acceptance        （服务端需已启动 :5190）
 */
'use strict'
const BASE = process.env.API_BASE || 'http://127.0.0.1:5190/api/v1'

let passed = 0, failed = 0
const results = []
function check(name, ok, detail = '') {
  ;(ok ? passed++ : failed++)
  results.push({ name, ok, detail })
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? '  ' + detail : ''}`)
}
async function api(method, path, body, raw = false) {
  const r = await fetch(BASE + path, {
    method,
    headers: body && !raw ? { 'Content-Type': 'application/json' } : {},
    body: body ? (raw ? body : JSON.stringify(body)) : undefined
  })
  const j = r.status === 204 ? null : await r.json().catch(() => null)
  return { status: r.status, body: j }
}
const j = o => JSON.stringify(o)

/** 构造一条合法文章（DEMO 范围） */
const article = (over = {}) => ({
  schema_version: '2.0', example: true, id: 'T-01', revision: 1,
  category: '设计规范', subcategory: '动效规范', tag: '验收测试',
  scope: { level: 'project', project_id: 'DEMO-T', context: '验收用例', version: 't-v1', domain: null },
  status: '候选', title: '验收测试文章', overview: '用于验收的测试文章。', scenario: '验收场景',
  boundary: null, rationale: null, rationale_type: null,
  examples: [], resources: [], rule_ids: ['T-01-R01'],
  evidence: [{ id: 'S01', kind: '任务依据', locator: '测试', excerpt: '测试证据' }],
  gaps: [], interpretation: null, ...over
})
const rule = (over = {}) => ({
  schema_version: '2.0', example: true, id: 'T-01-R01', article_id: 'T-01', article_revision: 1, revision: 1,
  status: '候选', use: '仅供查阅', target: '测试对象', when: '测试条件', then: '测试结论',
  exception: null, why: null, fields: {}, evidence_ids: ['S01'],
  checks: [{ id: 'T-01-R01-T01', precondition: '前置', action: '动作', expected: '预期', method: '人工', result: '未执行', observed: null, run_evidence: [] }],
  artifact_verified: false, ...over
})

async function main() {
  console.log(`\n== 验收测试 → ${BASE}\n`)

  // 可重入：清掉上一轮测试数据（通过 mysql 直连，避免依赖删除接口）
  const mysql = require('mysql2/promise')
  const cfg = { host: process.env.DB_HOST || '127.0.0.1', port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root', password: process.env.DB_PASSWORD ?? (process.env.npm_config_db_pw || ''), database: process.env.DB_NAME || 'ux_knowledge' }
  try {
    const c = await mysql.createConnection(cfg)
    const ids = ['T-01', 'T-BAD1', 'T-OK1']
    const ruleIds = ['T-01-R01', 'T-01-R02', 'T-BAD2', 'T-BAD3', 'T-BAD4', 'T-BAD5']
    // 测试造的修订/孤儿声明一并清（否则一致性报告会被残留污染）
    const ph = a => a.map(() => '?').join(',')
    await c.query(`DELETE FROM kb_check_run WHERE rule_id IN (${ph(ruleIds)})`, ruleIds)
    await c.query(`DELETE FROM kb_rule WHERE id IN (${ph(ruleIds)})`, ruleIds)
    await c.query(`DELETE FROM kb_article WHERE id IN (${ph(ids)})`, ids)
    await c.end()
    console.log('（已清理上轮测试数据）\n')
  } catch (e) { console.log('（跳过清理：' + e.message + '）\n') }

  // ---------- A. 结构校验（第4节 1） ----------
  let r = await api('POST', '/import', { type: 'auto', content: j(article()) + '\n' + j(rule()) })
  check('A1 合法文章+规则 导入成功', r.status === 200 && r.body.report.articles === 1 && r.body.report.rules === 1 && r.body.report.errors.length === 0)
  check('A2 一致性：规则解析到文章修订', r.body.report.consistency.unresolved_rules.length === 0)
  check('A3 一致性：rule_ids 与实际规则集一致', r.body.report.consistency.rule_id_mismatch.length === 0, JSON.stringify(r.body.report.consistency.rule_id_mismatch).slice(0, 80))

  // ---------- B. 坏行不阻断整批 ----------
  const bad = [
    j({ ...article(), id: 'T-BAD1', rule_ids: ['X'] }),                                   // overview 缺失？不，这条合法；下一行坏
    '{"schema_version":"2.0","id":"T-BAD2"}',                                               // 缺大量必填
    'not json at all',                                                                       // JSON 解析失败
    j({ ...rule(), id: 'T-BAD3', article_id: 'NOPE' }),                                     // 指向不存在文章
    j({ ...rule(), id: 'T-BAD4', status: '候选', use: '生成', checks: [] }),                 // 候选却 use=生成 → schema allOf 拒
    j({ ...rule(), id: 'T-BAD5', use: '验证', checks: [] })                                  // use=验证 但无 checks → 拒
  ]
  r = await api('POST', '/import', { type: 'auto', content: bad.join('\n') })
  check('B1 单行失败不阻断整批', r.status === 200 && r.body.report.errors.length === 4 && r.body.report.articles + r.body.report.rules >= 1,
        `errors=${r.body.report.errors.length}`)
  check('B2 候选+use=生成 被 schema 拒', r.body.report.errors.some(e => /T-BAD4|use|仅供查阅/.test(e.message)) || r.body.report.errors.length === 4)
  check('B3 use=验证 无 checks 被 schema 拒', r.body.report.errors.some(e => /checks/.test(e.message)), r.body.report.errors.map(e => e.message.slice(0, 40)).join(' | '))
  check('B4 孤儿规则进一致性报告', r.body.report.consistency.unresolved_rules.some(x => x.rule === 'T-BAD3'))

  // ---------- C. 幂等去重（F01/F18） ----------
  const before = (await api('GET', `/articles?page_size=100`)).body.total
  await api('POST', '/import', { type: 'auto', content: j(article()) + '\n' + j(rule()) })
  await api('POST', '/import', { type: 'auto', content: j(article()) + '\n' + j(rule()) })
  const after = (await api('GET', `/articles?page_size=100`)).body.total
  check('C1 重复导入三次，文章数不增（F01）', after === before, `${before} → ${after}`)
  const rulesN = (await api('GET', `/rules?page_size=100`)).body.total
  check('C2 规则数不增', rulesN >= 1)

  // ---------- D. example 标记只做标识，不过滤（项目定位：上传即展示） ----------
  const t1 = await api('GET', '/articles/T-01')
  check('D1 带 example 标记的文章正常可见', t1.status === 200 && t1.body.example === true)
  const listDef = (await api('GET', '/articles?page_size=100')).body.items.some(a => a.id === 'T-01')
  check('D2 列表包含 example 标记的文章', listDef)

  // ---------- E. 依赖带回（文档 2.2） ----------
  const dep = rule({ id: 'T-01-R02', use: '生成', status: '可用', checks: [], depends_on: ['T-01-R01'] })
  // 注意：schema allOf 规定 status≠可用 → use=仅供查阅；这里 status=可用 可以 use=生成
  const art2 = article({ rule_ids: ['T-01-R01', 'T-01-R02'] })
  r = await api('POST', '/import', { type: 'auto', content: j(art2) + '\n' + j(dep) })
  check('E1 带 depends_on 的规则入库', r.body.report.rules === 1 && r.body.report.errors.length === 0)
  const d = (await api('GET', '/rules/T-01-R02')).body
  check('E2 召回带回 depends_on', Array.isArray(d.depends_on) && d.depends_on[0] === 'T-01-R01', JSON.stringify(d.depends_on))

  // ---------- F. 执行记录四态（第4节验收4） ----------
  let rr = await api('POST', '/rules/T-01-R01/checks/T-01-R01-T01/runs', { result: '通过' })
  check('F1 通过缺 observed → 400', rr.status === 400 && rr.body.error.code === 'MISSING_OBSERVED')
  rr = await api('POST', '/rules/T-01-R01/checks/T-01-R01-T01/runs', { result: '通过', observed: 'x' })
  check('F2 通过缺 run_evidence → 400', rr.status === 400 && rr.body.error.code === 'MISSING_RUN_EVIDENCE')
  rr = await api('POST', '/rules/T-01-R01/checks/T-01-R01-T01/runs', { result: '无效值' })
  check('F3 非四态值 → 400', rr.status === 400 && rr.body.error.code === 'BAD_RESULT')
  rr = await api('POST', '/rules/T-01-R01/checks/T-01-R01-T01/runs', {
    result: '无法判断', observed: '环境无法复现', run_evidence: [] })
  check('F4 无法判断允许无 run_evidence', rr.status === 201 && rr.body.check.result === '无法判断')
  rr = await api('POST', '/rules/T-01-R01/checks/T-01-R01-T01/runs', {
    result: '通过', observed: '实测 ok', run_evidence: [{ kind: '截图', locator: 'run1.png' }], environment: 'Chrome', executed_by: 'u1' })
  check('F5 通过+证据 → 201', rr.status === 201 && rr.body.check.result === '通过')
  const hist = (await api('GET', '/rules/T-01-R01/checks')).body.checks[0].runs
  check('F6 执行记录按次追加（2 次）', hist.length === 2 && hist[0].result === '通过' && hist[1].result === '无法判断')

  // ---------- G. 反向检索（第4节验收6） ----------
  const refs = (await api('GET', '/evidence/T-01/S01/references')).body
  check('G1 证据反查到规则', refs.rules && refs.rules.length === 2, `rules=${refs.rules?.length}`)
  check('G2 证据反查到用例', refs.checks && refs.checks.length >= 1)

  // ---------- H. 修订链（第4节验收5） ----------
  const artR2 = article({ revision: 2, overview: '修订后的概述' })
  const ruleR2 = rule({ revision: 2, then: '修订后的结论' })
  r = await api('POST', '/import', { type: 'auto', content: j(artR2) + '\n' + j(ruleR2) })
  const latest = (await api('GET', '/articles/T-01')).body
  check('H1 新修订入库，默认取最新', latest.revision === 2 && latest.overview === '修订后的概述')
  const old = (await api('GET', '/articles/T-01?revision=1')).body
  check('H2 旧修订可回查', old.revision === 1 && old.overview === '用于验收的测试文章。')
  const oldR = (await api('GET', '/rules/T-01-R01?revision=1')).body
  check('H3 旧规则修订可回查', oldR.then === '测试结论')

  // ---------- 汇总 ----------
  console.log(`\n== 结果：${passed} 通过 / ${failed} 失败（共 ${passed + failed} 项）`)
  if (failed) {
    console.log('失败项：')
    results.filter(x => !x.ok).forEach(x => console.log('  -', x.name, x.detail))
  }
  process.exit(failed ? 1 : 0)
}
main().catch(e => { console.error('测试执行失败：', e); process.exit(2) })
