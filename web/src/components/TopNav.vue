<script setup>
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import Icon from './Icon.vue'
import { role, isReviewer, ROLES_LIST, setRole, toggleRole } from '../stores/role'

/**
 * 原版顶栏 top8：白色半透明 + 毛玻璃，68px，sticky。
 * - 导航 tab（原版 menu8）：设计师 3 个 —— 首页 / 知识库 / 我的贡献；
 *   专家 5 个 —— 多出「知识运营」「质量评估」（原版：Object.keys(menu8).slice(0, reviewer()?5:3)）
 * - 右上角头像下拉（原版 roleMenu）：切换身份 设计师 / 专家
 */
const route = useRoute()
const router = useRouter()

/** 顺序即原版 menu8 的顺序；reviewerOnly 的 tab 只在专家身份显示 */
const menu = [
  { name: '首页', path: '/home', exact: true },
  { name: '知识库', path: '/articles' },
  { name: '我的贡献', path: '/mine' },
  { name: '知识运营', path: '/ops', reviewerOnly: true },
  { name: '质量评估', path: '/quality', reviewerOnly: true }
]
const visibleMenu = computed(() => menu.filter(m => !m.reviewerOnly || isReviewer.value))
const isActive = m => (m.exact ? route.path === m.path : route.path.startsWith(m.path))

/** 头像下拉：点击头像切换；点外部 / Esc 关闭（原版 case 'roles' 只切 hidden，这里补上外点关闭） */
const menuOpen = ref(false)
const roleEl = ref(null)
const onOutside = e => { if (menuOpen.value && roleEl.value && !roleEl.value.contains(e.target)) menuOpen.value = false }
const onKey = e => { if (e.key === 'Escape' && menuOpen.value) menuOpen.value = false }
onMounted(() => { document.addEventListener('mousedown', onOutside); document.addEventListener('keydown', onKey) })
onBeforeUnmount(() => { document.removeEventListener('mousedown', onOutside); document.removeEventListener('keydown', onKey) })

/** 原版头像字母：设计师 UX，专家 EX */
const avatarText = computed(() => (isReviewer.value ? 'EX' : 'UX'))
const ROLE_ICONS = ['pen-line', 'shield-check']   // 原版 rIcons
/** 切换身份：切到「专家」时默认进入知识运营（原版专家工作台首页）；切回设计师不动当前页 */
const pick = i => {
  const changed = setRole(i)
  menuOpen.value = false
  if (changed && i === 1) router.push('/ops')
}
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
        <router-link v-for="m in visibleMenu" :key="m.path" :to="m.path"
          class="nav-btn" :class="{ active8: isActive(m) }">{{ m.name }}</router-link>
      </nav>

      <div class="sp"></div>
      <div v-show="false" class="bell8" title="通知">  <!-- 暂时隐藏 -->
        <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/></svg>
        <i></i>
      </div>

      <!-- 原版 roleMenu：头像 + 身份名 + 下拉箭头；下拉只保留「切换身份」两项 -->
      <div class="role" ref="roleEl">
        <button type="button" class="profile8" :aria-expanded="menuOpen" aria-haspopup="menu"
          title="个人菜单与角色切换" @click="menuOpen = !menuOpen">
          <span class="user8">{{ avatarText }}</span>
          <span>{{ role }}</span>
          <Icon name="chevron-down" :size="14" />
        </button>
        <div class="menu" role="menu" v-show="menuOpen">
          <div class="small">切换演示身份</div>
          <button v-for="(name, i) in ROLES_LIST" :key="name" type="button" class="item" role="menuitemradio"
            :aria-checked="role === name" @click="pick(i)">
            <Icon :name="ROLE_ICONS[i]" :size="17" />
            <div class="sp">{{ name }}</div>
            <Icon v-if="role === name" name="check" :size="17" />
          </button>
        </div>
      </div>
    </div>
  </header>
</template>

<style scoped>
/* 原版 top8 nav button 是 <button>；这里用 router-link，补齐等价样式映射 */
.nav-btn {
  color: #46546b; height: 100%; position: relative; gap: 5px;
  font-weight: 500; font-size: 15px; white-space: nowrap;
  display: inline-flex; align-items: center; cursor: pointer; text-decoration: none;
}
.nav-btn:hover { color: var(--b) }
.nav-btn.active8 { font-weight: 700; color: #25334c }
.nav-btn.active8:after {
  content: ""; background: var(--b); height: 3px; position: absolute;
  bottom: 0; left: 3px; right: 3px; border-radius: 4px;
}
/* 原版 profile8 是 <button class="profile8">：去掉浏览器默认按钮样式 */
.profile8 { background: none; border: 0; padding: 0; cursor: pointer; color: inherit; font: inherit }
.profile8 .i { color: #526581 }
</style>
