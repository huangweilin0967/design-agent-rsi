import { reactive, computed } from 'vue'

/**
 * 角色状态（原版 roles = ['设计师','专家']）：全局唯一来源，供顶栏、知识库目录树等读取。
 * 持久化到 localStorage，刷新后保持；原版把角色存在整个应用状态里，这里拆成独立 store。
 */
const ROLES = ['设计师', '专家']
const KEY = 'ux-knowledge.role'

const state = reactive({ roleIndex: 0 })
try {
  const saved = Number(localStorage.getItem(KEY))
  if (saved === 0 || saved === 1) state.roleIndex = saved
} catch { /* 隐私模式等读不到：用默认设计师 */ }

function persist() {
  try { localStorage.setItem(KEY, String(state.roleIndex)) } catch { /* 忽略 */ }
}

export const role = computed(() => ROLES[state.roleIndex])
export const isReviewer = computed(() => state.roleIndex === 1)   // 原版 reviewer()：专家身份
export const ROLES_LIST = ROLES

/** 切换到指定角色（越界忽略），返回是否发生了变化 */
export function setRole(i) {
  if (i !== 0 && i !== 1) return false
  if (state.roleIndex === i) return false
  state.roleIndex = i
  persist()
  return true
}
export function toggleRole() { return setRole(state.roleIndex === 0 ? 1 : 0) }
