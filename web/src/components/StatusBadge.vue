<script setup>
import { computed } from 'vue'

/** 原版 pill 徽标：候选/待处理 → amber；可用/通过 → 默认蓝；归档/暂停/无法判断 → gray；不通过 → red */
const props = defineProps({ value: { type: String, required: true } })
const TONE = {
  候选: 'amber', 待处理: 'amber', 待比对: 'amber', 未执行: 'amber',
  可用: '', 通过: '',
  已归档: 'gray', 暂停: 'gray', 无法判断: 'gray',
  不通过: 'red'
}
const tone = computed(() => TONE[props.value] ?? 'gray')
</script>

<template>
  <span class="pill" :class="tone">{{ value }}</span>
</template>
