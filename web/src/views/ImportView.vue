<script setup>
import { ref } from 'vue'
import { useRouter } from 'vue-router'
import { importJsonl, importFile } from '../api/misc'

const router = useRouter()
/** 有站内历史就后退一步（保留来源页的筛选状态），否则回知识库 */
const goBack = () => (window.history.length > 1 ? router.back() : router.push('/articles'))

const mode = ref('text')
const content = ref('')
const fileRef = ref(null)
const type = ref('auto')
const busy = ref(false)
const result = ref(null)
const error = ref('')

async function submit() {
  busy.value = true
  error.value = ''
  result.value = null
  try {
    if (mode.value === 'text') {
      result.value = await importJsonl(content.value, type.value, 'web-import')
    } else {
      const f = fileRef.value.files[0]
      if (!f) throw new Error('请选择 JSONL 文件')
      result.value = await importFile(f)
    }
    // 原版风格 toast（底部居中，2.7s）：按结果区分文案
    const r = result.value.report
    const ok = r.articles + r.rules + r.changes
    const bad = r.errors.length
    let msg
    if (!bad && ok) msg = '导入成功'
    else if (ok && bad) msg = `导入完成：${ok} 条入库，${bad} 条被拒`
    else if (!ok && bad) msg = '导入失败：所有行均未通过校验'
    else msg = '导入完成：无新增记录'
    window.__toast?.(msg, bad ? 4000 : 2700)
  } catch (e) { error.value = e.message }
  finally { busy.value = false }
}
</script>

<template>
  <div>
    <!-- 原版 crumb8 面包屑：‹ 返回 | 知识库 / 导入知识 -->
    <div class="crumb8">
      <button class="link" @click="goBack">
        <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m15 18-6-6 6-6"/></svg>
        返回
      </button>
      <i></i>
      <router-link to="/articles" class="link">知识库</router-link> / 导入知识
    </div>

    <div class="heading">
      <div>
        <h1>数据导入</h1>
        <p class="mut">AI 对话提取产物 JSONL → schema 校验 → 入库（重复导入按自然键覆盖，不重复计数）</p>
      </div>
    </div>

    <div class="card pad" style="max-width:880px">
      <div class="mode-row">
        <label><input type="radio" value="text" v-model="mode"> 粘贴 JSONL 文本</label>
        <label><input type="radio" value="file" v-model="mode"> 上传文件</label>
      </div>

      <div v-if="mode === 'text'" style="display:grid;gap:10px;margin-bottom:14px">
        <select v-model="type">
          <option value="auto">自动识别类型（推荐）</option>
          <option value="articles">仅文章</option>
          <option value="rules">仅规则</option>
          <option value="changes">仅建议</option>
        </select>
        <textarea v-model="content" rows="12" placeholder='每行一个 JSON 对象，例如：&#10;{"schema_version":"2.0","example":true,"id":"A-01",...}'></textarea>
      </div>
      <div v-else style="margin-bottom:14px">
        <input type="file" ref="fileRef" accept=".json,.jsonl,.txt">
        <p class="mut" style="margin:6px 0 0">支持 articles.json / rules.json / changes.json（按文件名识别类型）</p>
      </div>

      <button class="action" @click="submit" :disabled="busy || (mode === 'text' && !content.trim())">
        {{ busy ? '导入中…' : '开始导入' }}
      </button>
      <p v-if="error" class="err-line">✗ {{ error }}</p>
    </div>

    <div v-if="result" class="card pad" style="max-width:880px">
      <h3 class="card-title">导入报告（批次 #{{ result.import_id }}）</h3>
      <div class="row wrap" style="gap:8px;margin-bottom:12px">
        <span class="pill">文章 {{ result.report.articles }}</span>
        <span class="pill">规则 {{ result.report.rules }}</span>
        <span class="pill">建议 {{ result.report.changes }}</span>
        <span v-if="result.report.errors.length" class="pill red">错误 {{ result.report.errors.length }}</span>
      </div>

      <details v-if="result.report.errors.length" open class="report-block">
        <summary>错误明细（单行失败不阻断整批）</summary>
        <div v-for="(e, i) in result.report.errors" :key="i" class="err-line">第 {{ e.line }} 行：{{ e.message }}</div>
      </details>

      <details class="report-block" :open="result.report.consistency.unresolved_rules.length || result.report.consistency.rule_id_mismatch.length">
        <summary>一致性检查</summary>
        <template v-if="!result.report.consistency.unresolved_rules.length && !result.report.consistency.rule_id_mismatch.length">
          <p class="mut">✓ 规则全部解析到文章修订；文章 rule_ids 与实际规则集一致</p>
        </template>

        <template v-else>
          <p v-if="result.report.consistency.unresolved_rules.length" class="err-line">
            ⚠ 规则指向不存在的文章修订：{{ result.report.consistency.unresolved_rules.map(x => x.rule + '→' + x.article).join('；') }}
          </p>
          <div v-for="m in result.report.consistency.rule_id_mismatch" :key="m.article" class="err-line">
            ⚠ {{ m.article }} 声明 {{ m.declared.length }} 条，实际 {{ m.actual.length }} 条
            <template v-if="m.missing.length">（缺 {{ m.missing.join('、') }}）</template>
            <template v-if="m.extra.length">（多 {{ m.extra.join('、') }}）</template>
          </div>
        </template>
      </details>
    </div>
  </div>
</template>

<style scoped>
.crumb8 .link { display: inline-flex; align-items: center; gap: 4px; background: none; border: 0; cursor: pointer; padding: 0; font-size: 14px }
.crumb8 .link .i { width: 14px; height: 14px }
</style>
