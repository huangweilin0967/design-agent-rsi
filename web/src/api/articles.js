import request from './request'

/** 文章列表：{ category, subcategory, status, level, project_id, domain, q, page, page_size } */
export const listArticles = params => request.get('/articles', { params })

/** 文章详情（revision 缺省 = 最新修订） */
export const getArticle = (id, revision) =>
  request.get(`/articles/${encodeURIComponent(id)}`, { params: revision ? { revision } : {} })

/** 文章修订下的规则 */
export const getArticleRules = (id, revision) =>
  request.get(`/articles/${encodeURIComponent(id)}/rules`, { params: revision ? { revision } : {} })

/** 文章下的建议 */
export const getArticleChanges = id => request.get(`/articles/${encodeURIComponent(id)}/changes`)

/** 同类知识：原版加权算法（8×同二级 + 4×同业务领域 + 2×同一级），服务端排序取前 N */
export const listRelated = (articleId, limit = 4) => request.get(`/articles/${encodeURIComponent(articleId)}/related`, { params: { limit } })
