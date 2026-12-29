' strict'
/** 业务领域 / 维护团队默认值：上游 scope 有值即取，无则兜底 */
const DEFAULTS = { domain: '通用设计', owner_team: '平台规范组' }

/**
 * 行 ↔ API 字段映射：数据库列名（避开 MySQL 保留字）→ 对外 schema.json 原名。
 * when_cond → when；then_text → then；use_type → use；is_example → example
 */
const { parseJson } = require('../db/pool')

function articleRowToApi(row) {
  if (!row) return null
  return {
    schema_version: row.schema_version,
    example: !!row.is_example,
    id: row.id,
    revision: row.revision,
    category: row.category,
    subcategory: row.subcategory,
    tag: row.tag,
    domain: row.domain,
    owner_team: row.owner_team,
    scope: {
      level: row.scope_level,
      project_id: row.scope_project_id,
      domain: row.domain,
      owner_team: row.owner_team,
      version: row.scope_version,
      context: row.scope_context
    },
    status: row.status,
    title: row.title,
    overview: row.overview,
    scenario: row.scenario,
    boundary: row.boundary,
    rationale: row.rationale,
    rationale_type: row.rationale_type,
    examples: parseJson(row.examples_json) || [],
    resources: parseJson(row.resources_json) || [],
    rule_ids: parseJson(row.rule_ids_json) || [],
    evidence: parseJson(row.evidence_json) || [],
    gaps: parseJson(row.gaps_json) || [],
    interpretation: row.interpretation,
    updated_at: row.updated_at
  }
}

function articleRowToListApi(row) {
  if (!row) return null
  return {
    id: row.id,
    revision: row.revision,
    title: row.title,
    category: row.category,
    subcategory: row.subcategory,
    tag: row.tag,
    domain: row.domain,
    owner_team: row.owner_team,
    status: row.status,
    scope: {
      level: row.scope_level,
      project_id: row.scope_project_id,
      domain: row.domain,
      owner_team: row.owner_team,
      version: row.scope_version,
      context: row.scope_context
    },
    rule_ids: parseJson(row.rule_ids_json) || [],
    evidence_count: (parseJson(row.evidence_json) || []).length,
    version: row.scope_version,
    example: !!row.is_example,
    updated_at: row.updated_at
  }
}

function ruleRowToApi(row) {
  if (!row) return null
  return {
    schema_version: row.schema_version,
    example: !!row.is_example,
    id: row.id,
    revision: row.revision,
    article_id: row.article_id,
    article_revision: row.article_revision,
    status: row.status,
    use: row.use_type,
    target: row.target,
    when: row.when_cond,
    then: row.then_text,
    exception: row.exception_text,
    why: row.why,
    fields: parseJson(row.fields_json) || {},
    depends_on: parseJson(row.depends_on_json) || [],
    evidence_ids: parseJson(row.evidence_ids_json) || [],
    checks: parseJson(row.checks_json) || [],
    artifact_verified: !!row.artifact_verified,
    updated_at: row.updated_at
  }
}

function ruleRowToListApi(row) {
  if (!row) return null
  return {
    id: row.id,
    revision: row.revision,
    article_id: row.article_id,
    article_revision: row.article_revision,
    status: row.status,
    use: row.use_type,
    target: row.target,
    when: row.when_cond,
    then: row.then_text,
    example: !!row.is_example,
    artifact_verified: !!row.artifact_verified,
    updated_at: row.updated_at
  }
}

function changeRowToApi(row) {
  if (!row) return null
  return {
    schema_version: row.schema_version,
    example: !!row.is_example,
    id: row.id,
    article_id: row.article_id,
    article_revision: row.article_revision,
    scope: {
      level: row.scope_level,
      project_id: row.scope_project_id,
      domain: row.domain,
      owner_team: row.owner_team,
      version: row.scope_version,
      context: row.scope_context
    },
    rule_ids: parseJson(row.rule_ids_json) || [],
    action: row.action,
    baseline: parseJson(row.baseline_json),
    change: row.change_text,
    counts: parseJson(row.counts_json),
    minimum: parseJson(row.minimum_json),
    window: parseJson(row.window_json),
    route: row.route,
    review_question: row.review_question,
    missing: row.missing,
    status: row.status,
    evidence_ids: parseJson(row.evidence_ids_json) || [],
    published_delta: row.published_delta,
    decision: parseJson(row.decision_json),
    updated_at: row.updated_at
  }
}

