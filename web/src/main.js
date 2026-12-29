import { createApp } from 'vue'
import App from './App.vue'
import router from './router'
import './assets/origin.css'   // 原版 UX_Knowledge 完整样式（设计 token / 磁贴渐变 / 插画 base64 全量）
import './assets/main.css'      // V2 补充（仅原版没有的分页器、执行记录表单小件）

createApp(App).use(router).mount('#app')
