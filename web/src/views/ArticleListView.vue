<script setup>
import { ref, reactive, computed, watch, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { listArticles } from '../api/articles'
import { getTaxonomy, getFacets } from '../api/misc'
import StatusBadge from '../components/StatusBadge.vue'
import ScopeTag from '../components/ScopeTag.vue'
import Pagination from '../components/Pagination.vue'
import EmptyState from '../components/EmptyState.vue'
import Icon from '../components/Icon.vue'

const router = useRouter()
const route = useRoute()

const rows = ref([])
const total = ref(0)
const loading = ref(false)
const error = ref('')
const page = ref(1)
const pageSize = 20

/** 原版目录树固定顺序与图标（classes 数组顺序，不按字母） */
const TREE_ORDER = [
  { name: '用户研究与评测', icon: 'users' },
  { name: '设计规范', icon: 'ruler' },
  { name: '设计架构', icon: 'network' },
  { name: '业务知识', icon: 'database' },
  { name: '设计方法与实践', icon: 'git-branch' }
]
/** 分类树（/taxonomy 动态，按原版固定顺序排列）；展开态本地维护 */
const cats = ref([])
const orderedCats = computed(() => {
  const byName = new Map(cats.value.map(c => [c.name, c]))
  return TREE_ORDER.map(t => ({ ...(byName.get(t.name) || { name: t.name, count: 0, subcategories: [] }), icon: t.icon }))
})
const expanded = reactive({})
const totalCat = computed(() => cats.value.reduce((s, c) => s + c.count, 0))

/** tabs：0 已发布 / 1 我的收藏 */
const tab = ref(0)

/** 筛选：q 搜索 / cat 主分类 / sub 细分 / status 状态 / 来源(前端暂无字段) */
/** 暂时隐藏项（v-show，保留 DOM 与逻辑，随时恢复）：我的收藏 / 维护团队列 */
const HIDE = true
const facets = ref({ domains: [], owner_teams: [], evidence_kinds: [] })
/** 原版筛选条字段：搜索 / 业务领域 / 资料来源 / 排序 / 视图；更多筛选（分类/细分/状态） */
const f = reactive({ q: '', category: '', subcategory: '', status: '', domain: '', evidence_kind: '', owner_team: '' })
const order = ref('recent')
const view = ref('list')
const moreOpen = ref(false)
const ORDERS = [{ v: 'recent', t: '最近更新' }, { v: 'name', t: '名称排序' }, { v: 'rules', t: '关联技能最多' }]

const initFromQuery = () => {
  const q0 = route.query
  f.q = String(q0.q || ''); f.category = String(q0.category || '')
  f.subcategory = String(q0.subcategory || ''); f.status = String(q0.status || '')
  f.domain = String(q0.domain || ''); f.evidence_kind = String(q0.evidence_kind || ''); f.owner_team = String(q0.owner_team || '')
  order.value = String(q0.order || 'recent'); view.value = String(q0.view || 'list')
  moreOpen.value = q0.more === '1'
  page.value = Number(q0.page) || 1
  tab.value = Number(q0.tab) || 0
  if (f.category) expanded[f.category] = true
}

async function load() {
  loading.value = true
  error.value = ''
  try {
    const clean = Object.fromEntries(Object.entries(f).filter(([, v]) => v !== ''))
    const d = await listArticles({ ...clean, order: order.value, page: page.value, page_size: pageSize })
    rows.value = d.items
    total.value = d.total
  } catch (e) { error.value = e.message }
  finally { loading.value = false }
}
function syncAndLoad() {
  const clean = Object.fromEntries(Object.entries(f).filter(([, v]) => v !== ''))
  router.replace({ query: { ...clean, ...(order.value !== 'recent' ? { order: order.value } : {}), ...(view.value === 'grid' ? { view: 'grid' } : {}),
    ...(moreOpen.value ? { more: '1' } : {}), ...(page.value > 1 ? { page: page.value } : {}), ...(tab.value ? { tab: tab.value } : {}) } })
  load()
}
const submit = () => { if (page.value === 1) syncAndLoad(); else page.value = 1 }

/** 目录树交互 */
const pickAll = () => { f.category = ''; f.subcategory = ''; submit() }
/** 业务领域 chip（原版 select62）：再点一次取消 */
const pickDomain = d => { f.domain = f.domain === d ? '' : d; submit() }
const toggle = name => { expanded[name] = !expanded[name] }
const pickCat = name => {
  f.category = f.category === name ? '' : name
  f.subcategory = ''
  expanded[name] = true
  submit()
}
const pickSub = (name, sub) => {
  f.category = name; f.subcategory = sub; expanded[name] = true; submit()
}
/** 业务领域 chips（来自数据派生：scope.project_id / domain / level） */
const domains = computed(() => {
  const m = new Map()
  for (const a of rows.value) {
    const k = a.scope.project_id || a.scope.domain || a.scope.level
    m.set(k, (m.get(k) || 0) + 1)
  }
  return [...m.entries()].map(([name, n]) => ({ name, n }))
})

/** 目录树/计数与列表同口径（否则数字和内容对不上） */
async function loadTaxonomy() {
  try {
    const [t, fc] = await Promise.all([getTaxonomy(), getFacets()])
    cats.value = t.categories
    facets.value = fc
  } catch {}
}
watch(page, syncAndLoad)
onMounted(async () => {
  initFromQuery()
  await loadTaxonomy()
  load()
})

const dateOf = iso => String(iso || '').slice(0, 10)
const open = a => router.push(`/articles/${a.id}`)
/** typeicon 配色分组（原版 group1~4）：按目录树顺序，其余归第 4 组 */
const catIndex = cat => { const i = TREE_ORDER.findIndex(t => t.name === cat); return i >= 0 && i < 4 ? i + 1 : 4 }
</script>

<template>
  <div>
    <!-- 原版 scope81：标题 + 导入知识 同行，flex 居中，底部分隔线 -->
    <div class="scope81">
      <h1>知识库</h1>
      <button class="btn" @click="$router.push('/import')">
        <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l4.59 4.59A2.4 2.4 0 0 1 21 8.992V20a2 2 0 0 1-2 2z"/><path d="M14 2v5a1 1 0 0 0 1 1h5"/><path d="M9 15h6"/><path d="M12 18v-6"/></svg>
        导入知识
      </button>
    </div>

    <div class="grid8">
      <!-- 左：目录树（原版 directory8） -->
      <aside class="directory8">
        <div class="dirTitle8 space"><b>知识目录</b></div>
        <button class="branch8" :class="{ lit8: !f.category }" @click="pickAll">
          <Icon name="library" /><span class="sp">全部知识</span><small>{{ totalCat }}</small>
        </button>
        <div v-for="c in orderedCats" :key="c.name" class="group81">
          <div class="branchHead81">
            <button class="branch8" :class="{ lit8: f.category === c.name && !f.subcategory }" @click="pickCat(c.name)">
              <Icon :name="c.icon" /><span class="sp">{{ c.name }}</span><small>{{ c.count }}</small>
            </button>
            <button class="fold" :aria-expanded="!!expanded[c.name]" :aria-label="`展开${c.name}`" @click="toggle(c.name)">
              <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>
            </button>
          </div>
          <template v-if="expanded[c.name]">
            <button v-for="s in c.subcategories" :key="s.name" class="leaf8"
              :class="{ lit8: f.subcategory === s.name }" @click="pickSub(c.name, s.name)">
              {{ s.name }} <small>{{ s.count }}</small>
            </button>
          </template>
        </div>
        <hr v-show="!HIDE">
        <button v-show="!HIDE" class="branch8" :class="{ lit8: tab === 1 }" @click="tab = tab === 1 ? 0 : 1; submit()">
          <Icon name="bookmark" /><span class="sp">我的收藏</span>
        </button>
      </aside>

      <!-- 右：列表卡片（原版 lib8 / books） -->
      <section class="card lib8">
        <!-- tabs（原版 ltabs） -->
        <div class="ltabs">
          <button class="ltab" :class="{ active: tab === 0 }" @click="tab = 0; submit()">已发布 <small>{{ totalCat }}</small></button>
          <button v-show="!HIDE" class="ltab" :class="{ active: tab === 1 }" @click="tab = 1; submit()">我的收藏</button>
        </div>

        <!-- ① 业务领域 chips（原版 sector62 / domainRow62：业务线，非知识分类） -->
        <div class="sector62">
          <div class="domainRow62">
            <b>业务领域</b>
            <div class="domainTags62">
              <button class="d62" :class="{ chosen62: !f.domain }" :aria-pressed="!f.domain" @click="f.domain = ''; submit()">全部</button>
              <button v-for="d in facets.domains" :key="d.name" class="d62"
                :class="{ chosen62: f.domain === d.name, common62: d.name === '通用设计' }"
                :aria-pressed="f.domain === d.name" @click="pickDomain(d.name)">{{ d.name }}</button>
            </div>
          </div>
        </div>

        <!-- ② 筛选条（原版 taxFilters）：搜索 / 资料来源 / 更多筛选 / 排序 / 视图 -->
        <div class="filters space wrap">
          <div class="find">
            <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
            <input id="find" v-model="f.q" placeholder="搜索知识、资料或技能" aria-label="搜索知识" @keydown.enter="submit">
            <kbd>⌘ K</kbd>
          </div>
          <select v-model="f.evidence_kind" @change="submit" aria-label="资料来源" class="pick">
            <option value="">全部资料来源</option>
            <option v-for="k in facets.evidence_kinds" :key="k.name" :value="k.name">{{ k.name }}（{{ k.count }}）</option>
          </select>
          <button class="btn" :class="{ lit8: moreOpen }" @click="moreOpen = !moreOpen; submit()">
            <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 21v-7M4 10V3M12 21v-9M12 8V3M20 21v-5M20 12V3M2 14h4M10 8h4M18 16h4"/></svg>
            更多筛选
          </button>
          <span class="sp"></span>
          <select v-model="order" @change="submit" aria-label="排序" class="pick p7order">
            <option v-for="o in ORDERS" :key="o.v" :value="o.v">{{ o.t }}</option>
          </select>
          <div class="tabs">
            <button :class="{ on: view === 'list' }" title="列表视图" aria-label="列表视图" @click="view = 'list'; submit()">
              <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01"/></svg>
            </button>
            <button :class="{ on: view === 'grid' }" title="卡片视图" aria-label="卡片视图" @click="view = 'grid'; submit()">
              <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/></svg>
            </button>
          </div>
        </div>

        <!-- 更多筛选（原版 more61）：分类 / 细分 / 状态 / 维护团队 -->
        <div v-if="moreOpen" class="more61 row wrap space">
          <select v-model="f.category" @change="f.subcategory = ''; submit()" aria-label="知识分类">
            <option value="">全部知识分类</option>
            <option v-for="c in orderedCats" :key="c.name" :value="c.name">{{ c.name }}（{{ c.count }}）</option>
          </select>
          <select v-model="f.subcategory" @change="submit" :disabled="!f.category" aria-label="细分类型">
            <option value="">全部细分类型</option>
            <option v-for="s in (cats.find(c => c.name === f.category)?.subcategories || [])" :key="s.name" :value="s.name">{{ s.name }}（{{ s.count }}）</option>
          </select>
          <select v-model="f.status" @change="submit" aria-label="状态">
            <option value="">全部状态</option>
            <option v-for="s in STATUSES" :key="s" :value="s">{{ s }}</option>
          </select>
          <select v-model="f.owner_team" @change="submit" aria-label="维护团队">
            <option value="">全部维护团队</option>
            <option v-for="t in facets.owner_teams" :key="t.name" :value="t.name">{{ t.name }}（{{ t.count }}）</option>
          </select>
          <span class="mut">共 {{ total }} 条</span>
          <span class="sp"></span>
        </div>

        <p v-if="error" class="empty">{{ error }}</p>
        <div v-else class="results flush">
          <EmptyState v-if="loading || !rows.length" :loading="loading"
            :msg="f.q || f.category ? '没有符合条件的知识' : '暂无知识，点标题右侧「导入知识」导入 JSONL'" />

          <!-- 表头 + 行（原版 tr / entryK：7 列） -->
          <div v-if="rows.length && view === 'list'" class="tr th">
            <span>知识名称</span><span>分类 / 细分类型</span><span>业务领域</span>
            <span v-show="!HIDE">维护团队</span><span>关联技能</span><span>更新日期</span><span></span>
          </div>
          <template v-if="rows.length && view === 'list'">
            <div v-for="a in rows" :key="a.id" class="tr entryK" tabindex="0" @click="open(a)" @keydown.enter="open(a)">
              <span class="row nameK">
                <span class="typeicon" :class="`group${catIndex(a.category)}`" :title="a.category">
                  <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 19.5v-15A2.5 2.5 0 0 1 6.5 2H20v20H6.5a2.5 2.5 0 0 1 0-5H20"/></svg>
                </span>
                <span class="sp">
                  <span class="row titleK"><strong>{{ a.title }}</strong><small>{{ a.version }}</small></span>
                  <span class="subK">{{ a.overview }}</span>
                </span>
              </span>
              <span class="taxCell">{{ a.category }}<small>{{ a.subcategory || '—' }}</small></span>
              <span>{{ a.domain || '—' }}</span>
              <span v-show="!HIDE" class="ell">{{ a.owner_team || '—' }}</span>
              <span>{{ a.rule_ids.length }} 个</span>
              <span>{{ dateOf(a.updated_at) }}</span>
              <span class="row quick8">
                <button class="tool" title="快捷预览" aria-label="快捷预览" @click.stop.prevent="open(a)">
                  <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M2.062 12.348a1 1 0 0 1 0-.696 10.75 10.75 0 0 1 19.876 0 1 1 0 0 1 0 .696 10.75 10.75 0 0 1-19.876 0"/><circle cx="12" cy="12" r="3"/></svg>
                </button>
                <button class="tool" title="收藏（即将支持）" aria-label="收藏" disabled>
                  <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/></svg>
                </button>
              </span>
            </div>
          </template>

          <!-- 卡片视图（原版 libraryGrid / book） -->
          <div v-if="rows.length && view === 'grid'" class="libraryGrid">
            <button v-for="a in rows" :key="a.id" class="card book" @click="open(a)">
              <div class="row wrap tight space"><span class="pill">{{ a.domain || '通用设计' }}</span><span class="mut mono">{{ a.id }}</span></div>
              <strong>{{ a.title }}</strong>
              <div class="descK">{{ a.overview }}</div>
              <div class="small line row wrap space"><span>{{ a.category }}<template v-if="a.subcategory"> / {{ a.subcategory }}</template></span><span>{{ a.rule_ids.length }} 条规则</span></div>
            </button>
          </div>
        </div><!-- /results -->
        <Pagination v-if="rows.length" v-model:page="page" :total="total" :page-size="pageSize" />
      </section>
    </div>
  </div>
</template>

<style scoped>
.scope81 h1 { font-size: 23px; font-weight: 700 }
.grid8 { display: grid; grid-template-columns: 224px minmax(0, 1fr); gap: 30px; align-items: start }
.directory8 { position: sticky; top: 92px; max-height: calc(100vh - 110px); overflow: auto; padding-right: 16px; border-right: 1px solid var(--l) }
.group81 .branch8 { margin-bottom: 0 }
.branchHead81 { display: flex; align-items: center }
.branchHead81 .branch8 { flex: 1; min-width: 0 }
.fold { border: 0; background: none; cursor: pointer; color: #697d99; padding: 6px 6px; border-radius: 8px; display: grid; place-items: center }
.fold:hover { background: #f1f5fb; color: var(--b) }
.fold .i { width: 14px; height: 14px; transition: transform .15s }
.fold[aria-expanded="true"] .i { transform: rotate(90deg) }
.leaf8 small { color: var(--mut); margin-left: 6px }
.ltabs { padding: 0 22px; height: 56px }
.ltab small { font: 500 12px Arial; color: #75849a; background: #f1f4f8; padding: 3px 6px; border-radius: 6px; margin-left: 6px }
.ltab.active small { color: var(--b); background: #edf4ff }
.filters { padding: 17px 21px 13px }
.find { display: flex; align-items: center; gap: 7px; border: 1px solid #dfe5ef; background: #fff; height: 35px; border-radius: 8px; padding: 0 9px 0 11px; flex: 1 1 240px; max-width: 360px }
.find .i { width: 15px; height: 15px; color: #8593a8 }
.find input { border: 0; outline: 0; flex: 1; font-size: 13px; color: #233249; padding: 0; background: none; min-width: 0 }
.filters select { font-size: 13px; color: #384966; min-height: 35px; border-radius: 8px; border: 1px solid #dfe5ef; background: #fff; padding: 6px 8px 6px 11px }
/* 7 列：知识名称 | 分类细分 | 业务领域 | [维护团队-隐藏] | 关联技能 | 更新日期 | 操作。隐藏列 display:none 后不占轨道，这里按 6 列定义 */
.lib8 :deep(.tr) { grid-template-columns: minmax(225px, 3.2fr) minmax(111px, 1.13fr) minmax(69px, .8fr) minmax(60px, .7fr) 90px 72px }
.lib8 :deep(.results.flush) { padding: 0 }
.sector62 { padding: 0 }
.lib8 :deep(.tr.entryK) { padding: 12px 20px 12px 22px; min-height: 80px; align-items: center }
.lib8 :deep(.tr.th) { background: #f7f9fc }
.lib8 :deep(.entryK) { min-height: 80px }
.taxCell small { display: block; font-size: 12px; color: #75849a }
.lib8 :deep(.nameK .titleK) { min-width: 0; flex: 1 }
.lib8 :deep(.titleK .subK) { overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
.quick8 { display: flex; justify-content: flex-end }
</style>