/** JSONL 记录 → 库行（导入用）。值为 undefined 的可空列统一转 null */
function articleRecordToRow(rec) {
  const scope = rec.scope || {}
  return {
    id: rec.id, revision: rec.revision, schema_version: rec.schema_version,
    is_example: rec.example ? 1 : 0,
    category: rec.category, subcategory: rec.subcategory ?? null, tag: rec.tag ?? null,
    // 业务领域 / 维护团队：上游 scope 里给了就用，没给走默认（文档 2.1：owner_team 是 scope 的可选扩展）
    domain: rec.scope?.domain ?? rec.domain ?? DEFAULTS.domain,
    owner_team: rec.scope?.owner_team ?? rec.owner_team ?? DEFAULTS.owner_team,
    scope_level: scope.level, scope_project_id: scope.project_id ?? null,
    scope_domain: scope.domain ?? null, scope_version: scope.version, scope_context: scope.context,
    status: rec.status, title: rec.title, overview: rec.overview, scenario: rec.scenario,
    boundary: rec.boundary ?? null, rationale: rec.rationale ?? null, rationale_type: rec.rationale_type ?? null,
    examples_json: JSON.stringify(rec.examples || []),
    resources_json: JSON.stringify(rec.resources || []),
    rule_ids_json: JSON.stringify(rec.rule_ids || []),
    evidence_json: JSON.stringify(rec.evidence || []),
    gaps_json: JSON.stringify(rec.gaps || []),
    interpretation: rec.interpretation ?? null
  }
}

function ruleRecordToRow(rec) {
  return {
    id: rec.id, revision: rec.revision, article_id: rec.article_id, article_revision: rec.article_revision,
    schema_version: rec.schema_version, is_example: rec.example ? 1 : 0,
    status: rec.status, use_type: rec.use,
    target: rec.target, when_cond: rec.when, then_text: rec.then,
    exception_text: rec.exception ?? null, why: rec.why ?? null,
    fields_json: JSON.stringify(rec.fields || {}),
    evidence_ids_json: JSON.stringify(rec.evidence_ids || []),
    checks_json: JSON.stringify(rec.checks || []),
    depends_on_json: JSON.stringify(rec.depends_on || []),
    artifact_verified: rec.artifact_verified ? 1 : 0
  }
}

function changeRecordToRow(rec) {
  const scope = rec.scope || {}
  return {
    id: rec.id, article_id: rec.article_id, article_revision: rec.article_revision,
    schema_version: rec.schema_version, is_example: rec.example ? 1 : 0,
    scope_level: scope.level, scope_project_id: scope.project_id ?? null,
    scope_domain: scope.domain ?? null, scope_version: scope.version, scope_context: scope.context,
    rule_ids_json: JSON.stringify(rec.rule_ids || []),
    action: rec.action, baseline_json: JSON.stringify(rec.baseline || {}),
    change_text: rec.change,
    counts_json: JSON.stringify(rec.counts ?? null), minimum_json: JSON.stringify(rec.minimum ?? null),
    window_json: JSON.stringify(rec.window ?? null),
    route: rec.route, review_question: rec.review_question ?? null, missing: rec.missing ?? null,
    status: rec.status, evidence_ids_json: JSON.stringify(rec.evidence_ids || []),
    published_delta: rec.published_delta ? 1 : 0
  }
}

module.exports = {
  articleRowToApi, articleRowToListApi, ruleRowToApi, ruleRowToListApi, changeRowToApi,
  articleRecordToRow, ruleRecordToRow, changeRecordToRow
}
