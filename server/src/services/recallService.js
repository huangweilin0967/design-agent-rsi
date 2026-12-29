'use strict'
/**
 * AI 召回服务（下游 AI 使用知识时调用）
 *
 * 文档约束（字段与迁移说明 §4 召回；评审篇 §3）：
 *  - 默认生成只召回 status=可用 且 use∈{生成,生成与验证} 的规则；候选/暂停/已归档/仅查阅一律不返回
 *  - 命中规则必须连带带回：适用范围、版本、前提(when)、结论(then)、例外、依赖(depends_on)、证据，
 *    以及所属文章的 title/overview/scenario/boundary（§2.1：「单独召回规则时也要带回这些必要条件」）
 *  - 范围匹配按层级：company 规则对所有项目生效；domain 规则对同领域生效；project 规则只对本项目生效
 *    （评审篇：「仅有项目经验时，作用范围保持在项目内」）
 *  - dependents 一并返回（depends_on 指向的规则必须同批带回，否则 AI 拿到的规则缺条件）
 */
const { q, parseJson } = require('../db/pool')

const GEN_USES = ['生成', '生成与验证']

/** 规则行 → 召回 payload（含所属文章上下文） */
async function enrichRule(row, articleCache) {
  let art = articleCache.get(row.article_id + '@' + row.article_revision)
  if (art === undefined) {
    const a = await q('SELECT * FROM kb_article WHERE id = ? AND revision = ?', [row.article_id, row.article_revision])
    art = a[0] || null
    articleCache.set(row.article_id + '@' + row.article_revision, art)
  }
  const evidence = art ? (parseJson(art.evidence_json) || []) : []
  const evidenceIds = parseJson(row.evidence_ids_json) || []
  const checks = parseJson(row.checks_json) || []
  return {
    id: row.id, revision: row.revision,
    status: row.status, use: row.use_type,
    target: row.target, when: row.when_cond, then: row.then_text,
    exception: row.exception_text, why: row.why,
    fields: parseJson(row.fields_json) || {},
    depends_on: parseJson(row.depends_on_json) || [],
    artifact_verified: !!row.artifact_verified,
    // 所属文章的必要条件（§2.1）
    article: art ? {
      id: art.id, revision: art.revision, title: art.title, overview: art.overview,
      scenario: art.scenario, boundary: art.boundary,
      category: art.category, subcategory: art.subcategory,
      scope: { level: art.scope_level, project_id: art.scope_project_id, domain: art.domain, version: art.scope_version, context: art.scope_context },
      gaps: parseJson(art.gaps_json) || []
    } : null,
    // 证据：按规则的 evidence_ids 从文章证据表取（短编号仅文章内有效）
    evidence: evidence.filter(e => evidenceIds.includes(e.id)),
    // 用例：供 AI 验证时参考
    checks: checks.map(c => ({ id: c.id, precondition: c.precondition, action: c.action, expected: c.expected, method: c.method, result: c.result }))
  }
}

/** 范围 SQL：按调用方 (project_id, domain) 匹配三层级 */
function scopeSql(alias, params, { projectId, domain }) {
  const conds = []
  conds.push(`${alias}.scope_level = 'company'`)                       // 公司级对所有人生效
  if (domain) conds.push(`(${alias}.scope_level = 'domain' AND ${alias}.domain = ?)`), params.push(domain)
  if (projectId) conds.push(`(${alias}.scope_level = 'project' AND ${alias}.scope_project_id = ?)`), params.push(projectId)
  return conds.length ? `(${conds.join(' OR ')})` : '(0)'
}

/**
 * 召回规则
 * @param opts { project_id, domain, q, category, subcategory, limit, include_checks }
 *   include_checks=true 时 use∈{验证,生成与验证} 的也返回（供验证程序用）
 */
