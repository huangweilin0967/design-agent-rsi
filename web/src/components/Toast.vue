<script setup>
/**
 * 原版 toast：底部居中深色胶囊，2.7s 自动消失。
 * 用法：const { toast } = useToast(); toast('导入成功')
 */
import { ref, onMounted, onBeforeUnmount } from 'vue'

const msg = ref('')
const visible = ref(false)
let timer = null

function show(text, ms = 2700) {
  clearTimeout(timer)
  msg.value = text
  visible.value = true
  timer = setTimeout(() => { visible.value = false }, ms)
}

onMounted(() => { window.__toast = show })
onBeforeUnmount(() => { clearTimeout(timer); delete window.__toast })

defineExpose({ show })
</script>

<template>
  <Teleport to="body">
    <div id="toast" role="status" aria-live="polite" :style="{ display: visible ? 'block' : 'none' }">{{ msg }}</div>
  </Teleport>
</template>
