<script setup>
import { useRoute } from 'vue-router'

/**
 * 原版顶栏 top8：白色半透明 + 毛玻璃，68px，sticky。
 * 导航项与原版 menu8 对应（V2 以 规则/建议/导入 替代原版的运营/质量）。
 */
const route = useRoute()
/** 原版导航只有 3 个 tab：首页 / 知识库 / 我的贡献 */
/** 原版导航 3 个 tab；hidden 的用 v-show 隐藏（保留路由与 DOM，随时恢复） */
const menu = [
  { name: '首页', path: '/home', exact: true, hidden: true },
  { name: '知识库', path: '/articles' },
  { name: '我的贡献', path: '/mine', hidden: true }
]
const isActive = m =>
  m.exact ? route.path === '/' : route.path.startsWith(m.path)
</script>

<template>
  <header class="top8">
    <div class="container8">
      <!-- 原版 brand8：两片蓝色折纸 logo（35x35） -->
      <router-link to="/" class="logo8">
        <svg viewBox="0 0 40 40" width="35" height="35" aria-hidden="true">
          <path fill="#0a59f7" d="M2 6Q2 4 4 5L16 11Q19 12 19 16V36L5 29Q2 28 2 25Z"/>
          <path fill="#71afff" d="M21 15Q21 10 25 8L35 2Q37 1 37 4V21L21 30Z"/>
          <path fill="#0a59f7" d="M21 24Q21 20 25 18L38 11V25Q38 28 35 29L21 36Z"/>
        </svg>
        <span>UX Knowledge</span>
      </router-link>
      <nav>
        <router-link v-for="m in menu" :key="m.path" v-show="!m.hidden" :to="m.path"
          class="nav-btn" :class="{ active8: isActive(m) }">{{ m.name }}</router-link>
      </nav>
      <div class="sp"></div>
      <div v-show="false" class="bell8" title="通知">  <!-- 暂时隐藏 -->
        <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>
        <i></i>
      </div>
      <div class="profile8"><span class="user8">UX</span></div>
    </div>
  </header>
</template>

<style scoped>
/* 原版 top8 nav button 是 <button>；这里用 router-link，补齐等价样式映射 */
.nav-btn {
  color: #46546b; height: 100%; position: relative; gap: 5px;
  font-weight: 500; font-size: 15px; white-space: nowrap;
  display: inline-flex; align-items: center; cursor: pointer;
}
.nav-btn:hover { color: var(--b) }
.nav-btn.active8 { font-weight: 700; color: #25334c }
.nav-btn.active8:after {
  content: ""; background: var(--b); height: 3px; position: absolute;
  bottom: 0; left: 3px; right: 3px; border-radius: 4px;
}
</style>
