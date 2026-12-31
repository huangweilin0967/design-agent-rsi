<script setup>
import { ref, computed, onMounted } from 'vue'
import { useRouter } from 'vue-router'
import { getRuleChecks, appendCheckRun } from '../api/rules'
import { getChecksOverview } from '../api/rules'
import StatusBadge from '../components/StatusBadge.vue'
import Icon from '../components/Icon.vue'
import EmptyState from '../components/EmptyState.vue'

/**
 * 质量评估（原版 quality）：检查候选方案的适用范围，并对照任务快照核验知识应用。
 * 结构照原版：标题行（返回知识运营）→ 两个 tab（回归测试 / 知识应用核验）→ 选择器 → 检查项列表。
 * 数据用 V2 真实数据：原版是写死的模拟回归报告，这里换成真实的「规则用例 + 执行记录」。
 */
const router = useRouter()
const loading = ref(true)
const error = ref('')
const tab = ref(0)
const data = ref(null)            // /rules/checks/overview
const articleFilter = ref('')     // 按文章筛选
const runMsg = ref('')

const TABS = ['回归测试', '知识应用核验']
const RESULT_TONE = { 未执行: 'amber', 通过: '', 不通过: 'red', 无法判断: 'gray' }

/** 可选的「候选方案」= 有用例的文章（原版 sel('qaKind', [batchName, legendName])） */
const articles = computed(() => {
  const m = new Map()
  for (const c of data.value?.items || []) {
    if (!m.has(c.article_id)) m.set(c.article_id, { id: c.article_id, target: c.rule_target, n: 0, pass: 0 })
    const a = m.get(c.article_id); a.n++; if (c.result === '通过') a.pass++
  }
  return [...m.values()]
})
const checks = computed(() => (data.value?.items || []).filter(c => !articleFilter.value || c.article_id === articleFilter.value))
const byResult = computed(() => checks.value.reduce((m, c) => (m[c.result] = (m[c.result] || 0) + 1, m), {}))

/** 四态：未执行 / 通过 / 不通过 / 无法判断（文档 §2.2）。通过/不通过须附观察 + 证据 */
async function run(c, result) {
  runMsg.value = ''
  try {
    const observed = result === '通过' ? `实测符合预期：${c.expected}` : result === '不通过' ? `实测不符合预期：${c.expected}` : `环境无法复现，无法判断：${c.expected}`
    await appendCheckRun(c.rule_id, c.check_id, {
      result, observed,
      run_evidence: ['通过', '不通过'].includes(result) ? [{ kind: '人工核验', locator: '质量评估页 · 手动执行' }] : [],
      environment: '质量评估 · 人工', executed_by: 'expert'
    })
    runMsg.value = `${c.check_id} → ${result}`
    const d = await getChecksOverview(); data.value = d
  } catch (e) { runMsg.value = '✗ ' + e.message }
}

onMounted(async () => {
  try { data.value = await getChecksOverview() } catch (e) { error.value = e.message }
  finally { loading.value = false }
})
</script>

<template>
  <div>
    <div class="space heading">
      <div><h1>质量评估</h1><p class="mut">检查候选方案的适用范围，并对照任务快照核验知识应用。</p></div>
      <button class="btn" @click="router.push('/ops')"><Icon name="arrow-left" :size="15" />知识运营</button>
    </div>

    <div class="qaTabs">
      <div class="ltabs">
        <button v-for="(t, i) in TABS" :key="t" class="ltab" :class="{ active: tab === i }" @click="tab = i">{{ t }}</button>
      </div>
    </div>

    <p v-if="error" class="empty">{{ error }}</p>
    <p v-else-if="loading" class="empty">加载中…</p>

    <!-- Tab 0：回归测试（原版 qaTab===0） -->
    <div v-else-if="tab === 0" class="stack">
      <div class="row wrap">
        <select v-model="articleFilter" aria-label="候选方案">
          <option value="">全部候选方案（{{ articles.length }}）</option>
          <option v-for="a in articles" :key="a.id" :value="a.id">{{ a.id }} · {{ a.target }}（{{ a.pass }}/{{ a.n }}）</option>
        </select>
        <span class="sp"></span>
        <span class="mut">共 {{ checks.length }} 项 · 通过 {{ byResult['通过'] || 0 }} · 未执行 {{ byResult['未执行'] || 0 }}</span>
      </div>

      <div class="card pad stack">
        <div class="space wrap">
          <h2>{{ articleFilter ? articles.find(a => a.id === articleFilter)?.target : '全部候选方案' }} · {{ checks.length }} 项检查</h2>
          <span v-if="runMsg" class="mut">{{ runMsg }}</span>
        </div>
        <EmptyState v-if="!checks.length" msg="该候选方案没有用例" />
        <div v-for="c in checks" :key="c.check_id" class="checkline space line">
          <div class="sp">
            <div class="row wrap tight"><span class="pill">{{ c.check_id }}</span><StatusBadge :value="c.result" /><span class="mut">{{ c.method }} · 已执行 {{ c.runs }} 次</span></div>
            <p class="ktext" style="margin-top:6px">{{ c.precondition }} → {{ c.action }}<br><span class="mut">预期：</span>{{ c.expected }}</p>
          </div>
          <div class="row wrap tight" style="flex-shrink:0">
            <button v-for="r in ['通过', '不通过', '无法判断']" :key="r" class="btn" :disabled="c.result === r" @click="run(c, r)">{{ r }}</button>
          </div>
        </div>
      </div>
    </div>

    <!-- Tab 1：知识应用核验（原版 qaTab===1 / qaBody：按规则看其用例是否核验） -->
    <div v-else-if="tab === 1" class="stack">
      <div class="card pad">
        <div class="card-title">按规则核验</div>
        <p class="mut" style="margin-bottom:12px">每条规则下用例的当前结论；结论为「通过」须有运行证据，「无法判断」须写明原因。</p>
        <EmptyState v-if="!articles.length" msg="暂无规则用例" />
        <div v-for="a in articles" :key="a.id" class="checkline space line">
          <div class="sp"><b>{{ a.target }}</b><div class="mut">{{ a.id }} · {{ a.n }} 项用例 · {{ a.pass }} 项通过</div></div>
          <button class="btn" @click="articleFilter = a.id; tab = 0">查看<Icon name="arrow-right" :size="14" /></button>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.checkline { display: flex; align-items: center; gap: 12px; padding: 13px 0; flex-wrap: wrap }
.checkline .btn { min-height: 30px; padding: 0 10px; font-size: 12px }
select { font-size: 13px; color: #384966; min-height: 35px; border-radius: 8px; border: 1px solid #dfe5ef; background: #fff; padding: 6px 8px 6px 11px; max-width: 420px }
</style>
