import request from './request'

/** 业务领域 / 维护团队 / 证据类型 去重列表（知识库筛选行动态数据） */
export const getFacets = () => request.get('/facets')

/** 分类树（侧边栏动态数据；一期侧边栏写死，此接口为动态化预留） */
export const getTaxonomy = () => request.get('/taxonomy')

/** 状态/动作/用例计数（首页看板） */
export const getStats = () => request.get('/stats')

/** 证据反向检索：谁引用了这条证据 */
export const getEvidenceReferences = (articleId, evidenceId) =>
  request.get(`/evidence/${encodeURIComponent(articleId)}/${encodeURIComponent(evidenceId)}/references`)

/** JSONL 导入（文本） */
export const importJsonl = (content, type = 'auto', source = 'manual') =>
  request.post('/import', { type, content, source })

/** JSONL 导入（文件上传） */
export const importFile = (file) => {
  const form = new FormData()
  form.append('file', file)
  return request.post('/import', form, { headers: { 'Content-Type': 'multipart/form-data' } })
}
