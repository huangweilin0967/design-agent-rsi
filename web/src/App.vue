<script setup>
import { computed } from 'vue'
import { useRoute } from 'vue-router'
import TopNav from './components/TopNav.vue'
import Toast from './components/Toast.vue'

const route = useRoute()
/** 原版布局：首页 hero 全宽（front8 无宽度约束），其余页面 main.page 居中 */
const isHome = computed(() => route.name === 'dashboard')
const mainClass = computed(() => (isHome.value ? 'front8' : 'page'))
</script>

<template>
  <div id="app">
    <TopNav />
    <main :class="mainClass">
      <router-view />
    </main>
    <Toast />
  </div>
</template>
