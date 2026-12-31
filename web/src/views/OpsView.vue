<script setup>
import { ref, computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { listChanges } from '../api/changes'
import { getStats } from '../api/misc'
import StatusBadge from '../components/StatusBadge.vue'
import Icon from '../components/Icon.vue'
import EmptyState from '../components/EmptyState.vue'

/**
 * 知识运营（原版 ops）：从反馈、纠正和评审记录里找到值得改进的设计规则。
 * 结构照原版：标题行（学习记录 / 归纳按钮）→ 学习概览 digest → 发现列表（tabs + 筛选 + 条目）。
 * 数据用 V2 真实数据：原版的 discoveries() 是写死的演示条目，这里换成真实的「变更建议」——
 * 变更建议本就是「从反馈归纳出、待处理的发现」。
 */
const router = useRouter()
const loading = ref(true)
const error = ref('')
const items = ref([])
const stats = ref(null)
const tab = ref(0)
const q = ref('')
const domain = ref('')

const TABS = ['全部动态', 'AI 发现', '待我处理', '试用中', '已处理']
/** 原版类型标签（tag 第二参：灰/琥珀） */
const TYPE_TONE = { 待比对: 'amber', 新增: '', 补充: '', 修订: '', 例外: 'amber', 关联: 'gray' }
/** 原版 icon（discoveries[].icon） */
const TYPE_ICON = { 待比对: 'search', 新增: 'file-text', 补充: 'file-text', 修订: 'git-branch', 例外: 'alert-triangle', 关联: 'link-2' }

/** 原版 sets6：[全部, AI发现(无关联文档), 待我处理(todo), 试用中, 已处理] */
const sets = computed(() => {
  const a = items.value
  return [a, a.filter(x => x.action !== '关联'), a.filter(x => x.todo), a.filter(x => x.trial), a.filter(x => !x.todo && !x.trial)]
})
const visible = computed(() => {
  const kw = q.value.trim().toLowerCase()
  return (sets.value[tab.value] || []).filter(x =>
    (!domain.value || x.scope.context === domain.value) &&
    (!kw || [x.change, x.action, x.route, x.scope.context, x.review_question, x.missing].join(' ').toLowerCase().includes(kw)))
})
const domains = computed(() => [...new Set(items.value.map(x => x.scope.context))])
const tabCount = i => (sets.value[i] || []).filter(x => !domain.value || x.scope.context === domain.value).length

/** 概览数字（原版 numbers：已归纳信号 / 归纳主题 / 待我处理 / 试用项目） */
const nums = computed(() => [
  { label: '已归纳信号', value: items.value.length, go: () => {} },
  { label: '归纳主题', value: items.value.filter(x => !x.related_article).length, go: () => (tab.value = 1) },
  { label: '待我处理', value: items.value.filter(x => x.todo).length, go: () => (tab.value = 2) },
  { label: '试用项目', value: items.value.filter(x => x.trial).length, go: () => (tab.value = 3) }
])

const dateOf = iso => String(iso || '').slice(0, 10)
const open = x => router.push(`/changes/${x.id}`)

onMounted(async () => {
  try {
    const [c, s] = await Promise.all([listChanges({ page_size: 100 }), getStats()])
    // 待比对/待处理 → 待我处理；已发布且有新增 → 试用中（V2 暂无试用阶段，按发布后计）
    items.value = c.items.map(x => ({
      ...x,
      todo: x.status === '待处理',
      trial: x.status === '已发布' && (x.published_delta || 0) > 0
    }))
    stats.value = s
  } catch (e) { error.value = e.message }
  finally { loading.value = false }
})
</script>

<template>
  <div>
    <div class="space heading">
      <div><h1>知识运营</h1><p class="mut">从项目中的纠正、反馈和评审记录里，找到值得改进的设计规则。</p></div>
      <div class="row">
        <button class="btn" @click="tab = 1"><Icon name="history" :size="16" />学习记录</button>
        <button class="action" @click="tab = 2"><Icon name="sparkles" :size="16" />归纳 {{ items.filter(x => x.todo).length }} 条信号</button>
      </div>
    </div>

    <p v-if="error" class="empty">{{ error }}</p>
    <p v-else-if="loading" class="empty">加载中…</p>

    <template v-else>
      <!-- 学习概览（原版 digest） -->
      <section class="digest">
        <div class="art" aria-hidden="true"></div>
        <div class="row digestTitle"><Icon name="sparkles" :size="19" />学习概览 <small>来自 {{ items.length }} 条反馈与评审记录</small></div>
        <div class="numbers">
          <button v-for="n in nums" :key="n.label" class="stat6" @click="n.go()">
            <strong>{{ n.value }}</strong><span>{{ n.label }} <Icon name="chevron-right" :size="13" /></span>
          </button>
        </div>
      </section>

      <!-- 发现列表（原版 books card opsList） -->
      <div class="books card opsList">
        <div class="ltabs">
          <button v-for="(t, i) in TABS" :key="t" class="ltab" :class="{ active: tab === i }" @click="tab = i">{{ t }} <small>{{ tabCount(i) }}</small></button>
        </div>
        <div class="row wrap filters space">
          <div class="find row">
            <Icon name="search" :size="15" />
            <input id="filterOps" v-model="q" placeholder="搜索发现、知识或反馈" aria-label="搜索动态">
          </div>
          <select v-model="domain" aria-label="业务领域">
            <option value="">全部领域</option>
            <option v-for="d in domains" :key="d" :value="d">{{ d }}</option>
          </select>
          <span class="sp"></span>
        </div>
        <div class="results">
          <EmptyState v-if="!visible.length" :msg="q || domain ? '没有符合条件的动态' : '暂无发现'" />
          <button v-for="x in visible" :key="x.id" class="item6" @click="open(x)">
            <div class="thumb6" :class="'t-' + TYPE_ICON[x.action]"><Icon :name="TYPE_ICON[x.action] || 'file-text'" :size="22" /></div>
            <div class="sp">
              <div class="row wrap tight"><b>{{ x.change }}</b><span class="pill" :class="TYPE_TONE[x.action]">{{ x.action }}</span></div>
              <div class="mut brief">{{ x.review_question || x.missing || x.change }}</div>
              <div class="small">{{ x.scope.context }}　·　影响 {{ x.rule_ids.length }} 条规则　·　{{ dateOf(x.updated_at) }}</div>
            </div>
            <StatusBadge :value="x.status" />
            <Icon name="chevron-right" :size="16" />
          </button>
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
/* 原版 digest / stat6 / item6 已在 origin.css；这里只补 V2 的小差异 */
.thumb6 { width: 44px; height: 44px; border-radius: 11px; background: var(--pale); color: var(--b); display: grid; place-items: center; flex-shrink: 0 }
.thumb6.t-alert-triangle, .thumb6.t-search { background: #fff4df; color: #a95908 }
.thumb6.t-link-2 { background: #f0f3f8; color: #55657f }
.find { display: flex; align-items: center; gap: 7px; border: 1px solid #dfe5ef; background: #fff; height: 35px; border-radius: 8px; padding: 0 9px 0 11px; flex: 1 1 240px; max-width: 340px }
.find input { border: 0; outline: 0; flex: 1; font-size: 13px; color: #233249; padding: 0; background: none; min-width: 0 }
.filters select { font-size: 13px; color: #384966; min-height: 35px; border-radius: 8px; border: 1px solid #dfe5ef; background: #fff; padding: 6px 8px 6px 11px }
.item6 .brief { margin: 5px 0 }
</style>
