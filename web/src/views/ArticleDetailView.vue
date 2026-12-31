<script setup>
import { ref, computed, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
import { useRoute } from 'vue-router'
import { getArticle, getArticleRules, listRelated } from '../api/articles'
import { getTaxonomy } from '../api/misc'
import StatusBadge from '../components/StatusBadge.vue'
import Icon from '../components/Icon.vue'
import Dialog from '../components/Dialog.vue'
import EmptyState from '../components/EmptyState.vue'

const props = defineProps({ id: String })
const route = useRoute()
const article = ref(null)
const rules = ref([])
const related = ref([])
const error = ref('')
const loading = ref(true)
const version = computed(() => article.value?.scope.version || `r${article.value?.revision}`)

// ---- 左侧目录：与知识库页同构（原版 directory8 / dir81）----
/** 左侧目录树（原版 directory8）：固定顺序 + 图标；二级分类来自 /taxonomy */
const TREE = [
  { name: '用户研究与评测', icon: 'users' }, { name: '设计规范', icon: 'ruler' },
  { name: '设计架构', icon: 'network' }, { name: '业务知识', icon: 'database' }, { name: '设计方法与实践', icon: 'git-branch' }
]
const cats = ref([])
const subsOf = name => cats.value.find(c => c.name === name)?.subcategories || []
/** 原版：只展开当前文章所属的一级分类，列出其全部二级分类，当前二级高亮；不列文章 */
const openCat = ref('')

// ---- 操作按钮（先做样式与交互，不调接口）----
const dlg = ref('')           // cite | share | sample | feedback | revise
const citeText = computed(() => {
  const a = article.value; if (!a) return ''
  const s = a.scope
  const lines = [`${a.id} ${version.value} · ${a.title}`,
    `适用范围：${{ company: '公司', domain: '领域', project: '项目' }[s.level]}${s.project_id ? ' ' + s.project_id : ''} · ${s.version} · ${s.context}`,
    a.overview, `场景：${a.scenario}`]
  if (a.boundary) lines.push(`边界：${a.boundary}`)
  if (rules.value.length) lines.push('规则：' + rules.value.map(r => `${r.id} ${r.when} → ${r.then}`).join('\n'))
  lines.push(`来源：${a.evidence.map(e => `${e.id} ${e.kind}（${e.locator}）`).join('；')}`)
  return lines.join('\n')
})
/** 分享链接：由 router.resolve 生成，自动适配 base 子路径与路由模式 */
const shareLink = computed(() => article.value ? location.origin + router.resolve(`/articles/${article.value.id}`).href : '')
const feedback = ref({ text: '', shared: true })
const revise = ref({ reason: '', change: '' })
const copied = ref(false)
const copy = async (text) => {
  try { await navigator.clipboard.writeText(text) } catch {
    const ta = document.createElement('textarea'); ta.value = text; document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove()
  }
  copied.value = true; setTimeout(() => (copied.value = false), 2000)
}
const submitFeedback = () => { window.__toast?.('反馈已记录（演示，未提交）'); dlg.value = ''; feedback.value = { text: '', shared: true } }
const submitRevise = () => { window.__toast?.('修订草稿已保存（演示，未提交）'); dlg.value = ''; revise.value = { reason: '', change: '' } }

// ---- 本页目录（原版 toc8：模块 + 关联知识跳转）----
const sections = computed(() => {
  const a = article.value; if (!a) return []
  const s = [{ id: 's-scope', title: '适用范围' }, { id: 's-body', title: '知识正文' }]
  if (a.examples.length || a.resources.length) s.push({ id: 's-example', title: '用法示例' })
  s.push({ id: 's-source', title: '资料来源' }, { id: 's-cite', title: '引用与版本' })
  if (related.value.length) s.push({ id: 's-related', title: '关联知识' })
  return s
})
const jump = id => document.getElementById(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' })
/** 本页目录滚动高亮（原版 .now8）：观察各模块，进入视口的那个标为当前 */
/** 详情页顶部操作按钮行（引用知识/分享/场景验证/反馈/发起修订）：改 false 可隐藏 */
const showActions = ref(true)
const showSkills = ref(true)
const nowSec = ref(sections.value[0]?.id || 's-scope')
let observer = null
function observeSections() {
  observer?.disconnect()
  observer = new IntersectionObserver(entries => {
    for (const e of entries) if (e.isIntersecting) nowSec.value = e.target.id
  }, { rootMargin: '-100px 0px -60% 0px' })
  for (const s of sections.value) { const el = document.getElementById(s.id); if (el) observer.observe(el) }
}
const dateOf = iso => String(iso || '').slice(0, 10)

async function load() {
  loading.value = true
  const rev = route.query.revision ? Number(route.query.revision) : undefined
  try {
    article.value = await getArticle(props.id, rev)
    openCat.value = article.value.category
    ;[rules.value, related.value] = await Promise.all([
      getArticleRules(props.id, article.value.revision),
      listRelated(article.value.id, 4),
      getTaxonomy().then(t => { cats.value = t.categories }).catch(() => [])
    ])
  } catch (e) { error.value = e.message }
  finally { loading.value = false }
  await nextTick(); observeSections()
  window.scrollTo(0, 0)
}
onMounted(load)
/** 同一路由内切换文章（如点同类知识）：组件复用，onMounted 不重跑，必须 watch 参数 */
watch(() => [props.id, route.query.revision], load)
onBeforeUnmount(() => observer?.disconnect())
</script>

<template>
  <div>
    <!-- 面包屑（原版 crumb8） -->
    <div class="crumb8">
      <router-link to="/articles" class="link"><Icon name="chevron-left" :size="14" />返回</router-link>
      <i></i>
      <router-link to="/articles" class="link">知识库</router-link> / {{ article?.category }}<template v-if="article?.subcategory"> / {{ article.subcategory }}</template>
    </div>

    <p v-if="error" class="empty">{{ error }}</p>
    <p v-else-if="loading" class="empty">加载中…</p>

    <div v-else class="article8">
      <!-- 左：知识目录（原版 directory8 dir81） -->
      <aside class="directory8 dir81">
        <div class="dirTitle8 space"><b>知识目录</b></div>
        <router-link to="/articles" class="branch8"><Icon name="library" /><span class="sp">全部知识</span></router-link>
        <div v-for="c in TREE" :key="c.name" class="group81">
          <div class="branchHead81">
            <router-link class="branch8" :class="{ lit8: article?.category === c.name }"
              :to="{ path: '/articles', query: { category: c.name } }" @click="openCat = c.name">
              <Icon :name="c.icon" /><span class="sp">{{ c.name }}</span>
            </router-link>
            <button class="fold" :aria-expanded="openCat === c.name" :aria-label="`展开${c.name}`" @click="openCat = openCat === c.name ? '' : c.name">
              <Icon name="chevron-right" :size="14" />
            </button>
          </div>
          <template v-if="openCat === c.name">
            <router-link v-for="s in subsOf(c.name)" :key="s.name"
              :to="{ path: '/articles', query: { category: c.name, subcategory: s.name } }"
              class="leaf8" :class="{ lit8: article?.category === c.name && article?.subcategory === s.name }">{{ s.name }}</router-link>
          </template>
        </div>
      </aside>

      <!-- 中：正文（原版 #reader8） -->
      <article id="reader8">
        <div class="meta8">
          <StatusBadge :value="article.domain" />
          <span class="sep">　{{ article.category }}<template v-if="article.subcategory"> · {{ article.subcategory }}</template>　·　{{ version }}　·　{{ dateOf(article.updated_at) }}</span>
        </div>
        <h1>{{ article.title }}</h1>
        <div class="by8"><span>{{ article.owner_team }}</span><i></i><span class="mono">{{ article.id }}</span><i></i><StatusBadge :value="article.status" /></div>

        <!-- 操作按钮（原版 docActions8） -->
        <div v-show="showActions" class="row wrap docActions8">
          <button class="action" @click="dlg = 'cite'">
            <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect width="14" height="14" x="8" y="8" rx="2" ry="2"/><path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2"/></svg>
            引用知识
          </button>
          <button class="btn" @click="dlg = 'share'">
            <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/></svg>
            分享
          </button>
          <button class="btn" @click="dlg = 'sample'">
            <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11.5v4a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1v-6a1 1 0 0 1 1-1h2"/><path d="M15 11.5v7a1 1 0 0 1-1 1h-2a1 1 0 0 1-1-1v-11a1 1 0 0 1 1-1h2"/></svg>
            场景验证
          </button>
          <button class="btn" @click="dlg = 'feedback'">
            <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m3 11 18-5v12L3 14v-3z"/><path d="M11.6 16.8a3 3 0 1 1-5.8-1.6"/></svg>
            反馈
          </button>
          <button class="btn" @click="dlg = 'revise'">
            <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.376 3.622a1 1 0 0 1 3.002 3.002L7.368 18.635a2 2 0 0 1-.855.506l-2.872.838a.5.5 0 0 1-.62-.62l.838-2.872a2 2 0 0 1 .506-.854z"/></svg>
            发起修订
          </button>
          <button class="tool" title="收藏（即将支持）" aria-label="收藏" disabled>
            <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="m19 21-7-4-7 4V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v16z"/></svg>
          </button>
        </div>

        <!-- 01 适用范围 -->
        <section id="s-scope"><h2>适用范围</h2>
          <p class="text8">{{ article.overview }}</p>
          <dl class="desc8">
            <dt>场景</dt><dd>{{ article.scenario }}</dd>
            <dt>适用边界</dt><dd>{{ article.boundary || '未提供' }}</dd>
            <dt>范围与版本</dt><dd>{{ { company: '公司', domain: '领域', project: '项目' }[article.scope.level] }}<template v-if="article.scope.project_id"> {{ article.scope.project_id }}</template> · {{ article.scope.version }} · {{ article.scope.context }}</dd>
            <dt>设计原理</dt><dd>{{ article.rationale || '—' }}<template v-if="article.rationale_type">（{{ article.rationale_type }}）</template></dd>
            <dt>材料解读</dt><dd>{{ article.interpretation || '—' }}</dd>
          </dl>
        </section>

        <!-- 02 知识正文：规则表（原版由同修订规则拼装） -->
        <section id="s-body"><h2>知识正文</h2>
          <EmptyState v-if="!rules.length" msg="本篇为纯观察，暂无规则（文档：纯观察仍有价值）" />
          <table v-else class="rules-table">
            <thead><tr><th style="width:96px">编号</th><th>条件与对象</th><th>要求、参数及例外</th><th style="width:120px">状态 / 用途</th></tr></thead>
            <tbody>
              <tr v-for="r in rules" :key="r.id" @click="$router.push(`/rules/${r.id}`)">
                <td class="mono">{{ r.id.split('-R').slice(1).length ? 'R' + r.id.split('-R')[1] : r.id }}</td>
                <td><b>{{ r.when }}</b><div class="mut">{{ r.target }}</div></td>
                <td>{{ r.then }}<div v-if="r.exception" class="mut">例外：{{ r.exception }}</div></td>
                <td><StatusBadge :value="r.status" /><div class="mut">{{ r.use }}</div></td>
              </tr>
            </tbody>
          </table>
          <p v-if="rules.length" class="mut" style="margin-top:10px">用例与执行记录在规则详情页查看。</p>
        </section>

        <!-- 03 用法示例 -->
        <section v-if="article.examples.length || article.resources.length" id="s-example"><h2>用法示例</h2>
          <div class="text8">
            <p v-for="x in article.examples" :key="x">{{ x }}</p>
            <p v-for="x in article.resources" :key="x" class="mut">资源：{{ x }}</p>
          </div>
        </section>

        <!-- 04 资料来源（原版 sourceBox：证据表 + 待确认） -->
        <section id="s-source"><h2>资料来源</h2>
          <div class="sourceBox">
            <summary>证据表 · {{ article.evidence.length }} 条<span class="mut">短编号仅本篇内有效</span></summary>
            <div class="src-list">
              <div v-for="e in article.evidence" :key="e.id" class="src">
                <div class="kv"><span class="pill">{{ e.id }}</span><span class="mut">{{ e.kind }} · {{ e.locator }}</span></div>
                <p class="ktext">“{{ e.excerpt }}”</p>
              </div>
            </div>
            <h3 style="margin-top:14px">待确认事项</h3>
            <p v-if="!article.gaps.length" class="mut">无</p>
            <p v-for="g in article.gaps" :key="g" class="ktext">· {{ g }}</p>
          </div>
        </section>

        <!-- 05 引用与版本 -->
        <section id="s-cite"><h2>引用与版本</h2>
          <div class="row wrap" style="gap:10px">
            <button class="btn" @click="dlg = 'cite'">引用关系 · {{ rules.length }}</button>
            <button class="btn" @click="jump('s-cite')">版本记录 · {{ article.revision }}</button>
            <button class="btn" @click="copy(citeText); ">导出</button>
          </div>
          <div class="version81" style="margin-top:12px">当前修订 r{{ article.revision }} · 方案版本 {{ article.scope.version }} · 更新于 {{ dateOf(article.updated_at) }}</div>
        </section>

        <!-- 06 关联知识 -->
        <section v-if="related.length" id="s-related"><h2>关联知识</h2>
          <router-link v-for="r in related" :key="r.id" :to="`/articles/${r.id}`" class="item">
            <div class="sp"><b>{{ r.title }}</b><div class="mut">{{ r.subcategory || r.category }} · {{ r.scope.project_id }}</div></div>
            <Icon name="chevron-right" :size="16" />
          </router-link>
        </section>
      </article>

      <!-- 右：三组目录（原版 toc8：本页目录 / 关联 Skill / 同类知识，hr 分隔） -->
      <div class="toc8">
        <strong>本页目录</strong>
        <button v-for="s in sections" :key="s.id" class="btn" :class="{ now8: nowSec === s.id }" @click="jump(s.id)">{{ s.title }}</button>

        <template v-if="showSkills">  <!-- 上游 V2 数据暂无 Skill 实体，当前显示「暂无关联」；有数据后接入 GET /api/v1/skills?article_id=… -->
        <hr><strong>关联 Skill</strong>
        <p class="mut">暂无关联</p>
        </template>

        <hr><strong>同类知识</strong>
        <button v-for="r in related.slice(0, 3)" :key="r.id" class="btn" @click="$router.push(`/articles/${r.id}`)">{{ r.title }}</button>
      </div>
    </div>

    <!-- ======== 弹窗 ======== -->
    <!-- 引用知识 -->
    <Dialog :open="dlg === 'cite'" @close="dlg = ''" title="引用知识">
      <label>当前引用内容<textarea readonly rows="9" class="clip" :value="citeText"></textarea></label>
      <small>复制后可粘贴到设计需求或评审记录。</small>
      <template #foot>
        <button class="btn" @click="dlg = ''">取消</button>
        <button class="action" @click="copy(citeText)"><span v-if="copied">已复制</span><span v-else>复制引用</span></button>
      </template>
    </Dialog>
    <!-- 分享 -->
    <Dialog :open="dlg === 'share'" @close="dlg = ''" title="分享知识">
      <b>{{ article?.title }}</b>
      <textarea rows="3" readonly class="clip" :value="shareLink"></textarea>
      <small>链接指向最新版本，仅对拥有站点访问权限的人有效。</small>
      <template #foot>
        <button class="btn" @click="dlg = ''">取消</button>
        <button class="action" @click="copy(shareLink)"><span v-if="copied">已复制</span><span v-else>复制链接</span></button>
      </template>
    </Dialog>
    <!-- 场景验证 -->
    <Dialog :open="dlg === 'sample'" @close="dlg = ''" title="场景验证">
      <p class="mut">用本篇规则核对你手上的场景：</p>
      <label>场景描述<textarea rows="4" v-model="revise.reason" placeholder="例：云服务单次异步请求，希望超过 300 ms 才显示加载"></textarea></label>
      <div class="notice">当前为演示交互，未调用验证程序。接入后：按规则 <span class="mono">checks</span> 逐条执行，返回 通过 / 不通过 / 无法判断。</div>
      <template #foot>
        <button class="btn" @click="dlg = ''">取消</button>
        <button class="action" @click="window.__toast?.('验证已排队（演示，未执行）'); dlg = ''">开始验证</button>
      </template>
    </Dialog>
    <!-- 反馈 -->
    <Dialog :open="dlg === 'feedback'" @close="dlg = ''" title="知识反馈">
      <p class="mut">{{ article?.title }} · {{ version }}</p>
      <label>问题描述<textarea rows="5" v-model="feedback.text" maxlength="1600" placeholder="哪个场景遇到了什么问题？希望如何调整？"></textarea></label>
      <label class="row" style="display:flex;gap:8px;align-items:center;font-weight:400"><input type="checkbox" v-model="feedback.shared">允许团队归纳该片段</label>
      <small>只提交上方文字与知识编号。请先删去敏感信息。取消勾选后只保留个人记录。</small>
      <template #foot>
        <button class="btn" @click="dlg = ''">取消</button>
        <button class="action" :disabled="!feedback.text.trim()" @click="submitFeedback">提交反馈</button>
      </template>
    </Dialog>
    <!-- 发起修订（抽屉） -->
    <Dialog :open="dlg === 'revise'" @close="dlg = ''" title="发起修订" mode="drawer">
      <div class="mut">基于 {{ article?.id }} · {{ version }}（r{{ article?.revision }}）创建修订草稿。</div>
      <label>修订原因<textarea rows="3" v-model="revise.reason" placeholder="为什么要改？引用的依据是什么？"></textarea></label>
      <label>调整内容<textarea rows="6" v-model="revise.change" placeholder="写清：哪个条件、改成什么、哪些保持不变"></textarea></label>
      <div class="notice amber">修订会形成新修订号（r{{ (article?.revision || 0) + 1 }}），旧版本保留可回查。</div>
      <template #foot>
        <button class="btn" @click="dlg = ''">取消</button>
        <button class="action" :disabled="!revise.reason.trim() || !revise.change.trim()" @click="submitRevise">保存草稿</button>
      </template>
    </Dialog>
  </div>
</template>

<style scoped>
.directory8 a { text-decoration: none; color: inherit }
.directory8 a:hover { color: var(--b); }
.desc8 { display: grid; grid-template-columns: 88px minmax(0, 1fr); row-gap: 10px; font-size: 14px; line-height: 1.75; margin: 12px 0 0 }
.desc8 dt { color: var(--mut) } .desc8 dd { margin: 0; overflow-wrap: anywhere }
.meta8 { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--mut); flex-wrap: wrap }
.mono { font-variant-numeric: tabular-nums }
.by8 { display: flex; align-items: center; gap: 11px; color: #718098; font-size: 12px; flex-wrap: wrap }
.by8 i { height: 11px; width: 1px; background: #dfe5f0 }
.docActions8 .btn, .docActions8 .action { gap: 6px; font-size: 13px; padding: 0 13px; min-height: 35px; border: 1px solid #dbe2ee; border-radius: 9px; background: #fff; display: inline-flex; align-items: center; cursor: pointer }
.docActions8 .action { background: var(--b); color: #fff; border-color: var(--b); box-shadow: none }
.docActions8 .action:hover { background: #0048d9 }
.docActions8 .btn:hover { background: #f1f5fb; color: var(--b) }
.docActions8 .tool { width: 33px; height: 33px; border: 1px solid #dbe2ee; border-radius: 9px; display: grid; place-items: center }
.docActions8 .i { width: 15px; height: 15px }
.rules-table { width: 100%; border-collapse: collapse; font-size: 14px }
.rules-table th { text-align: left; font-size: 12px; font-weight: 500; color: var(--mut); padding: 10px 12px; border-bottom: 1px solid var(--l) }
.rules-table td { padding: 13px 12px; border-bottom: 1px solid #eef2f7; vertical-align: top; line-height: 1.7 }
.rules-table tbody tr { cursor: pointer } .rules-table tbody tr:hover { background: #f8fbff }
.sourceBox { border: 1px solid var(--l); padding: 13px; border-radius: 12px }
.sourceBox summary { font-size: 13px; font-weight: 500; cursor: pointer; display: flex; gap: 10px; align-items: baseline }
.src + .src { margin-top: 12px; padding-top: 12px; border-top: 1px solid #eef2f7 }
.src .kv { display: flex; gap: 8px; align-items: center }
.ktext { color: #41516a; white-space: pre-wrap; line-height: 1.8; overflow-wrap: anywhere; font-size: 13px; margin-top: 5px }
.item { display: flex; align-items: center; gap: 12px; padding: 16px 4px; border-bottom: 1px solid var(--l); color: inherit; text-decoration: none }
.item:hover { background: #f8fbff } .item:hover b { color: var(--b) }
.item .sp { flex: 1; min-width: 0 } .item b { display: block; font-size: 14px }
.item .mut { margin-top: 4px }
.toc8 hr { border: 0; border-top: 1px solid var(--l); margin: 12px 0 }
.toc8 > .btn { display: block; width: 100%; text-align: left; border: 0; background: none; color: #596b86; font-size: 14px; font-weight: 400; padding: 8px 0; border-radius: 0; min-height: 0; cursor: pointer }
.toc8 > .btn:hover { color: var(--b); background: none }
.toc8 .now8 { color: var(--b); font-weight: 600 }
.toc8 .item:hover { color: var(--b); background: none }
.toc8 .mut { padding: 6px 0 }
.pop :deep(.clip), .clip { width: 100%; font-family: ui-monospace, Menlo, monospace; font-size: 12px; line-height: 1.6; resize: vertical }
.pop label, label { font-size: 13px; display: grid; gap: 7px; font-weight: 500 }
textarea { border: 1px solid #d8e1ef; border-radius: 9px; padding: 9px 11px; font-size: 13px; font-family: inherit; width: 100% }
.notice { background: #f0f6ff; color: #244c80; padding: 13px 16px; border-radius: 11px; font-size: 13px }
.notice.amber { background: #fff7e9; color: #9a570b }
.btn, .action { font: inherit; font-size: 13px; font-weight: 500; min-height: 35px; border-radius: 9px; padding: 0 14px; display: inline-flex; align-items: center; gap: 6px; cursor: pointer }
.btn { border: 1px solid #dbe2ee; background: #fff; color: inherit } .btn:hover { background: #f1f5fb; color: var(--b) }
.action { border: 1px solid var(--b); background: var(--b); color: #fff } .action:hover { background: #0048d9 } .action:disabled { opacity: .48; cursor: not-allowed }
</style>
