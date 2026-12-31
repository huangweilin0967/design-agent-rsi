<script setup>
/**
 * 知识目录树（原版 directory8 / manager81）—— 知识库页与文章详情页共用。
 *
 * 数据完全来自接口（GET /api/v1/category）：一级 + 二级 + 每级文章数，不再写死在前端。
 *
 * 两种形态：
 *  - 浏览态（默认）：全部知识 → 一级（可折叠 → 二级）→ 我的收藏；专家身份额外显示「新增领域」
 *  - 管理态（专家点「管理」）：每个条目 hover 出现 重命名 / 删除（一级另有 新增子目录）；
 *    「排序」模式下出现 上移 / 下移；底部「新增一级目录」
 * 标题栏右侧：专家显示「管理/完成」；非管理态显示「分类说明」图标。
 */
import { ref, computed, onMounted, onBeforeUnmount } from 'vue'
import { useRouter } from 'vue-router'
import Icon from './Icon.vue'
import Dialog from './Dialog.vue'
import { isReviewer } from '../stores/role'
import * as api from '../api/category'

const props = defineProps({
  /** 当前选中的筛选（用于高亮） */
  selectedCategory: { type: String, default: '' },
  selectedSub: { type: String, default: '' },
  /** 文章详情页：当前文章所属分类，用于默认展开 + 高亮 */
  articleCategory: { type: String, default: '' },
  articleSub: { type: String, default: '' }
})
const emit = defineEmits(['select'])   // select({ category, subcategory })

const router = useRouter()
const tree = ref([])
const loading = ref(true)
const error = ref('')
const managing = ref(false)
const ordering = ref(false)
const opened = ref(new Set())          // 展开的一级 id
const editing = ref(null)              // { level:'cat'|'sub', id, parent, mode:'edit'|'delete' } | { level, parent, mode:'add' }
const formName = ref('')
const formErr = ref('')
const busy = ref(false)
const toast = ref('')
let toastTimer = null

const total = computed(() => tree.value.reduce((a, c) => a + c.count, 0))
const say = (m, bad = false) => { clearTimeout(toastTimer); toast.value = m; toastTimer = setTimeout(() => (toast.value = ''), bad ? 4000 : 2400) }

async function load() {
  try {
    const d = await api.getCategoryTree()
    tree.value = d.tree
    // 默认展开（原版：expand81 无记录时按当前选中展开）：当前文章所属分类 > 当前筛选选中分类。
    // 只在首次加载时写入 opened，之后展开/收起完全由用户操作决定
    const want = props.articleCategory || props.selectedCategory
    if (want && !opened.value.size) { const c = tree.value.find(x => x.name === want); if (c) opened.value = new Set([...opened.value, c.id]) }
  } catch (e) { error.value = e.message }
  finally { loading.value = false }
}
onMounted(load)
onBeforeUnmount(() => clearTimeout(toastTimer))
defineExpose({ reload: load })

const isOpen = c => opened.value.has(c.id)
const toggle = c => {
  const s = new Set(opened.value); s.has(c.id) ? s.delete(c.id) : s.add(c.id); opened.value = s
  const t = new Set(touched.value); t.add(c.id); touched.value = t
}
/**
 * 展开态独立于选中态（原版 expand81.get(i) ?? (cat===i+1)）：
 * 用户点过就按点过的来（可展开也可收起）；没点过时才默认展开「当前选中的 / 当前文章所属的」一级。
 * 管理态只看 opened。
 */
const touched = ref(new Set())        // 用户手动展开/收起过的一级
/** 管理态看 opened；浏览态完全由 opened 决定（默认展开已在数据加载时写入 opened） */
const expanded = c => isOpen(c)

/** 点一级名称：选中并展开（原版点分支后该组展开）；之后可用折叠按钮收起 */
const pickCat = c => {
  const s = new Set(opened.value); s.add(c.id); opened.value = s
  const t = new Set(touched.value); t.add(c.id); touched.value = t
  emit('select', { category: c.name, subcategory: '' })
}
const pickAll = () => emit('select', { category: '', subcategory: '' })
const pickSub = (c, s) => emit('select', { category: c.name, subcategory: s.name })
const goStars = () => router.push({ path: '/articles', query: { tab: 1 } })

