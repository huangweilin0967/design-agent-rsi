<script setup>
import { ref, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { listChanges, getChange } from '../api/changes'
import { listRules } from '../api/rules'
import StatusBadge from '../components/StatusBadge.vue'
import EmptyState from '../components/EmptyState.vue'

const router = useRouter()
const tab = ref(0)
const feedback = ref([])
const contributions = ref([])
const loading = ref(true)
const error = ref('')

onMounted(async () => {
  try {
    const [c, r] = await Promise.all([listChanges({ page_size: 50 }), listRules({ page_size: 50 })])
    feedback.value = c.items
    contributions.value = r.items
  } catch (e) { error.value = e.message }
  finally { loading.value = false }
})
</script>

<template>
  <div>
    <div class="space heading">
      <div>
        <h1>我的贡献</h1>
        <p class="mut">查看自己分享的经验、问题和处理进度。</p>
      </div>
      <div class="row">
        <button class="btn" @click="router.push('/changes')">
          <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22c5.5 0 10-4.5 10-10S17.5 2 12 2 2 6.5 2 12"/><path d="M12 8v4"/><path d="M12 16h.01"/><path d="m16 16 6 6"/></svg>
          反馈问题
        </button>
        <button class="action" @click="router.push('/import')">
          <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14"/><path d="M12 5v14"/></svg>
          贡献知识
        </button>
      </div>
    </div>

    <div class="stack">
      <div class="books card">
        <div class="ltabs">
          <button class="ltab" :class="{ active: tab === 0 }" @click="tab = 0">我的反馈 <small>{{ feedback.length }}</small></button>
          <button class="ltab" :class="{ active: tab === 1 }" @click="tab = 1">知识贡献 <small>{{ contributions.length }}</small></button>
        </div>

        <p v-if="error" class="empty">{{ error }}</p>
        <EmptyState v-else-if="loading" loading />
        <EmptyState v-else-if="tab === 0 && !feedback.length" msg="还没有反馈" />
        <EmptyState v-else-if="tab === 1 && !contributions.length" msg="还没有贡献" />

        <div v-else-if="tab === 0" class="mineList">
          <button v-for="c in feedback" :key="c.id" class="item" @click="router.push(`/changes/${c.id}`)">
            <div class="miniicon"><svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h16M6 16l4-8 4 4 5-7"/></svg></div>
            <div class="sp">
              <b>{{ c.change }}</b>
              <p class="small">{{ c.scope.context }}　·　{{ c.action }}　·　{{ c.id }}</p>
            </div>
            <StatusBadge :value="c.status" />
            <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>
          </button>
        </div>

        <div v-else class="mineList">
          <button v-for="r in contributions" :key="r.id" class="item" @click="router.push(`/rules/${r.id}`)">
            <div class="miniicon"><svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h16M4 18h10"/></svg></div>
            <div class="sp">
              <b>{{ r.target }}</b>
              <p class="small">{{ r.when }}　·　{{ r.id }}　·　{{ r.use }}</p>
            </div>
            <StatusBadge :value="r.status" />
            <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m9 18 6-6-6-6"/></svg>
          </button>
        </div>
      </div>
      <p class="small mut">主动分享的反馈片段可参与跨项目归纳。仅自己可见的记录不进入团队学习范围。</p>
    </div>
  </div>
</template>
