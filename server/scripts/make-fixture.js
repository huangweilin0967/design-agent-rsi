#!/usr/bin/env node
/** 生成可上传的混合测试文件：3 行合法 + 3 行故意坏，一行一个 JSON（npm run fixture） */
const fs = require('fs')
const path = require('path')

const article = {
  schema_version: '2.0', example: true, id: 'T-01', revision: 1,
  title: '验收测试文章', category: '设计规范', subcategory: '动效规范', tag: '验收测试',
  scope: { level: 'project', project_id: 'DEMO-T', context: '验收用例', version: 't-v1', domain: null },
  status: '候选', overview: '用于验收的测试文章。', scenario: '验收场景',
  boundary: null, rationale: null, rationale_type: null,
  examples: [], resources: [], rule_ids: ['T-01-R01', 'T-01-R02'],
  evidence: [{ id: 'S01', kind: '任务依据', locator: '测试', excerpt: '测试证据' }],
  gaps: [], interpretation: null
}
const ruleBase = {
  schema_version: '2.0', example: true, article_id: 'T-01', article_revision: 1, revision: 1,
  exception: null, why: null, fields: {}, evidence_ids: ['S01'], artifact_verified: false
}
const rows = [
  article,
  { ...ruleBase, id: 'T-01-R01', status: '候选', use: '仅供查阅', target: '测试对象', when: '测试条件', then: '测试结论',
    checks: [{ id: 'T-01-R01-T01', precondition: '前置', action: '动作', expected: '预期', method: '人工', result: '未执行', observed: null, run_evidence: [] }] },
  { ...ruleBase, id: 'T-01-R02', status: '可用', use: '生成', target: '带依赖的生成规则', when: '可用条件', then: '生成结论', checks: [], depends_on: ['T-01-R01'] },
  // ---- 以下 3 行故意坏，用于验证「单行失败不阻断整批」 ----
  { schema_version: '2.0', example: true, id: 'T-BAD1', title: '缺很多必填字段' },                       // 缺 scope/status/overview…
  { ...ruleBase, id: 'T-BAD2', status: '候选', use: '生成', target: 'x', when: 'x', then: 'x', checks: [] }, // 候选却 use=生成 → schema 拒
  { ...ruleBase, id: 'T-BAD3', status: '可用', use: '验证', target: 'x', when: 'x', then: 'x', checks: [] }   // use=验证 但无 checks → 拒
]

const out = path.join(__dirname, '..', 'test-fixtures', 'import-test.jsonl')
fs.mkdirSync(path.dirname(out), { recursive: true })
fs.writeFileSync(out, rows.map(r => JSON.stringify(r)).join('\n') + '\n')
console.log(`✓ ${out}（${rows.length} 行：3 合法 + 3 故意坏）`)
