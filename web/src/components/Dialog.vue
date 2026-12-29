<script setup>
/**
 * 通用弹窗（复刻原版 pop/drawer）
 *  - mode="drawer"：右侧抽屉（原版 dialog.drawer），用于表单类
 *  - 默认：居中对话框（原版 dialog 560px）
 *  - Esc / 点遮罩 / 关闭按钮 均可关闭
 */
import { ref, watch, onMounted, onBeforeUnmount, nextTick } from 'vue'
const props = defineProps({
  open: Boolean, title: String, mode: { type: String, default: 'center' }, width: { type: Number, default: 560 }
})
const emit = defineEmits(['close'])
const el = ref(null)
// 用 showModal() 打开：才能得到 ::backdrop（点遮罩关闭）与原生 Esc（cancel 事件）
watch(() => props.open, async v => { await nextTick(); if (v && el.value && !el.value.open) el.value.showModal() }, { immediate: true })
const onCancel = e => { e.preventDefault(); emit('close') }
const onBackdrop = e => { if (e.target === el.value) emit('close') }   // 点在 dialog 自身（即 backdrop 区域）
onBeforeUnmount(() => { if (el.value?.open) el.value.close() })
</script>

<template>
  <Teleport to="body">
    <dialog v-if="open" ref="el" class="pop" :class="mode" :style="mode !== 'drawer' ? { width: width + 'px' } : {}" @cancel="onCancel" @click="onBackdrop">
      <div class="dialoghead space"><h2>{{ title }}</h2>
        <button class="tool" aria-label="关闭" @click="emit('close')">
          <svg class="i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M18 6 6 18M6 6l12 12"/></svg>
        </button>
      </div>
      <div class="dialogbody stack"><slot /></div>
      <div v-if="$slots.foot" class="dialogfoot row wrap"><slot name="foot" /></div>
    </dialog>
  </Teleport>
</template>

<style scoped>
.pop { padding: 0; border: 0; border-radius: 18px; max-height: 90dvh; max-width: 94vw; color: inherit; box-shadow: 0 28px 90px #18295735 }
.pop::backdrop { background: #12294940; backdrop-filter: blur(1px) }
.pop.drawer { margin: 0 0 0 auto; inset: 0 0 0 auto; max-width: 100vw; max-height: 100dvh; height: 100dvh; width: 590px; border-radius: 0; overflow: hidden; display: flex; flex-direction: column }
.pop.drawer .dialogbody { overflow: auto; flex: 1; padding: 22px 25px }
.pop.drawer .dialoghead, .pop.drawer .dialogfoot { padding: 16px 25px; flex-shrink: 0 }
</style>
