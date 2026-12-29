<script setup>
import { computed, watch } from 'vue'

/** 分页器（V2 补充样式 .pager，token 沿用原版） */
const props = defineProps({
  page: { type: Number, required: true },
  total: { type: Number, required: true },
  pageSize: { type: Number, default: 20 }
})
const emit = defineEmits(['update:page'])
const pageCount = computed(() => Math.max(1, Math.ceil(props.total / props.pageSize)))
const pages = computed(() => {
  const cur = props.page, n = pageCount.value, out = []
  const start = Math.max(1, Math.min(cur - 2, n - 4)), end = Math.min(n, start + 4)
  for (let i = start; i <= end; i++) out.push(i)
  return out
})
watch(pageCount, n => { if (props.page > n) emit('update:page', 1) })
const go = p => { if (p >= 1 && p <= pageCount.value && p !== props.page) emit('update:page', p) }
</script>

<template>
  <div class="pager">
    <span>共 {{ total }} 条 · {{ page }}/{{ pageCount }} 页</span>
    <button :disabled="page <= 1" @click="go(page - 1)" aria-label="上一页">‹</button>
    <button v-for="p in pages" :key="p" :class="{ cur: p === page }" @click="go(p)">{{ p }}</button>
    <button :disabled="page >= pageCount" @click="go(page + 1)" aria-label="下一页">›</button>
  </div>
</template>
