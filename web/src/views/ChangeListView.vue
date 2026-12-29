<script setup>
import { ref, reactive, watch, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { listChanges } from '../api/changes'
import StatusBadge from '../components/StatusBadge.vue'
import Pagination from '../components/Pagination.vue'
import EmptyState from '../components/EmptyState.vue'

const router = useRouter()
const route = useRoute()
const rows = ref([])
const total = ref(0)
const loading = ref(false)
const error = ref('')
const page = ref(1)
const pageSize = 20

const ACTIONS = ['待比对', '新增', '补充', '修订', '例外', '关联']
const f = reactive({ status: '', action: '', q: '' })
const q0 = route.query
f.action = String(q0.action || ''); f.status = String(q0.status || ''); f.q = String(q0.q || '')
page.value = Number(q0.page) || 1

async function load() {
  loading.value = true
  error.value = ''
  try {
    const clean = Object.fromEntries(Object.entries(f).filter(([, v]) => v !== ''))
    const d = await listChanges({ ...clean, page: page.value, page_size: pageSize })
    rows.value = d.items
    total.value = d.total
  } catch (e) { error.value = e.message }
  finally { loading.value = false }
}
function syncAndLoad() {
  const clean = Object.fromEntries(Object.entries(f).filter(([, v]) => v !== ''))
  router.replace({ query: { ...clean, ...(page.value > 1 ? { page: page.value } : {}) } })
  load()
}
const submit = () => { if (page.value === 1) syncAndLoad(); else page.value = 1 }
watch(page, syncAndLoad)
onMounted(load)
</script>

<template>
  <div>
    <div class="heading">
      <div>
        <h1>变更建议</h1>
        <p class="mut">处理证据、差异、影响范围与决定</p>
      </div>
    </div>

    <div class="domain8">
      <strong>类型</strong>
      <button class="domainButton8" :class="{ followed: !f.action }" @click="f.action = ''; submit()">全部</button>
      <button v-for="a in ACTIONS" :key="a" class="domainButton8"
        :class="{ followed: f.action === a }" @click="f.action = f.action === a ? '' : a; submit()">{{ a }}</button>
    </div>

    <div class="card lib8">
      <div class="filters space wrap">
        <div class="find">
          <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
          <input id="find" v-model="f.q" placeholder="搜索建议摘要 / 路径" @keydown.enter="submit">
        </div>
        <span class="sp"></span>
      </div>

      <p v-if="error" class="empty">{{ error }}</p>
      <div v-else class="results">
        <EmptyState :loading="loading" msg="没有符合条件的建议" />
        <div v-if="rows.length" class="tr th">
          <span>建议</span><span>类型</span><span>状态</span><span>处理路径</span><span>文章</span>
        </div>
        <button v-for="c in rows" :key="c.id" class="tr entryK" @click="$router.push(`/changes/${c.id}`)">
          <span class="nameK">
            <div class="typeicon">
              <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h16M6 16l4-8 4 4 5-7"/></svg>
            </div>
            <div class="titleK">
              <strong>{{ c.change }}</strong>
              <small>{{ c.id }}</small>
              <div class="subK">{{ c.rule_ids.length ? `影响 ${c.rule_ids.length} 条规则` : '仅文章层面' }}</div>
            </div>
          </span>
          <span><span class="pill amber">{{ c.action }}</span></span>
          <span><StatusBadge :value="c.status" /></span>
          <span class="mut">{{ c.route }}</span>
          <span class="mono">{{ c.article_id }}</span>
        </button>
      </div>
      <Pagination v-if="rows.length" v-model:page="page" :total="total" :page-size="pageSize" />
    </div>
  </div>
</template>

<style scoped>
.lib8 :deep(.tr) { grid-template-columns: minmax(240px, 3fr) 90px 90px minmax(110px, 1fr) 84px }
.find { display: flex; align-items: center; gap: 7px; border: 1px solid #dfe5ef; background: #fff; height: 35px; border-radius: 8px; padding: 0 9px 0 11px; flex: 1 1 220px; max-width: 340px }
.find .i { width: 15px; height: 15px; color: #8593a8 }
.find input { border: 0; outline: 0; flex: 1; font-size: 13px; color: #233249; padding: 0; background: none; min-width: 0 }
.mono { font-variant-numeric: tabular-nums }
</style>
