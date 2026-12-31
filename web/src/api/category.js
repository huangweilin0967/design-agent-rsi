import request from './request'

/** 知识目录树（含文章数） */
export const getCategoryTree = () => request.get('/category')

// 以下管理操作均返回 { ok, tree } —— 操作后的最新目录，前端直接替换即可
export const addCategory = name => request.post('/category', { name })
export const renameCategory = (id, name) => request.patch(`/category/${id}`, { name })
export const deleteCategory = id => request.delete(`/category/${id}`)
export const addSubcategory = (categoryId, name) => request.post(`/category/${categoryId}/sub`, { name })
export const renameSubcategory = (subId, name) => request.patch(`/category/sub/${subId}`, { name })
export const deleteSubcategory = subId => request.delete(`/category/sub/${subId}`)
export const moveCategory = (id, dir) => request.post(`/category/cat/${id}/move`, { dir })
export const moveSubcategory = (id, dir) => request.post(`/category/sub/${id}/move`, { dir })