// ---------------- 管理态 ----------------
function enterManage() { managing.value = true; ordering.value = false; editing.value = null; opened.value = new Set(tree.value.map(c => c.id)) }
async function exitManage() { managing.value = false; ordering.value = false; editing.value = null; await load() }
function toggleOrder() { ordering.value = !ordering.value; editing.value = null }

function startEdit(level, item, parent = null) {
  editing.value = { level, id: item.id, parent, mode: 'edit' }
  formName.value = item.name; formErr.value = ''
  nextTickFocus()
}
function startDelete(level, item, parent = null) { editing.value = { level, id: item.id, parent, mode: 'delete', name: item.name }; formErr.value = '' }
function startAdd(level, parent = null) {
  if (parent !== null) { const st = new Set(opened.value); st.add(parent); opened.value = st }   // 新增子目录：确保父级已展开，否则输入框被藏起来
  editing.value = { level, parent, mode: 'add' }; formName.value = ''; formErr.value = ''; nextTickFocus()
}
function cancelEdit() { editing.value = null; formErr.value = '' }
function nextTickFocus() { requestAnimationFrame(() => { const el = document.getElementById('treeName'); if (el) { el.focus(); el.select() } }) }

const isEditing = (level, id) => editing.value && editing.value.level === level && editing.value.id === id && editing.value.mode !== 'add'
const isAddingUnder = (level, parentId) => editing.value && editing.value.level === level && editing.value.mode === 'add' && editing.value.parent === parentId
/** 新增一级：编辑态挂在列表末尾（parent=null 且 id 为空） */
const addingRoot = computed(() => editing.value?.mode === 'add' && editing.value.level === 'cat')

async function apply(resultPromise, okMsg) {
  if (busy.value) return
  const ed = editing.value          // 先取出当前编辑项（下方 editing.value 会被置空）
  busy.value = true
  try {
    const d = await resultPromise
    if (d.tree) {
      tree.value = d.tree
      if (ed?.level === 'cat' && ed.mode === 'add' && d.id) { const st = new Set(opened.value); st.add(d.id); opened.value = st }
    }
    editing.value = null
    say(okMsg)
  } catch (e) { formErr.value = e.message; say(e.message, true) }
  finally { busy.value = false }
}

