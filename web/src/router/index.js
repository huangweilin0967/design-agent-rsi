import { createRouter, createWebHashHistory } from 'vue-router'
/**
 * hash 路由（#/articles/…）：纯静态文件托管即可，任意子路径下深链接刷新不需要服务器 SPA 回退；
 * 部署到 /designAssets/ux-knowledge/ 这类子目录时无需 nginx try_files。
 */

const routes = [
  // 顶栏「首页」tab 已隐藏 → 根路径直接进知识库；原首页保留在 /home（路由与页面都在，随时恢复）
  { path: '/', redirect: '/articles' },
  { path: '/home', name: 'dashboard', component: () => import('../views/DashboardView.vue'), meta: { title: '首页' } },
  { path: '/articles', name: 'articles', component: () => import('../views/ArticleListView.vue'), meta: { title: '知识库' } },
  { path: '/articles/:id', name: 'article-detail', component: () => import('../views/ArticleDetailView.vue'), meta: { title: '文章详情' }, props: true },
  { path: '/rules', name: 'rules', component: () => import('../views/RuleListView.vue'), meta: { title: '规则' } },
  { path: '/rules/:id', name: 'rule-detail', component: () => import('../views/RuleDetailView.vue'), meta: { title: '规则详情' }, props: true },
  { path: '/changes', name: 'changes', component: () => import('../views/ChangeListView.vue'), meta: { title: '变更建议' } },
  { path: '/changes/:id', name: 'change-detail', component: () => import('../views/ChangeDetailView.vue'), meta: { title: '建议详情' }, props: true },
  { path: '/import', name: 'import', component: () => import('../views/ImportView.vue'), meta: { title: '导入知识' } },
  { path: '/mine', name: 'mine', component: () => import('../views/MineView.vue'), meta: { title: '我的贡献' } },
  // 专家身份才显示的 tab（顶栏按角色过滤）；页面内容后续按原版实现，先用占位视图保证可进入
  { path: '/ops', name: 'ops', component: () => import('../views/PlaceholderView.vue'), meta: { title: '知识运营' } },
  { path: '/quality', name: 'quality', component: () => import('../views/PlaceholderView.vue'), meta: { title: '质量评估' } },
  { path: '/:pathMatch(.*)*', redirect: '/articles' }
]

const router = createRouter({ history: createWebHashHistory(), routes })

router.afterEach(to => {
  document.title = `${to.meta.title || 'UX Knowledge'} · 设计知识库`
})

export default router
