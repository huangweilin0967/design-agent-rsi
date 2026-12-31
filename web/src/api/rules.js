import request from './request'

/** 规则列表：{ status, use, article_id, q, page, page_size } */
export const listRules = params => request.get('/rules', { params })

/** 规则详情 */
export const getRule = (id, revision) =>
  request.get(`/rules/${encodeURIComponent(id)}`, { params: revision ? { revision } : {} })

/** 全部规则的用例总览（质量评估页，一次请求） */
export const getChecksOverview = () => request.get('/rules/checks/overview')

/** 规则用例 + 执行历史 */
export const getRuleChecks = (id, revision) =>
  request.get(`/rules/${encodeURIComponent(id)}/checks`, { params: revision ? { revision } : {} })

/** 追加一次执行记录 */
export const appendCheckRun = (id, checkId, payload) =>
  request.post(`/rules/${encodeURIComponent(id)}/checks/${encodeURIComponent(checkId)}/runs`, payload)
