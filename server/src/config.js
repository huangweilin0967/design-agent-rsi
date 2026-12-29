'use strict'
/**
 * 配置：全部走环境变量，DB_* 命名与内网部署（deploy.env 自动透传）对齐。
 * 本地 docker MySQL：docker run -e MYSQL_ROOT_PASSWORD=... mysql:5.7
 */
const required = (name, def) => {
  const v = process.env[name]
  if (v === undefined || v === '') {
    if (def !== undefined) return def
    throw new Error(`缺少环境变量 ${name}`)
  }
  return v
}

module.exports = {
  port: Number(process.env.PORT || 5190),
  host: process.env.HOST || '0.0.0.0',
  db: {
    host: required('DB_HOST', '127.0.0.1'),
    port: Number(required('DB_PORT', 3306)),
    database: required('DB_NAME', 'ux_knowledge'),
    user: required('DB_USER', 'root'),
    password: process.env.DB_PASSWORD || '',
    connectionLimit: 10,
    charset: 'utf8mb4_unicode_ci',
    // 5.7 auth：本地容器默认 mysql_native_password；如遇 caching_sha2 按需放宽
    dateStrings: false,
    supportBigNumbers: true
  }
}
