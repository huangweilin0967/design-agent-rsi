<script setup>
import { ref, reactive, watch, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { listRules } from '../api/rules'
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

const STATUSES = ['候选', '可用', '暂停', '已归档']
const USES = ['仅供查阅', '生成', '验证', '生成与验证']
const f = reactive({ status: '', use: '', q: '' })
const q0 = route.query
f.status = String(q0.status || ''); f.use = String(q0.use || ''); f.q = String(q0.q || '')
page.value = Number(q0.page) || 1

async function load() {
  loading.value = true
  error.value = ''
  try {
    const clean = Object.fromEntries(Object.entries(f).filter(([, v]) => v !== ''))
    const d = await listRules({ ...clean, page: page.value, page_size: pageSize })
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
        <h1>规则</h1>
        <p class="mut">AI 按条件取用 · 验证程序读取检查计划</p>
      </div>
    </div>

    <div class="card lib8">
      <div class="filters space wrap">
        <select v-model="f.status" @change="submit">
          <option value="">全部状态</option>
          <option v-for="s in STATUSES" :key="s" :value="s">{{ s }}</option>
        </select>
        <select v-model="f.use" @change="submit">
          <option value="">全部用途</option>
          <option v-for="u in USES" :key="u" :value="u">{{ u }}</option>
        </select>
        <div class="find">
          <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/></svg>
          <input id="find" v-model="f.q" placeholder="搜索对象 / 前提 / 结论" @keydown.enter="submit">
        </div>
        <span class="sp"></span>
      </div>

      <p v-if="error" class="empty">{{ error }}</p>
      <div v-else class="results">
        <EmptyState :loading="loading" msg="没有符合条件的规则" />
        <div v-if="rows.length" class="tr th">
          <span>规则</span><span>前提 → 结论</span><span>状态</span><span>用途</span><span>核验</span>
        </div>
        <button v-for="r in rows" :key="r.id" class="tr entryK" @click="$router.push(`/rules/${r.id}`)">
          <span class="nameK">
            <div class="typeicon">
              <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h16M4 18h10"/></svg>
            </div>
            <div class="titleK">
              <strong>{{ r.target }}</strong>
              <small>{{ r.id }} · {{ r.article_id }}</small>
              <div class="subK">{{ r.when }}</div>
            </div>
          </span>
          <span class="ktext" style="font-size:13px">{{ r.then }}</span>
          <span><StatusBadge :value="r.status" /></span>
          <span class="mut">{{ r.use }}</span>
          <span>{{ r.artifact_verified ? '✓' : '—' }}</span>
        </button>
      </div>
      <Pagination v-if="rows.length" v-model:page="page" :total="total" :page-size="pageSize" />
    </div>
  </div>
</template>

<style scoped>
.lib8 :deep(.tr) { grid-template-columns: minmax(230px, 2.4fr) minmax(180px, 2fr) 86px 96px 56px }
.filters select { font-size: 13px; color: #384966; min-height: 35px; border-radius: 8px }
.find { display: flex; align-items: center; gap: 7px; border: 1px solid #dfe5ef; background: #fff; height: 35px; border-radius: 8px; padding: 0 9px 0 11px; flex: 1 1 220px; max-width: 340px }
.find .i { width: 15px; height: 15px; color: #8593a8 }
.find input { border: 0; outline: 0; flex: 1; font-size: 13px; color: #233249; padding: 0; background: none; min-width: 0 }
</style>
