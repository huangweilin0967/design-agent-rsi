import axios from 'axios'

/**
 * axios 统一实例
 * - baseURL = /<API 前缀>/api/v1（硬约束 15：前端访问后端统一走路径前缀，内网 nginx 一条剥前缀路由）
 *   · 前缀由 Vite 构建变量 VITE_API_PREFIX 注入（默认 'ux-knowledge-server'，与 bundle.env 的 API_PREFIX 一致）
 *   · 开发期 Vite 代理把 /<前缀>/api 转到 5190 并剥掉前缀，模拟内网 nginx 行为
 *   · 禁写死后端绝对地址（http://IP:PORT）；域名/网关访问必须带前缀
 * - 响应拦截：直接返回 data；错误归一化为 Error(message)，页面 catch 后展示
 */
const API_PREFIX = (import.meta.env.VITE_API_PREFIX ?? 'ux-knowledge-server').replace(/^\/+|\/+$/g, '')
const request = axios.create({
  baseURL: `/${API_PREFIX}/api/v1`,
  timeout: 30000,
  headers: { 'Content-Type': 'application/json' }
})

request.interceptors.response.use(
  res => res.data,
  err => {
    const data = err.response && err.response.data
    let msg = err.message
    if (data && data.error && data.error.message) msg = data.error.message
    else if (err.code === 'ECONNREFUSED') msg = '后端服务未启动或网关未转发 /' + API_PREFIX + '/ 前缀'
    return Promise.reject(new Error(msg))
  }
)

export default request
