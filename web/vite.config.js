import { defineConfig, loadEnv } from 'vite'
import vue from '@vitejs/plugin-vue'

/**
 * 部署路径（前端被托管的子路径）：
 *  - 内网：http://域名/designAssets/ux-knowledge/  → index.html 里引用为 /designAssets/ux-knowledge/assets/xxx.js
 *  - 由 VITE_BASE 注入（.env 或命令行），默认 '/designAssets/ux-knowledge/'；本地根路径部署时 VITE_BASE=/ 即可
 *  - Vite 约定 base 以 / 开头并以 / 结尾
 * 后端访问走路径前缀 /ux-knowledge-server/（硬约束 15），由 VITE_API_PREFIX 注入，默认 = 服务名。
 */
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')   // '' 前缀 = 同时读取 VITE_* 与非 VITE_ 变量
  const rawBase = env.VITE_BASE || '/designAssets/ux-knowledge/'
  const base = rawBase.startsWith('/') ? rawBase : `/${rawBase}`
  const normalizedBase = base.endsWith('/') ? base : `${base}/`
  const apiPrefix = env.VITE_API_PREFIX || 'ux-knowledge-server'

  return {
    base: normalizedBase,
    plugins: [vue()],
    server: {
      port: 5175,
      strictPort: true,
      proxy: {
        // 等价于内网 nginx：location /<前缀>/ { proxy_pass http://127.0.0.1:5190/; }
        // 把 /<前缀>/xxx 转到后端并剥掉前缀
        [`/${apiPrefix}`]: {
          target: 'http://127.0.0.1:5190',
          changeOrigin: false,
          rewrite: path => path.replace(new RegExp(`^/${apiPrefix}`), '')
        }
      }
    },
    build: { chunkSizeWarningLimit: 2048 }
  }
})