async function recall(opts = {}) {
  const projectId = opts.project_id || null
  const domain = opts.domain || null
  const includeChecks = !!opts.include_checks
  const limit = Math.min(Math.max(1, opts.limit || 20), 100)

  // 必须给范围：无 project_id/domain 时只匹配 company 级（防止项目经验被跨项目误用）
  const params = []
  const where = [
    "r.status = '可用'",
    includeChecks ? "r.use_type IN ('生成','验证','生成与验证')" : "r.use_type IN ('生成','生成与验证')",
    `r.revision = (SELECT MAX(revision) FROM kb_rule r2 WHERE r2.id = r.id)`   // 只取最新修订
  ]
  const artScope = scopeSql('a', params, { projectId, domain })
  where.push(`EXISTS (SELECT 1 FROM kb_article a WHERE a.id = r.article_id AND a.revision = r.article_revision AND ${artScope})`)
  if (opts.q) {
    where.push('(r.target LIKE ? OR r.when_cond LIKE ? OR r.then_text LIKE ? OR a0.title LIKE ?)')
    const kw = `%${opts.q}%`; params.push(kw, kw, kw, kw)
  }
  if (opts.category) { where.push('a0.category = ?'); params.push(opts.category) }
  if (opts.subcategory) { where.push('a0.subcategory = ?'); params.push(opts.subcategory) }

  const sql = `
    SELECT r.* FROM kb_rule r
    JOIN kb_article a0 ON a0.id = r.article_id AND a0.revision = r.article_revision
    WHERE ${where.join(' AND ')}
    ORDER BY ${opts.q ? 'a0.updated_at DESC' : 'a0.scope_level ASC, r.id ASC'}
    LIMIT ?`
  params.push(limit)
  const rows = await q(sql, params)

  const cache = new Map()
  let rules = []
  for (const r of rows) rules.push(await enrichRule(r, cache))

  // dependents：depends_on 指向的规则即使没被筛中也要带回（否则 AI 拿到不完整的规则）
  const have = new Set(rules.map(r => r.id))
  const missingDeps = [...new Set(rules.flatMap(r => r.depends_on))].filter(id => !have.has(id))
  if (missingDeps.length) {
    const depRows = await q(
      `SELECT * FROM kb_rule WHERE id IN (${missingDeps.map(() => '?').join(',')}) AND revision = (SELECT MAX(revision) FROM kb_rule r2 WHERE r2.id = kb_rule.id)`,
      missingDeps)
    for (const d of depRows) { const e = await enrichRule(d, cache); e._via_dependency_of = rules.filter(r => r.depends_on.includes(d.id)).map(r => r.id); rules.push(e); have.add(d.id) }
  }

  // 为什么没结果：给调用方可解释的原因（而不是空数组）
  let blocked = null
  if (!rules.length) {
    const [[{ n: total }]] = [await q('SELECT COUNT(*) n FROM kb_rule r JOIN kb_article a ON a.id = r.article_id AND a.revision = r.article_revision WHERE 1=1')]
    const [[{ n: usable }]] = [await q("SELECT COUNT(*) n FROM kb_rule WHERE status = '可用' AND use_type IN ('生成','生成与验证','验证')")]
    if (!total) blocked = 'NO_DATA'
    else if (!usable) blocked = 'NO_AUTHORIZED_RULES'          // 有规则但全是候选/仅查阅
    else blocked = 'OUT_OF_SCOPE'                               // 有可用规则但不在本项目/领域范围
  }
  return {
    ok: true,
    scope: { project_id: projectId, domain },
    mode: includeChecks ? 'generate+verify' : 'generate',
    count: rules.length,
    rules,
    blocked, blocked_hint: {
      NO_DATA: '知识库为空',
      NO_AUTHORIZED_RULES: '库内规则均未授权生成（status=候选 或 use=仅供查阅）；需设计师确认后才可被 AI 使用',
      OUT_OF_SCOPE: '可用规则不属于本项目/领域（项目级规则只在原项目生效，不可跨项目套用）'
    }[blocked] || null
  }
}

/** 查阅：按 id 取一条规则（含完整上下文），不受 status/use 限制（查阅 ≠ 执行授权） */
async function lookup(id, revision) {
  const rows = revision
    ? await q('SELECT * FROM kb_rule WHERE id = ? AND revision = ?', [id, revision])
    : await q('SELECT * FROM kb_rule WHERE id = ? ORDER BY revision DESC LIMIT 1', [id])
  if (!rows.length) return null
  const rule = await enrichRule(rows[0], new Map())
  rule.executable = rule.status === '可用' && GEN_USES.includes(rule.use)
  return rule
}

module.exports = { recall, lookup, enrichRule }
