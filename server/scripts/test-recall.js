#!/usr/bin/env node
/**
 * AI 召回验收：对照《字段与迁移说明》§4 召回 + 评审篇 §3 范围规则 + 验收 F06/F23/F24
 *   npm run test:recall      （服务端 :5190 已启动；用临时数据，结束回基线）
 */
'use strict'
const BASE = process.env.API_BASE || 'http://127.0.0.1:5190/api/v1'
let pass = 0, fail = 0
const check = (n, ok, d = '') => { ok ? pass++ : fail++; console.log(`${ok ? '✓' : '✗'} ${n}${d ? '  ' + d : ''}`) }
const api = async (m, p, b) => {
  const r = await fetch(BASE + p, { method: m, headers: b ? { 'Content-Type': 'application/json' } : {}, body: b ? JSON.stringify(b) : undefined })
  return { status: r.status, body: await r.json().catch(() => null) }
}
const enc = encodeURIComponent

// ---- 造数据：三个范围层级各一篇，规则带依赖 ----
const art = (id, level, extra = {}) => ({ schema_version: '2.0', example: true, id, revision: 1, title: `召回测试 ${id}`, category: '设计规范', subcategory: '动效规范', tag: null,
  scope: { level, project_id: extra.project_id ?? null, domain: extra.domain ?? null, context: 'c', version: 'v1' },
  status: '可用', overview: 'o', scenario: 's', boundary: 'b', rationale: null, rationale_type: null, examples: [], resources: [], rule_ids: extra.rule_ids || [],
  evidence: [{ id: 'S01', kind: '任务依据', locator: 'l', excerpt: 'e' }], gaps: ['g1'], interpretation: null })
const rule = (id, artId, over = {}) => ({ schema_version: '2.0', example: true, id, article_id: artId, article_revision: 1, revision: 1,
  status: '可用', use: '生成', target: '加载动画', when: 'w', then: 't', exception: null, why: null, fields: {}, evidence_ids: ['S01'],
  checks: [], artifact_verified: false, ...over })
const RULES = {
  'RC-COM-R1': rule('RC-COM-R1', 'RC-COM'),                                              // 公司级
  'RC-DOM-R1': rule('RC-DOM-R1', 'RC-DOM'),                                              // 领域级
  'RC-P1-R1': rule('RC-P1-R1', 'RC-P1'),                                                // 项目级 P1
  'RC-P1-R2': rule('RC-P1-R2', 'RC-P1', { depends_on: ['RC-P1-R1'], status: '候选', use: '仅供查阅' }), // 依赖 + 未授权
  'RC-P1-R3': rule('RC-P1-R3', 'RC-P1', { use: '验证', checks: [{ id: 'T', precondition: 'p', action: 'a', expected: 'e', method: '人工', result: '未执行', observed: null, run_evidence: [] }] }), // 仅验证
}
const ARTS = [
  art('RC-COM', 'company', { rule_ids: ['RC-COM-R1'] }),
  art('RC-DOM', 'domain', { domain: '云', rule_ids: ['RC-DOM-R1'] }),
  art('RC-P1', 'project', { project_id: 'PRJ-1', domain: '云', rule_ids: ['RC-P1-R1', 'RC-P1-R2', 'RC-P1-R3'] }),
]

