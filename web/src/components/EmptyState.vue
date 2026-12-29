<script setup>
defineProps({ msg: { type: String, default: '暂无数据' }, loading: Boolean })
</script>

<template>
  <div v-if="loading" class="empty">加载中…</div>
  <div v-else class="empty">
    <p>{{ msg }}</p>
  </div>
</template>
