<script setup>
import { ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { getStats, getTaxonomy } from '../api/misc'
import { listArticles } from '../api/articles'

const router = useRouter()
const stats = ref(null)
const latest = ref([])
const error = ref('')
const q = ref('')

const HOT = ['加载动画', '晶圆图', '颜色', '插画', '筛选']
const TILE_COLORS = ['#e9f3ff', '#fff0e7', '#eeefff', '#fff6da']
const TILE_DESC = ['规则与视觉表达', '方法与验证', '框架与信息架构', '口径与研究']

/** 原版 4 磁贴（t80–t83）：前 3 个主分类 + 其余合并「业务与用研」 */
const tiles = ref([])
function buildTiles(cats) {
  if (!cats.length) return []
  const first3 = cats.slice(0, 3).map(c => ({ name: c.name, count: c.count }))
  const rest = cats.slice(3)
  const fourth = rest.length
    ? { name: '业务与用研', count: rest.reduce((s, c) => s + c.count, 0) }
    : null
  return fourth ? [...first3, fourth] : first3
}

onMounted(async () => {
  try {
    const [s, t, a] = await Promise.all([getStats(), getTaxonomy(), listArticles({ page_size: 5 })])
    stats.value = s
    tiles.value = buildTiles(t.categories)
    latest.value = a.items
  } catch (e) { error.value = e.message }
})

const search = () => {
  const kw = q.value.trim()
  router.push(kw ? `/articles?q=${encodeURIComponent(kw)}` : '/articles')
}
const openTile = name => {
  router.push(name === '业务与用研' ? '/articles' : `/articles?category=${encodeURIComponent(name)}`)
}
const dateOf = iso => String(iso || '').slice(0, 10)
const totalOf = obj => Object.values(obj || {}).reduce((a, b) => a + b, 0)
</script>

<template>
  <div>
    <!-- Hero：浅蓝底 + 背景图（原版 hero8） -->
    <section class="hero8">
      <h1>探索 UX 设计知识</h1>
      <div class="heroSearch8">
        <div class="finder8">
          <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
          <input id="ask8" v-model="q" placeholder="搜索知识文章、设计规则…" @keydown.enter="search">
          <kbd>⌘K</kbd>
          <button class="action" @click="search">搜索</button>
        </div>
      </div>
      <div class="hot8">
        <span>热门：</span>
        <button v-for="h in HOT" :key="h" @click="router.push(`/articles?q=${encodeURIComponent(h)}`)">{{ h }}</button>
      </div>
    </section>

    <p v-if="error" class="empty">{{ error }}</p>

    <div v-else class="container8">
      <!-- 分类磁贴（原版 tiles8：渐变底 + 插画 obj8） -->
      <div class="tiles8">
        <button v-for="(t, i) in tiles" :key="t.name" class="tile8" :class="`t8${i}`" @click="openTile(t.name)">
          <strong>{{ t.name }}</strong>
          <span>{{ t.count }} 篇 · {{ TILE_DESC[i] }}</span>
          <div class="obj8"></div>
        </button>
      </div>

      <!-- 探索区两栏（原版 explore8） -->
      <div class="explore8">
        <div class="explore-left">
          <div class="section8 space">
            <div class="tabs8"><span class="active8">最新发布</span></div>
            <router-link to="/articles" class="link">查看全部 →</router-link>
          </div>
          <button v-for="(a, i) in latest" :key="a.id" class="entry8" @click="router.push(`/articles/${a.id}`)">
            <div class="cover8 obj8" :style="{ '--tile': TILE_COLORS[i % 4] }"></div>
            <div class="sp">
              <h3>{{ a.title }}</h3>
              <p>{{ a.overview }}</p>
              <div class="by8">
                <span>{{ a.category }}</span><i></i>
                <span v-if="a.subcategory">{{ a.subcategory }}</span><i v-if="a.subcategory"></i>
                {{ a.rule_ids.length }} 条规则 · {{ dateOf(a.updated_at) }}
              </div>
            </div>
          </button>
          <div v-if="!latest.length" class="empty">暂无文章。点顶栏「知识库」→ 标题右侧「导入知识」导入 JSONL</div>
        </div>

        <!-- 右侧卡片（原版 right8：步骤时间线 + 规模） -->
        <aside class="right8">
          <h2>⚡ 快速上手</h2>
          <div class="steps8">
            <button class="step8" @click="router.push('/import')"><small>01</small><b>导入 JSONL 提取数据</b></button>
            <button class="step8" @click="router.push('/articles')"><small>02</small><b>浏览知识文章与证据</b></button>
            <button class="step8" @click="router.push('/rules')"><small>03</small><b>查看规则与用例四态</b></button>
            <button class="step8" @click="router.push('/changes')"><small>04</small><b>跟踪变更建议</b></button>
          </div>
          <div class="recent8" v-if="stats">
            <h2>知识规模</h2>
            <div class="stats-mini">
              <div class="stat-row"><span>文章</span><b>{{ totalOf(stats.articles) }}</b></div>
              <div class="stat-row"><span>规则</span><b>{{ totalOf(stats.rules) }}</b></div>
              <div class="stat-row"><span>变更建议</span><b>{{ totalOf(stats.changes) }}</b></div>
              <div class="stat-row"><span>用例</span><b>{{ totalOf(stats.checks) }}</b></div>
            </div>
          </div>
        </aside>
      </div>

      <footer class="foot8 space container8">
        <span>UX Knowledge · 设计知识库 V2</span>
        <span>数据来源：AI 对话提取 · schema 2.0</span>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.explore-left { min-width: 0 }
.stats-mini { display: grid; gap: 10px }
.stat-row { display: flex; justify-content: space-between; align-items: baseline; font-size: 13px; color: #596982 }
.stat-row b { font: 600 18px/1.2 Arial; color: var(--ink); font-variant-numeric: tabular-nums }
</style>
