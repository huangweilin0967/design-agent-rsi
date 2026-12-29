<script setup>
import { ref, reactive, watch, onMounted } from 'vue'
import { useRoute } from 'vue-router'
import { getRule, getRuleChecks, appendCheckRun } from '../api/rules'
import { getArticle } from '../api/articles'
import StatusBadge from '../components/StatusBadge.vue'
import ScopeTag from '../components/ScopeTag.vue'
import EmptyState from '../components/EmptyState.vue'

const props = defineProps({ id: String })
const route = useRoute()
const rule = ref(null)
const checks = ref([])
const article = ref(null)
const error = ref('')
const loading = ref(true)

const runForm = reactive({ checkId: '', result: '通过', observed: '', environment: '', executed_by: '' })
const runBusy = ref(false)
const runMsg = ref('')

async function load() {
  loading.value = true
  const rev = route.query.revision ? Number(route.query.revision) : undefined
  try {
    rule.value = await getRule(props.id, rev)
    const d = await getRuleChecks(props.id, rule.value.revision)
    checks.value = d.checks
    runForm.checkId = checks.value[0]?.id || ''
    article.value = await getArticle(rule.value.article_id, rule.value.article_revision)
  } catch (e) { error.value = e.message }
  finally { loading.value = false }
  window.scrollTo(0, 0)
}
onMounted(load)
// 同路由内切换（如点关联跳转）：组件复用，onMounted 不重跑，必须 watch 参数
watch(() => [props.id, route.query.revision], load)

async function submitRun() {
  runMsg.value = ''
  runBusy.value = true
  try {
    const { check } = await appendCheckRun(props.id, runForm.checkId, {
      result: runForm.result,
      observed: runForm.observed || null,
      run_evidence: runForm.observed ? [{ kind: '表单记录', locator: runForm.environment || '手动' }] : [],
      environment: runForm.environment || null,
      executed_by: runForm.executed_by || null
    })
    const c = checks.value.find(x => x.id === runForm.checkId)
    Object.assign(c, check)
    c.runs.unshift({ result: check.result, observed: check.observed, run_evidence: check.run_evidence, environment: runForm.environment, executed_by: runForm.executed_by, executed_at: new Date() })
    runMsg.value = '✓ 已记录'
    runForm.observed = ''
  } catch (e) { runMsg.value = '✗ ' + e.message }
  finally { runBusy.value = false }
}
const jump = id => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
</script>