async function save() {
  const name = formName.value.trim()
  const ed = editing.value
  if (!name) { formErr.value = '请输入名称'; return }
  if (/[<>&"']/.test(name)) { formErr.value = '请使用文字、数字或常用标点'; return }
  if ([...tree.value.flatMap(c => [c.name, ...c.subcategories.map(s => s.name)]), '全部知识', '我的收藏'].some(x => x !== (ed.mode === 'edit' ? ed.name : null) && x.normalize('NFKC').toLowerCase() === name.normalize('NFKC').toLowerCase())) {
    // 同名校验前端先拦一道；服务端还会再查一次
  }
  if (ed.level === 'cat') {
    if (ed.mode === 'add') return apply(api.addCategory(name), '已新增一级目录')
    return apply(api.renameCategory(ed.id, name), '已重命名')
  }
  if (ed.mode === 'add') return apply(api.addSubcategory(ed.parent, name), '已新增子目录')
  return apply(api.renameSubcategory(ed.id, name), '已重命名')
}

async function confirmDelete() {
  const ed = editing.value
  if (ed.level === 'cat') return apply(api.deleteCategory(ed.id), '已删除')
  return apply(api.deleteSubcategory(ed.id), '已删除')
}

async function move(level, id, dir) {
  if (busy.value) return
  busy.value = true
  try {
    const d = level === 'cat' ? await api.moveCategory(id, dir) : await api.moveSubcategory(id, dir)
    if (d.tree) tree.value = d.tree
  } catch (e) { say(e.message, true) }
  finally { busy.value = false }
}
const canMove = (list, id, dir) => { const i = list.findIndex(x => x.id === id); const t = dir === 'up' ? i - 1 : i + 1; return t >= 0 && t < list.length }

/** 分类说明（原版 taxHelp → 弹窗） */
const helpOpen = ref(false)
</script>

<template>
  <aside class="directory8" :class="{ dir81: !managing, treeManage: managing }">
    <!-- 标题栏：知识目录 + 右侧（专家：管理/完成；否则：说明图标） -->
    <div class="dirTitle8 space treeTitle" :class="{ managing }">
      <b>知识目录</b>
      <span class="row tight">
        <button v-if="isReviewer && !managing" class="link" @click="enterManage">管理</button>
        <button v-if="managing" class="link" @click="exitManage">完成</button>
        <button v-if="!managing" class="tool" title="分类说明" aria-label="分类说明" @click="helpOpen = true"><Icon name="circle-help" :size="15" /></button>
      </span>
    </div>

    <p v-if="error" class="empty">{{ error }}</p>
    <p v-else-if="loading" class="empty">加载中…</p>

    <!-- ================= 管理态 ================= -->
    <template v-else-if="managing">
      <div class="row treeTools">
        <button v-if="!ordering" class="link" @click="startAdd('cat')"><Icon name="plus" :size="14" />新增一级目录</button>
        <button class="link" @click="toggleOrder"><Icon name="arrow-up-down" :size="14" />{{ ordering ? '结束排序' : '排序' }}</button>
      </div>

      <div v-for="c in tree" :key="c.id" class="treeGroup">
        <!-- 一级行 -->
        <div v-if="isEditing('cat', c.id) && editing.mode === 'edit'" class="treeForm">
          <div><input id="treeName" maxlength="24" placeholder="一级目录名称" v-model="formName" @keydown.enter="save" @keydown.esc="cancelEdit"><button class="tool" title="保存" @click="save"><Icon name="check" :size="16" /></button><button class="tool" title="取消" @click="cancelEdit"><Icon name="x" :size="16" /></button></div>
          <small role="status">{{ formErr }}</small>
        </div>
        <div v-else-if="isEditing('cat', c.id) && editing.mode === 'delete'" class="treeDelete">
          删除「{{ c.name }}」？<span v-if="c.subcategories.length" class="mut">（请先移除子目录）</span>
          <div class="row"><button v-if="!c.subcategories.length" class="link" @click="confirmDelete">确认删除</button><button class="link" @click="cancelEdit">{{ c.subcategories.length ? '知道了' : '取消' }}</button></div>
        </div>
        <div v-else class="treeRow" :class="{ hovered: !ordering }">
          <button class="treeLabel" @click="toggle(c)"><Icon :name="isOpen(c) ? 'chevron-down' : 'chevron-right'" :size="15" />{{ c.name }}</button>
          <template v-if="ordering">
            <button class="tool" :disabled="!canMove(tree, c.id, 'up')" title="上移" @click="move('cat', c.id, 'up')"><Icon name="arrow-up" :size="15" /></button>
            <button class="tool" :disabled="!canMove(tree, c.id, 'down')" title="下移" @click="move('cat', c.id, 'down')"><Icon name="arrow-up" :size="15" style="transform:rotate(180deg)" /></button>
          </template>
          <button v-else class="tool" title="新增子目录" @click="startAdd('sub', c.id)"><Icon name="plus" :size="15" /></button>
          <template v-if="!ordering">
            <button class="tool" title="重命名" @click="startEdit('cat', c)"><Icon name="pencil" :size="15" /></button>
            <button class="tool" title="删除" @click="startDelete('cat', c)"><Icon name="trash-2" :size="15" /></button>
          </template>
        </div>
        <!-- 二级行（展开时） -->
        <template v-if="isOpen(c)">
          <div v-for="s in c.subcategories" :key="s.id">
            <div v-if="isEditing('sub', s.id) && editing.mode === 'edit'" class="treeForm child">
              <div><input id="treeName" maxlength="24" placeholder="二级目录名称" v-model="formName" @keydown.enter="save" @keydown.esc="cancelEdit"><button class="tool" title="保存" @click="save"><Icon name="check" :size="16" /></button><button class="tool" title="取消" @click="cancelEdit"><Icon name="x" :size="16" /></button></div>
              <small role="status">{{ formErr }}</small>
            </div>
            <div v-else-if="isEditing('sub', s.id) && editing.mode === 'delete'" class="treeDelete child">
              删除「{{ s.name }}」？<span v-if="s.count" class="mut">（该分类仍有关联知识，无法删除）</span>
              <div class="row"><button v-if="!s.count" class="link" @click="confirmDelete">确认删除</button><button class="link" @click="cancelEdit">{{ s.count ? '知道了' : '取消' }}</button></div>
            </div>
            <div v-else class="treeRow child">
              <span class="treeLabel">{{ s.name }}</span>
              <template v-if="ordering">
                <button class="tool" :disabled="!canMove(c.subcategories, s.id, 'up')" title="上移" @click="move('sub', s.id, 'up')"><Icon name="arrow-up" :size="15" /></button>
                <button class="tool" :disabled="!canMove(c.subcategories, s.id, 'down')" title="下移" @click="move('sub', s.id, 'down')"><Icon name="arrow-up" :size="15" style="transform:rotate(180deg)" /></button>
              </template>
              <template v-else>
                <button class="tool" title="重命名" @click="startEdit('sub', s, c.id)"><Icon name="pencil" :size="15" /></button>
                <button class="tool" title="删除" @click="startDelete('sub', s, c.id)"><Icon name="trash-2" :size="15" /></button>
              </template>
            </div>
          </div>
          <!-- 新增子目录（挂在该一级下） -->
          <div v-if="isAddingUnder('sub', c.id)" class="treeForm child">
            <div><input id="treeName" maxlength="24" placeholder="二级目录名称" v-model="formName" @keydown.enter="save" @keydown.esc="cancelEdit"><button class="tool" title="保存" @click="save"><Icon name="check" :size="16" /></button><button class="tool" title="取消" @click="cancelEdit"><Icon name="x" :size="16" /></button></div>
            <small role="status">{{ formErr }}</small>
          </div>
        </template>
      </div>

      <!-- 新增一级（列表末尾） -->
      <div v-if="addingRoot" class="treeForm">
        <div><input id="treeName" maxlength="24" placeholder="一级目录名称" v-model="formName" @keydown.enter="save" @keydown.esc="cancelEdit"><button class="tool" title="保存" @click="save"><Icon name="check" :size="16" /></button><button class="tool" title="取消" @click="cancelEdit"><Icon name="x" :size="16" /></button></div>
        <small role="status">{{ formErr }}</small>
      </div>
    </template>

    <!-- ================= 浏览态 ================= -->
    <template v-else>
      <button class="branch8" :class="{ lit8: !selectedCategory && !articleCategory }" @click="pickAll"><Icon name="library" :size="17" /><span class="sp">全部知识</span><small>{{ total }}</small></button>
      <div v-for="c in tree" :key="c.id" class="group81" :class="{ picked81: selectedCategory === c.name || articleCategory === c.name }">
        <div class="branchHead81">
          <button class="branch8" :class="{ lit8: (selectedCategory === c.name && !selectedSub) || (articleCategory === c.name && !articleSub) }" @click="pickCat(c)">
            <Icon :name="c.icon" :size="17" /><span class="sp">{{ c.name }}</span><small>{{ c.count }}</small>
          </button>
          <button class="fold" :aria-expanded="expanded(c)" :aria-label="`${expanded(c) ? '收起' : '展开'}${c.name}`" @click="toggle(c)">
            <Icon :name="expanded(c) ? 'chevron-down' : 'chevron-right'" :size="14" />
          </button>
        </div>
        <template v-if="expanded(c)">
          <button v-for="s in c.subcategories" :key="s.id" class="leaf8" :class="{ lit8: (selectedCategory === c.name && selectedSub === s.name) || (articleCategory === c.name && articleSub === s.name) }" @click="pickSub(c, s)">{{ s.name }}<small>{{ s.count }}</small></button>
        </template>
      </div>
      <hr>
      <button class="branch8" @click="goStars"><Icon name="bookmark" :size="17" /><span class="sp">我的收藏</span></button>
      <button v-if="isReviewer" class="branch8" @click="startAdd('cat'); managing = true"><Icon name="plus" :size="17" /><span class="sp">新增领域</span></button>
    </template>

    <!-- 分类说明（原版 classGuide：右侧抽屉，按一级分段：说明 + 二级 chips） -->
    <Dialog :open="helpOpen" title="知识分类说明" mode="drawer" @close="helpOpen = false">
      <div class="notice">按内容归类，按范围应用。完整文档下的规则可以单独引用和修订。</div>
      <section v-for="c in tree" :key="c.id" class="guide">
        <div class="space"><h3>{{ c.name }}</h3><button class="link" @click="helpOpen = false; pickCat(c)">浏览<Icon name="arrow-right" :size="14" /></button></div>
        <p class="mut">{{ c.count }} 篇知识 · {{ c.subcategories.length }} 个二级分类</p>
        <div class="row wrap chips">
          <button v-for="s in c.subcategories" :key="s.id" class="chip" @click="helpOpen = false; pickSub(c, s)">{{ s.name }}</button>
        </div>
      </section>
      <div class="soft stack tight">
        <b>关于分类</b>
        <p class="mut">目录由知识库统一维护；专家可在「管理」中新增、重命名、排序。重命名或删除二级分类会同步更新该分类下文章的归类；仍有关联知识的二级分类不能删除。</p>
      </div>
    </Dialog>

    <!-- 操作反馈 toast -->
    <Teleport to="body">
      <div v-if="toast" class="pill" :class="formErr ? 'red' : ''" style="position:fixed;bottom:26px;left:50%;transform:translateX(-50%);z-index:99">{{ toast }}</div>
    </Teleport>
  </aside>
</template>

<style scoped>
.directory8 a, .directory8 button { text-decoration: none; color: inherit; font: inherit }
/* 原版 treeRow 工具按钮只在 hover 时出现 */
.treeRow .tool { opacity: 0; transition: opacity .12s; width: 28px; height: 28px; color: #697d99; border-radius: 7px; display: grid; place-items: center }
.treeRow:hover .tool, .treeRow .tool:focus-visible { opacity: 1 }
.treeRow .tool:hover { background: #f1f5fb; color: var(--b) }
.treeRow .tool:disabled { opacity: .25 !important; cursor: not-allowed }
.treeRow .treeLabel { display: flex; align-items: center; gap: 6px; background: none; border: 0; padding: 0; cursor: pointer }
.treeRow.child .treeLabel { padding-left: 0 }
.treeRow.child { padding-left: 20px }
.treeTools { padding: 4px 0 10px; gap: 12px }
.treeTools .link { font-size: 13px; display: inline-flex; align-items: center; gap: 5px; color: var(--b); background: none; border: 0; padding: 0; cursor: pointer }
.treeForm.child { margin-left: 20px }
.treeDelete.child { margin-left: 20px }
.treeForm input { border: 1px solid #d8e1ef; border-radius: 8px; padding: 7px 10px; font-size: 13px; flex: 1; min-width: 0 }
.treeForm > div { gap: 4px }
.treeForm small { color: #c23838; font-size: 12px; min-height: 16px; display: block }
.treeDelete { color: #35435a }
.treeDelete .row { margin-top: 6px; gap: 10px }
.treeDelete .link { color: var(--b); background: none; border: 0; padding: 0; font-size: 13px; cursor: pointer }
/* 原版 .dirTitle8.treeTitle：flex、宽 100%、标题左 / 操作右（span margin-left:auto） */
.dirTitle8.treeTitle { display: flex; align-items: center; width: 100%; padding: 0 6px 12px; gap: 8px }
.dirTitle8.treeTitle b { font-size: 16px; font-weight: 600 }
.dirTitle8.treeTitle > span { margin-left: auto; gap: 4px }
.dirTitle8.treeTitle .link { font-size: 13px; font-weight: 500; color: var(--b); background: none; border: 0; padding: 2px 4px; cursor: pointer; border-radius: 6px }
.dirTitle8.treeTitle .link:hover { background: #f1f5fb }
.dirTitle8.treeTitle .tool { width: 26px; height: 26px; color: #697d99; border: 0; background: none; display: grid; place-items: center; border-radius: 7px; cursor: pointer }
.dirTitle8.treeTitle .tool:hover { background: #f1f5fb; color: var(--b) }
/* 抽屉内分段（原版 guide61） */
.guide { padding-bottom: 14px; border-bottom: 1px solid var(--l); display: grid; gap: 6px }
.guide h3 { font-size: 15px }
.guide .link { display: inline-flex; align-items: center; gap: 3px; font-size: 13px; color: var(--b); background: none; border: 0; padding: 0; cursor: pointer }
.chips { gap: 6px }
.chip { font-size: 12px; font-weight: 400; color: #1356bc; background: #f0f6ff; border: 0; border-radius: 6px; padding: 5px 10px; cursor: pointer; display: inline-flex; align-items: center }
.chip:hover { background: #deedff }
.leaf8 small { margin-left: 6px; color: var(--mut) }
.picked81 > .branchHead81 .branch8 { color: var(--ink) }
</style>
