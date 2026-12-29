import request from './request'

/** 建议列表：{ status, action, article_id, q, page, page_size } */
export const listChanges = params => request.get('/changes', { params })

/** 建议详情 */
export const getChange = id => request.get(`/changes/${encodeURIComponent(id)}`)