<template>
  <div>
    <div class="crumb8">
      <router-link to="/rules" class="link">‹ 返回</router-link><i></i>
      <router-link to="/rules" class="link">规则</router-link> /
      <router-link v-if="article" :to="`/articles/${article.id}`" class="link">{{ article.title }}</router-link>
    </div>

    <p v-if="error" class="empty">{{ error }}</p>
    <p v-else-if="loading" class="empty">加载中…</p>

    <div v-else class="article8 two">
      <article id="reader8">
        <div class="by8">
          <StatusBadge :value="rule.status" />
          <span class="pill">{{ rule.use }}</span>
          <span class="mono">{{ rule.id }} · r{{ rule.revision }} ← {{ rule.article_id }} r{{ rule.article_revision }}</span>
          <i></i>
          <ScopeTag v-if="article" :scope="article.scope" />
        </div>
        <h1>{{ rule.target }}</h1>
        <p class="intro8" v-if="article">所属文章：{{ article.title }}</p>

        <section id="s-cond">
          <h2>条件与结论</h2>
          <dl class="desc8">
            <dt>前提</dt><dd>{{ rule.when }}</dd>
            <dt>结论</dt><dd>{{ rule.then }}</dd>
            <dt>例外</dt><dd>{{ rule.exception || '—' }}</dd>
            <dt>目标</dt><dd>{{ rule.why || '—' }}</dd>
          </dl>
        </section>

        <section id="s-fields" v-if="Object.keys(rule.fields).length">
          <h2>专业参数</h2>
          <div class="row wrap" style="gap:8px">
            <span v-for="(v, k) in rule.fields" :key="k" class="pill mono">{{ k }} = {{ v }}</span>
          </div>
        </section>

        <section id="s-checks">
          <h2>用例（{{ checks.length }}）</h2>
          <p class="mut" style="margin:0 0 12px">四态：未执行 / 通过 / 不通过 / 无法判断 · 实测记录按次追加，不覆盖历史</p>
          <EmptyState v-if="!checks.length" msg="无用例（use 为生成/验证时 schema 要求至少 1 条）" />
          <div v-for="c in checks" :key="c.id" class="rule-item">
            <div class="row wrap tight" style="gap:8px">
              <span class="pill">{{ c.id }}</span>
              <StatusBadge :value="c.result" />
              <span class="mut">历史执行 {{ c.runs.length }} 次</span>
            </div>
            <dl class="desc8" style="margin-top:8px">
              <dt>前置</dt><dd>{{ c.precondition }}</dd>
              <dt>动作</dt><dd>{{ c.action }}</dd>
              <dt>预期</dt><dd>{{ c.expected }}</dd>
              <dt>方法</dt><dd>{{ c.method }}</dd>
              <dt v-if="c.observed">实测</dt><dd v-if="c.observed">{{ c.observed }}</dd>
            </dl>
            <details v-if="c.runs.length" class="runs">
              <summary>执行历史</summary>
              <div v-for="(r, i) in c.runs" :key="i" class="run">
                <div class="row wrap tight" style="gap:8px">
                  <StatusBadge :value="r.result" />
                  <span class="mut">{{ r.environment }} · {{ String(r.executed_at).slice(0, 19).replace('T', ' ') }} · {{ r.executed_by || '—' }}</span>
                </div>
                <p class="ktext" style="margin:4px 0 0" v-if="r.observed">{{ r.observed }}</p>
              </div>
            </details>
          </div>
        </section>

        <section id="s-run">
          <h2>追加执行记录</h2>
          <form class="run-form" @submit.prevent="submitRun">
            <select v-model="runForm.checkId">
              <option v-for="c in checks" :key="c.id" :value="c.id">{{ c.id }}</option>
            </select>
            <select v-model="runForm.result">
              <option>通过</option><option>不通过</option><option>无法判断</option><option>未执行</option>
            </select>
            <input type="text" v-model="runForm.observed" placeholder="实测观察（通过/不通过必填）">
            <input type="text" v-model="runForm.environment" placeholder="环境（如 Chrome 120 / demo-v1）">
            <input type="text" v-model="runForm.executed_by" placeholder="执行者工号">
            <button type="submit" class="action" :disabled="runBusy || !runForm.checkId">{{ runBusy ? '提交中…' : '记录' }}</button>
            <span v-if="runMsg" class="mut">{{ runMsg }}</span>
          </form>
        </section>
      </article>

      <div class="toc8">
        <strong>本页目录</strong>
        <button @click="jump('s-cond')">条件与结论</button>
        <button v-if="Object.keys(rule.fields).length" @click="jump('s-fields')">专业参数</button>
        <button @click="jump('s-checks')">用例</button>
        <button @click="jump('s-run')">追加执行记录</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.mono { font-variant-numeric: tabular-nums; color: var(--mut); font-size: 12px }
.intro8 { color: #596982; margin: 0 0 14px; line-height: 1.8 }
.desc8 { display: grid; grid-template-columns: 64px minmax(0, 1fr); row-gap: 10px; font-size: 14px; line-height: 1.75 }
.desc8 dt { color: var(--mut) }
.desc8 dd { margin: 0; overflow-wrap: anywhere }
.rule-item { padding: 14px 0; border-bottom: 1px solid #eef2f7 }
.rule-item:last-child { border-bottom: 0 }
.runs { margin-top: 10px }
.runs summary { cursor: pointer; color: var(--b); font-size: 12px }
.run { padding: 8px 0 2px 12px; border-left: 2px solid var(--l); margin-top: 8px }
</style>
