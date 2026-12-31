'use strict'
/**
 * 分类目录（知识库左侧目录树）—— 专家可编辑，持久化到 kb_category / kb_subcategory。
 *
 * 设计：
 *  - 首次调用自动用 INITIAL 种子建表数据（原版 classes 的 5 个一级 + 全部二级），之后不再覆盖
 *  - 目录是分类的「事实来源」：即使某分类下没有文章也显示（count=0），与原版一致
 *  - 重命名/删除二级时同步更新 kb_article.subcategory（原版：for(const k of docs) if(k.sub===old) k.sub=name）
 *  - 删除保护：一级下还有二级 → 不能删；二级下还有文章 → 不能删
 *  - 排序：rank 字段，同级内上下移动
 */
const { q, exec, pool } = require('../db/pool')

/** 原版 classes 完整清单（初始数据） */
const INITIAL = [
  { name: '用户研究与评测', icon: 'users',     subs: ['用户画像', '用户旅程', '需求与痛点', '可用性评测', '研究方法'] },
  { name: '设计规范',       icon: 'ruler',     subs: ['基础设计规范', '图标与插画规范', '组件规范', '交互模式与行为', '布局与适配规范', '图表与数据可视化', '动效规范', '内容设计规范', '拓扑规范', '视觉表达规范'] },
  { name: '设计架构',       icon: 'network',   subs: ['体验策略', '信息架构', '页面框架', '典型页面', '场景模式', '体验分级'] },
  { name: '业务知识',       icon: 'database',  subs: ['业务对象', '指标口径', '业务流程', '业务约束'] },
  { name: '设计方法与实践', icon: 'git-branch', subs: ['设计方法', 'AI 协作方法', '设计还原', '设计验证', '问题与解决方案'] }
]
const NAME_RE = /[<>&"']/
/** q() 返回行数组；取首行（无则 undefined） */
const one = rows => (rows && rows[0]) || undefined

/** 种子：表为空时写入初始数据（幂等） */
async function seedIfEmpty() {
  const { n } = one(await q('SELECT COUNT(*) n FROM kb_category'))
  if (n) return false
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()
    for (let i = 0; i < INITIAL.length; i++) {
      const c = INITIAL[i]
      const [r] = await conn.query('INSERT INTO kb_category (name, icon, rank) VALUES (?, ?, ?)', [c.name, c.icon, i])
      for (let j = 0; j < c.subs.length; j++)
        await conn.query('INSERT INTO kb_subcategory (category_id, name, rank) VALUES (?, ?, ?)', [r.insertId, c.subs[j], j])
    }
    await conn.commit()
    return true
  } catch (e) { await conn.rollback(); throw e } finally { conn.release() }
}

/** 目录树（含每个二级的文章数）；供前端目录与 taxonomy 接口 */
async function tree() {
  await seedIfEmpty()
  const cats = await q('SELECT id, name, icon, rank FROM kb_category ORDER BY rank, id')
  const subs = await q('SELECT id, category_id, name, rank FROM kb_subcategory ORDER BY rank, id')
  const byCat = new Map()
  for (const s of subs) { if (!byCat.has(s.category_id)) byCat.set(s.category_id, []); byCat.get(s.category_id).push(s) }
  return cats.map(c => ({
    id: c.id, name: c.name, icon: c.icon, count: 0,
    subcategories: (byCat.get(c.id) || []).map(s => ({ id: s.id, name: s.name, count: s.count }))
  }))
}

/** 一级计数 = 该分类下全部文章（含没有二级的） */
async function treeWithCounts() {
  const list = await tree()
  const rows = await q(`SELECT a.category, a.subcategory, COUNT(*) n FROM kb_article a
     JOIN (SELECT id, MAX(revision) AS r FROM kb_article GROUP BY id) m ON a.id = m.id AND a.revision = m.r GROUP BY a.category, a.subcategory`)
  const totalByCat = new Map(), bySub = new Map()
  for (const r of rows) {
    totalByCat.set(r.category, (totalByCat.get(r.category) || 0) + r.n)
    if (r.subcategory) bySub.set(r.category + '\u0000' + r.subcategory, (bySub.get(r.category + '\u0000' + r.subcategory) || 0) + r.n)
  }
  for (const c of list) {
    c.count = totalByCat.get(c.name) || 0
    for (const s of c.subcategories) s.count = bySub.get(c.name + '\u0000' + s.name) || 0
  }
  return list
}

// ---------------- 校验 ----------------
async function assertUniqueName(name, { isCategory = false, excludeId = null } = {}) {   // 参数整体默认 {}：调用方不传时不能解构 undefined
  if (!name) return '请输入名称'
  if (NAME_RE.test(name)) return '请使用文字、数字或常用标点'
  if (name.length > 24) return '名称不能超过 24 个字'
  const { n } = one(await q(isCategory
    ? 'SELECT COUNT(*) n FROM kb_category WHERE id <> ? AND name = ?'
    : 'SELECT COUNT(*) n FROM kb_subcategory WHERE id <> ? AND name = ?', [excludeId || -1, name]))
  if (n) return '名称已存在'
  return null
}

// ---------------- 操作 ----------------
async function addCategory(name) {
  const err = await assertUniqueName(name, { isCategory: true })
  if (err) return { error: err }
  const { mx } = one(await q('SELECT COALESCE(MAX(rank), -1) mx FROM kb_category'))
  const r = await exec('INSERT INTO kb_category (name, icon, rank) VALUES (?, ?, ?)', [name, 'folder-open', mx + 1])
  return { id: r.insertId, name, icon: 'folder-open', subcategories: [], count: 0 }
}

