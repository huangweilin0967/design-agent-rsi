<script setup>
/** 适用范围：公司/领域/项目 + 版本（原版 by8 风格的行内展示） */
defineProps({ scope: { type: Object, required: true } })
const LV = { company: '公司', domain: '领域', project: '项目' }
</script>

<template>
  <span class="scope-inline">
    <span class="lv">{{ LV[scope.level] || scope.level }}<template v-if="scope.project_id"> · {{ scope.project_id }}</template><template v-else-if="scope.domain"> · {{ scope.domain }}</template></span>
    <span class="ver">{{ scope.version }}</span>
  </span>
</template>

<style scoped>
.scope-inline { display: inline-flex; gap: 7px; align-items: center; }
.lv { color: #3f6293; background: #f0f5fc; padding: 2px 7px; border-radius: 5px; font-size: 12px; }
.ver { color: var(--mut); font-size: 12px; font-variant-numeric: tabular-nums; }
</style>