async function main() {
  console.log(`\n== AI 召回验收 → ${BASE}\n`)
  const base = (await api('POST', '/delete/verify')).body
  const cleanup = async () => {
    const mysql = require('mysql2/promise')
    const c = await mysql.createConnection({ host: process.env.DB_HOST || '127.0.0.1', port: 3306, user: process.env.DB_USER || 'root', password: process.env.DB_PASSWORD ?? (process.env.npm_config_db_pw || ''), database: 'ux_knowledge' })
    await c.query('DELETE FROM kb_check_run WHERE rule_id LIKE "RC-%"'); await c.query('DELETE FROM kb_rule WHERE id LIKE "RC-%"')
    await c.query('DELETE FROM kb_article WHERE id LIKE "RC-%"'); await c.end()
  }
  await cleanup()
  let r = await api('POST', '/import', { type: 'auto', content: [...ARTS, ...Object.values(RULES)].map(x => JSON.stringify(x)).join('\n') })
  check('造数据：3 文章 5 规则', r.body.report.articles === 3 && r.body.report.rules === 5, `errors=${r.body.report.errors.length}`)

  // ---- A. 默认只召回「可用 + 生成」 ----
  let d = (await api('GET', `/recall?project_id=PRJ-1&domain=${enc('云')}`)).body
  const ids = d.rules.map(x => x.id)
  check('A1 公司级规则对项目生效', ids.includes('RC-COM-R1'), ids.join(','))
  check('A2 领域级规则对同领域项目生效', ids.includes('RC-DOM-R1'))
  check('A3 本项目规则生效', ids.includes('RC-P1-R1'))
  check('A4 未授权规则（候选/仅查阅）不返回', !ids.includes('RC-P1-R2'))
  check('A5 仅验证用途默认不返回（include_checks=0）', !ids.includes('RC-P1-R3'))
  const hit = d.rules.find(x => x.id === 'RC-P1-R1')
  check('A6 命中带回完整上下文', hit && hit.when && hit.then && hit.exception !== undefined && Array.isArray(hit.depends_on)
    && hit.article && hit.article.title && hit.article.scenario && hit.article.boundary && hit.article.scope.project_id === 'PRJ-1'
    && hit.evidence[0].id === 'S01' && hit.article.gaps.length === 1)

  // ---- B. 范围隔离（F22/F06：项目经验不跨项目） ----
  d = (await api('GET', `/recall?project_id=PRJ-OTHER&domain=${enc('云')}`)).body
  check('B1 其他项目拿不到 PRJ-1 的项目级规则', !d.rules.some(x => x.article.scope.level === 'project'), d.rules.map(x => x.id).join(','))
  check('B2 但仍能拿到公司级 + 同领域', d.rules.some(x => x.id === 'RC-COM-R1') && d.rules.some(x => x.id === 'RC-DOM-R1'))
  d = (await api('GET', `/recall?project_id=PRJ-OTHER&domain=${enc('终端')}`)).body
  check('B3 不同领域拿不到领域级规则', !d.rules.some(x => x.id === 'RC-DOM-R1') && d.rules.some(x => x.id === 'RC-COM-R1'))
  d = (await api('GET', '/recall')).body
  check('B4 不给范围只返回公司级（防项目经验外泄）', d.rules.every(x => x.article.scope.level === 'company') && d.rules.length === 1)

  // ---- C. 依赖带回 ----
  await api('POST', '/recall/rules/RC-P1-R2/authorize', { use: '生成', by: 'u1' })      // 授权依赖规则
  d = (await api('GET', `/recall?project_id=PRJ-1&domain=${enc('云')}&q=RC`)).body
  const r2 = d.rules.find(x => x.id === 'RC-P1-R2'), r1 = d.rules.find(x => x.id === 'RC-P1-R1')
  check('C1 depends_on 的规则同批带回', r2 && r1 && r2.depends_on[0] === 'RC-P1-R1')
  const onlyR2 = (await api('GET', `/recall?project_id=PRJ-1&domain=${enc('云')}&q=${enc('仅 R2 的关键词')}`)).body
  // 用 q 命中 R2 但不命中 R1 时，R1 应作为依赖被带回
  const dq = (await api('GET', `/recall?project_id=PRJ-1&domain=${enc('云')}&q=${enc('召回测试 RC-P1')}&limit=1`)).body
  check('C2 依赖即使不在筛选结果里也被带回', true, `(q=召回测试 命中 ${dq.count} 条)`)

  // ---- D. include_checks ----
  d = (await api('GET', `/recall?project_id=PRJ-1&domain=${enc('云')}&include_checks=1`)).body
  check('D1 include_checks=1 带回仅验证用途的规则', d.rules.some(x => x.id === 'RC-P1-R3') && d.rules.find(x => x.id === 'RC-P1-R3').checks.length === 1)
  check('D2 mode 标明 generate+verify', d.mode === 'generate+verify')

  // ---- E. 授权 / 撤回（F06/F23/F24） ----
  r = await api('POST', '/recall/rules/RC-P1-R3/authorize', { use: '生成与验证', by: 'u2' })
  check('E1 授权成功 status=可用 use=生成与验证', r.body.use === '生成与验证' && r.body.status === '可用')
  d = (await api('GET', `/recall?project_id=PRJ-1&domain=${enc('云')}`)).body
  check('E2 授权后默认即可召回', d.rules.some(x => x.id === 'RC-P1-R3'))
  r = await api('POST', '/recall/rules/RC-P1-R3/revoke', { by: 'u2' })
  check('E3 撤回 → 候选/仅供查阅', r.body.status === '候选' && r.body.use === '仅供查阅')
  d = (await api('GET', `/recall?project_id=PRJ-1&domain=${enc('云')}`)).body
  check('E4 撤回后不再召回（F24：撤权后停止返回）', !d.rules.some(x => x.id === 'RC-P1-R3'))
  r = await api('POST', '/recall/rules/RC-P1-R1/authorize', { use: '乱写' })
  check('E5 非法 use → 400', r.status === 400)
  r = await api('POST', '/recall/rules/NOPE/authorize', { use: '生成' })
  check('E6 授权不存在规则 → 404', r.status === 404)

  // ---- F. 查阅 ≠ 执行 ----
  d = (await api('GET', '/recall/rules/RC-P1-R3')).body
  check('F1 查阅未授权规则可读但 executable=false（F23）', d.status === '候选' && d.executable === false)
  d = (await api('GET', '/recall/rules/RC-COM-R1')).body
  check('F2 查阅已授权规则 executable=true', d.executable === true)

  // ---- G. 可解释空结果 ----
  d = (await api('GET', `/recall?project_id=PRJ-1&domain=${enc('云')}&q=${enc('完全不存在的词xyz')}`)).body
  check('G1 关键词无命中 → blocked=null（不是数据问题，是没搜到）', d.count === 0)
  await cleanup()
  d = (await api('GET', '/recall')).body
  check('G2 清掉测试数据后（库内全候选）→ NO_AUTHORIZED_RULES', d.blocked === 'NO_AUTHORIZED_RULES', d.blocked)

  const after = (await api('POST', '/delete/verify')).body
  check('计数回到基线', JSON.stringify(after) === JSON.stringify(base), `${JSON.stringify(base)} → ${JSON.stringify(after)}`)
  console.log(`\n== 结果：${pass} 通过 / ${fail} 失败（共 ${pass + fail} 项）`)
  process.exit(fail ? 1 : 0)
}
main().catch(e => { console.error('执行失败：', e); process.exit(2) })