async function renameCategory(id, name) {
  const c = one(await q('SELECT * FROM kb_category WHERE id = ?', [id]))
  if (!c) return { error: 'NOT_FOUND' }
  const err = await assertUniqueName(name, { isCategory: true, excludeId: id })
  if (err) return { error: err }
  if (name === c.name) return { ok: true }
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()
    await conn.query('UPDATE kb_category SET name = ? WHERE id = ?', [name, id])
    await conn.query('UPDATE kb_article SET category = ? WHERE category = ?', [name, c.name])   // 同步文章
    await conn.commit(); return { ok: true }
  } catch (e) { await conn.rollback(); throw e } finally { conn.release() }
}

async function deleteCategory(id) {
  const { n: subs } = one(await q('SELECT COUNT(*) n FROM kb_subcategory WHERE category_id = ?', [id]))
  if (subs) return { error: '请先移除子目录' }
  const r = await exec('DELETE FROM kb_category WHERE id = ?', [id])
  return r.affectedRows ? { ok: true } : { error: 'NOT_FOUND' }
}

async function addSubcategory(categoryId, name) {
  const c = one(await q('SELECT * FROM kb_category WHERE id = ?', [categoryId]))
  if (!c) return { error: 'NOT_FOUND' }
  const err = await assertUniqueName(name)
  if (err) return { error: err }
  const { mx } = one(await q('SELECT COALESCE(MAX(rank), -1) mx FROM kb_subcategory WHERE category_id = ?', [categoryId]))
  const r = await exec('INSERT INTO kb_subcategory (category_id, name, rank) VALUES (?, ?, ?)', [categoryId, name, mx + 1])
  return { id: r.insertId, name, count: 0 }
}

async function renameSubcategory(id, name) {
  const s = one(await q('SELECT s.*, c.name AS category FROM kb_subcategory s JOIN kb_category c ON c.id = s.category_id WHERE s.id = ?', [id]))
  if (!s) return { error: 'NOT_FOUND' }
  const err = await assertUniqueName(name, { excludeId: id })
  if (err) return { error: err }
  if (name === s.name) return { ok: true }
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()
    await conn.query('UPDATE kb_subcategory SET name = ? WHERE id = ?', [name, id])
    // 同步该分类下文章的二级名（原版行为）
    await conn.query('UPDATE kb_article SET subcategory = ? WHERE category = ? AND subcategory = ?', [name, s.category, s.name])
    await conn.commit(); return { ok: true }
  } catch (e) { await conn.rollback(); throw e } finally { conn.release() }
}

async function deleteSubcategory(id) {
  const s = one(await q('SELECT s.*, c.name AS category FROM kb_subcategory s JOIN kb_category c ON c.id = s.category_id WHERE s.id = ?', [id]))
  if (!s) return { error: 'NOT_FOUND' }
  const { n } = one(await q('SELECT COUNT(*) n FROM kb_article WHERE category = ? AND subcategory = ?', [s.category, s.name]))
  if (n) return { error: '该分类仍有关联知识，无法删除' }
  await exec('DELETE FROM kb_subcategory WHERE id = ?', [id])
  return { ok: true }
}

/** 排序：同级内上移/下移。kind: category | subcategory */
async function move(kind, id, dir) {
  const table = kind === 'category' ? 'kb_category' : 'kb_subcategory'
  const cur = one(await q(`SELECT * FROM ${table} WHERE id = ?`, [id]))
  if (!cur) return { error: 'NOT_FOUND' }
  const scope = kind === 'category' ? '' : 'WHERE category_id = ?'
  const scopeParams = kind === 'category' ? [] : [cur.category_id]
  const siblings = await q(`SELECT id, rank FROM ${table} ${scope} ORDER BY rank, id`, scopeParams)
  const pos = siblings.findIndex(x => x.id === id)
  const target = dir === 'up' ? pos - 1 : pos + 1
  if (target < 0 || target >= siblings.length) return { ok: true, moved: false }
  const other = siblings[target]
  const conn = await pool.getConnection()
  try {
    await conn.beginTransaction()
    // 交换 rank；rank 相同（历史数据）则按位置重排整个同级列表
    await conn.query(`UPDATE ${table} SET rank = ? WHERE id = ?`, [other.rank, cur.id])
    await conn.query(`UPDATE ${table} SET rank = ? WHERE id = ?`, [cur.rank, other.id])
    if (cur.rank === other.rank) {
      for (let i = 0; i < siblings.length; i++) await conn.query(`UPDATE ${table} SET rank = ? WHERE id = ?`, [i, siblings[i].id])
      const swapped = siblings.slice(); [swapped[pos], swapped[target]] = [swapped[target], swapped[pos]]
      for (let i = 0; i < swapped.length; i++) await conn.query(`UPDATE ${table} SET rank = ? WHERE id = ?`, [i, swapped[i].id])
    }
    await conn.commit(); return { ok: true, moved: true }
  } catch (e) { await conn.rollback(); throw e } finally { conn.release() }
}

module.exports = {
  INITIAL, seedIfEmpty, tree: treeWithCounts,
  addCategory, renameCategory, deleteCategory,
  addSubcategory, renameSubcategory, deleteSubcategory, move
}
