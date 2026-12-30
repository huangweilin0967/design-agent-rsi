'use strict'
/** MySQL 连接池（mysql2/promise）+ 小工具 */
const mysql = require('mysql2/promise')
const config = require('../config')

const pool = mysql.createPool({ ...config.db, multipleStatements: true })   // 启动迁移执行多语句 schema.sql

/** 执行查询，返回 [rows] */
async function q(sql, params = []) {
  const [rows] = await pool.query(sql, params)
  return rows
}

/** 执行写操作，返回 { affectedRows, insertId } */
async function exec(sql, params = []) {
  const [res] = await pool.query(sql, params)
  return { affectedRows: res.affectedRows, insertId: res.insertId }
}

/** JSON 列解析（mysql2 对 JSON 列可能返回字符串或对象，统一处理） */
function parseJson(v) {
  if (v === null || v === undefined) return null
  if (typeof v === 'object') return v
  if (typeof v === 'string') {
    if (v === '' ) return null
    try { return JSON.parse(v) } catch { return null }
  }
  return v
}

module.exports = { pool, q, exec, parseJson }
