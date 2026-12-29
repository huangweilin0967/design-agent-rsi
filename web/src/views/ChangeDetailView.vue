<script setup>
import { ref, watch, onMounted } from 'vue'
import { getChange } from '../api/changes'
import StatusBadge from '../components/StatusBadge.vue'
import ScopeTag from '../components/ScopeTag.vue'

const props = defineProps({ id: String })
const change = ref(null)
const error = ref('')
const loading = ref(true)

async function load() {
  loading.value = true
  try { change.value = await getChange(props.id) }
  catch (e) { error.value = e.message }
  finally { loading.value = false }
  window.scrollTo(0, 0)
}
onMounted(load)
// 同路由内切换（如点关联跳转）：组件复用，onMounted 不重跑，必须 watch 参数
watch(() => props.id, load)
const jump = id => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
</script>

<template>
  <div>
    <div class="crumb8">
      <router-link to="/changes" class="link">‹ 返回</router-link><i></i>
      <router-link to="/changes" class="link">变更建议</router-link> / {{ id }}
    </div>

    <p v-if="error" class="empty">{{ error }}</p>
    <p v-else-if="loading" class="empty">加载中…</p>

    <div v-else class="article8 two">
      <article id="reader8">
        <div class="by8">
          <StatusBadge :value="change.status" />
          <span class="pill amber">{{ change.action }}</span>
          <span class="mono">{{ change.id }} ← {{ change.article_id }} r{{ change.article_revision }}</span>
          <i></i>
          <ScopeTag :scope="change.scope" />
        </div>
        <h1>{{ change.change }}</h1>
        <p class="intro8">处理路径：{{ change.route }}</p>

        <section id="s-baseline">
          <h2>基线核对</h2>
          <dl class="desc8">
            <dt>已核对</dt><dd>{{ change.baseline.checked ? '是' : '否（待比对）' }}</dd>
            <dt>匹配结果</dt><dd>{{ change.baseline.match || '—' }}</dd>
            <dt>比对依据</dt><dd>{{ change.baseline.ref || '—' }}</dd>
            <dt>原值</dt><dd><code v-if="change.baseline.before !== null" class="mono">{{ JSON.stringify(change.baseline.before) }}</code><span v-else>—</span></dd>
          </dl>
        </section>

        <section id="s-scope">
          <h2>影响范围</h2>
          <dl class="desc8">
            <dt>受影响规则</dt>
            <dd>
              <template v-if="change.rule_ids.length">
                <router-link v-for="r in change.rule_ids" :key="r" :to="`/rules/${r}`" class="pill" style="margin-right:8px">{{ r }}</router-link>
              </template>
              <span v-else class="mut">无（仅文章层面）</span>
            </dd>
            <dt>证据</dt><dd class="mono">{{ change.evidence_ids.join('、') || '—' }}</dd>
            <dt>所属文章</dt><dd><router-link :to="`/articles/${change.article_id}`" class="link">{{ change.article_id }} →</router-link></dd>
          </dl>
        </section>

        <section id="s-counts" v-if="change.counts || change.minimum || change.window">
          <h2>门槛统计</h2>
          <dl class="desc8">
            <dt>去重统计</dt>
            <dd v-if="change.counts">设计师 {{ change.counts.designers }} · 任务 {{ change.counts.tasks }} · 模块 {{ change.counts.modules }} · 反对 {{ change.counts.opposing_tasks }}</dd>
            <dd v-else class="mut">未统计（null，不填 0）</dd>
            <dt>门槛快照</dt>
            <dd v-if="change.minimum">≥{{ change.minimum.designers }} 人 / ≥{{ change.minimum.tasks }} 任务 / ≥{{ change.minimum.modules }} 模块</dd>
            <dd v-else class="mut">—</dd>
            <dt>统计窗口</dt>
            <dd v-if="change.window">{{ change.window.start }} ~ {{ change.window.end }}（{{ change.window.timezone }}）</dd>
            <dd v-else class="mut">—</dd>
          </dl>
        </section>

        <section id="s-review">
          <h2>需人判断的问题</h2>
          <p class="ktext">{{ change.review_question || '—' }}</p>
        </section>

        <section id="s-missing">
          <h2>证据缺口</h2>
          <p class="ktext">{{ change.missing || '—' }}</p>
        </section>

        <section v-if="change.decision">
          <h2>审批决定</h2>
          <p class="ktext mono">{{ JSON.stringify(change.decision, null, 2) }}</p>
        </section>
      </article>

      <div class="toc8">
        <strong>本页目录</strong>
        <button @click="jump('s-baseline')">基线核对</button>
        <button @click="jump('s-scope')">影响范围</button>
        <button v-if="change.counts || change.minimum || change.window" @click="jump('s-counts')">门槛统计</button>
        <button @click="jump('s-review')">需人判断</button>
        <button @click="jump('s-missing')">证据缺口</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.mono { font-variant-numeric: tabular-nums; color: var(--mut); font-size: 12px }
.intro8 { color: #596982; margin: 0 0 14px; line-height: 1.8 }
.desc8 { display: grid; grid-template-columns: 78px minmax(0, 1fr); row-gap: 10px; font-size: 14px; line-height: 1.75 }
.desc8 dt { color: var(--mut) }
.desc8 dd { margin: 0; overflow-wrap: anywhere }
</style>
