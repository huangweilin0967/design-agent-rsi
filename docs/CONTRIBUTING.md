# 协作者开发指南（CONTRIBUTING）

> 本项目是**已交付的成品**：架构、数据流、部署与出包流程均已固化并通过验收。
> 协作者可以在此基础上**改样式、改交互、加页面、加接口、加字段**，但**不能改变框架与流程**。
> 读完本文再动手；不确定的先问，不要猜。

---

## 0. 一分钟看懂全局

```
┌──────────────────────┐   三个 JSONL    ┌──────────────────────────┐   REST API   ┌─────────────────┐
│ plugin/              │ ──────────────▶ │ server/  (Express)       │ ───────────▶ │ web/ (Vue3)     │
│ 上游采集端（勿动）    │  articles        │ 导入校验 → MySQL 5.7      │              │ 展示 / 检索      │
│                      │  rules           │ REST API / AI 召回 / 删除  │              │                 │
└──────────────────────┘  changes        └──────────────────────────┘              └─────────────────┘
                                                   │
                                     deploy/build.sh --all  ▶ 内网交付包（zip）
```

- **server/** 是知识的唯一事实来源；web/ 只消费接口，不存业务数据
- 前后端**分开部署**，同域名下通过路径前缀 `/ux-knowledge-server/` 通信
- 内网用 Docker 起后端；前端是纯静态文件

---

## 1. 三条红线（任何一条都不要碰）

### 红线 ① 不要改 `plugin/`

那是上游采集端，由采集团队维护。见根 README「协作边界」。

### 红线 ② 不要改变数据流方向

- 数据只能 **JSONL → 导入接口 → MySQL → API → 前端**，不要让前端直接读文件、不要绕过导入接口直接写库
- 导入的校验链（schema 校验 → 幂等 upsert → 一致性报告）不能跳过
- AI 召回的约束（默认只返回已授权规则、范围按层级匹配、依赖带回）不能放宽——这是评审规范的要求，不是技术选型

### 红线 ③ 不要改部署与出包的骨架

下面这些已经通过内网预演，改了会导致部署失败或被 skill 检查器拒绝：

| 不要动 | 原因 |
|---|---|
| `server/Dockerfile` 的 `FROM node:20-alpine`、无 `USER`、源走 `$NPM_REGISTRY` 单变量 | 内网硬约束（node ≤ 20、容器以 root 跑、源由配置传入） |
| `server/package-lock.json` 不含 `resolved` 字段 | 写死源会让内网 `npm ci` 失败（已踩过） |
| `deploy/bundle.env` 的 `API_PREFIX` / `web/.env.production` 的 `VITE_API_PREFIX` | 两者必须一致且烤在前端产物里，改一个必须同步改另一个并重新 build |
| `web/vite.config.js` 的 `base`、`web/.env.production` 的 `VITE_BASE` | 前端托管在 `/designAssets/ux-knowledge/` 子路径下 |
| 路由模式 `createWebHashHistory` | hash 路由让纯静态托管不需要 nginx SPA 回退；改回 history 模式深链接刷新会 404 |
| `tools/intranet-deploy/deploy/` 标准件 | skill 硬约束 13 要求与原版字节一致，出包时逐文件 cmp |

---

## 2. 本地开发怎么起

前置：Node 18–20、Docker（本机用 lima）、MySQL 5.7（本机用容器 `uxk-mysql`）

```sh
cp .env.example .env.local        # 首次：填本地 MySQL 密码
./start.sh                         # 起 MySQL 容器（若未起）→ 后端 :5190 → 前端 :5175
```

浏览器打开 `http://127.0.0.1:5175/`。开发模式下前端在根路径，后端请求经 Vite 代理（剥 `/ux-knowledge-server/` 前缀 → 5190），与内网 nginx 行为一致。

手动分开起（推荐改代码时用）：

```sh
cd server && DB_PASSWORD=xxx npm run dev     # 后端，改代码自动重启
cd web && npm run dev                        # 前端，热更新
```

**服务启动时自动建表/补列**（`server/src/db/migrate.js`），不需要手工执行 SQL。

---

## 3. 服务端（server/）怎么改

### 3.1 分层 —— 必须遵守

```
routes/*.js        只做：解析参数 → 调 service → 组装响应/状态码。不写 SQL
services/*.js      业务逻辑与 SQL。每个函数职责单一，导出给 route 用
services/rows.js   数据库行 ↔ API 字段的唯一映射处（列名 when_cond → API 的 when）
db/pool.js         连接池。db/migrate.js 启动迁移
config.js          环境变量（DB_*、PORT）
```

**新增接口的固定步骤**：

1. 在 `services/` 加业务函数（有 SQL 就放这里）
2. 在对应 `routes/` 加路由，挂到 `index.js`（新路由文件要在 `app.use('/api/v1', misc)` **之前**挂，否则会被 misc 吃掉）
3. 用 `curl` 验证；需要的话在 `scripts/test-*.js` 补一条验收用例
4. 更新 `docs/api-design.md`

### 3.2 加字段 —— 完整链路（漏一处就会出 bug）

以「给文章加一个字段」为例，要改 **6 处**：

| 步骤 | 文件 | 做什么 |
|---|---|---|
| 1 | `server/schema/schema.json` | 上游规范。**若是上游数据的字段，不要改这里**，由上游定；若是本项目自有字段，跳过此步 |
| 2 | `server/sql/schema.sql` | 加列（`CREATE TABLE IF NOT EXISTS` 里） |
| 3 | `server/src/db/migrate.js` | 在 `INCREMENTAL` 数组加一项——**老库升级靠它补列**，只改 schema.sql 已部署的库不会补 |
| 4 | `server/src/services/rows.js` | `xxxRecordToRow`（导入映射）+ `xxxRowToApi` / `xxxRowToListApi`（返回映射）三处都要加 |
| 5 | `server/src/services/importService.js` | 若是新表，`*_COLS` 常量加列名 |
| 6 | `server/src/services/xxxService.js` | 列表筛选（如需） |

改完必须验证：**用一个全新空库启动一次**（`DB_NAME=新库 PORT=5192 node src/index.js`），确认自动建出的表与主库列集合一致；再**重启一次**确认幂等不报错。

### 3.3 数据库约定

- MySQL 5.7：**没有** `JSON_TABLE`、没有 `ADD COLUMN IF NOT EXISTS`——JSON 聚合在 Node 侧做，补列靠 `information_schema` 判断（见 migrate.js）
- 三个主键：文章/规则 `(id, revision)`，建议 `id`。导入是**按主键 upsert**（重复覆盖不复制），不要改成 insert
- 列名避开 MySQL 保留字：`when`→`when_cond`、`then`→`then_text`、`use`→`use_type`，API 对外仍用原名（在 rows.js 映射）

### 3.4 验收测试（改服务端后必跑）

```sh
cd server && DB_PASSWORD=xxx npm run test:acceptance   # 导入 / 幂等 / 执行记录 / 反查
DB_PASSWORD=xxx npm run test:delete                    # 删除与级联
DB_PASSWORD=xxx npm run test:recall                    # AI 召回 / 范围 / 授权
```

三套全绿才能提交。它们用临时数据（`T-*`/`RC-*`/`D-*` 前缀），跑完自动清理。

---

## 4. 前端（web/）怎么改

### 4.1 结构

```
api/request.js     axios 统一实例：baseURL = /<API_PREFIX>/api/v1，响应拦截归一化错误
api/*.js           按对象分文件，一个函数对应一个后端接口。所有后端调用必须经过这里
router/index.js    路由表（懒加载 + 标题）。hash 模式
views/*.vue        页面。一个路由一个文件
components/*.vue   复用组件：TopNav、Dialog、StatusBadge、Pagination、Toast、Icon、EmptyState、ScopeTag
assets/origin.css  原版页面的完整样式（设计 token、组件类）。**新增样式优先复用这里的类**
```

### 4.2 可以做的

- 改样式：优先改 `origin.css` 已有类或页面 `<style scoped>`；新增页面复用 `.card` `.tr.entryK` `.pill` `.btn` `.action` 等现有类，保持视觉一致
- 改交互：按钮、弹窗（用 `components/Dialog.vue`，居中或 `mode="drawer"` 抽屉）
- 加页面：`views/` 新建 → `router/index.js` 注册 → 需要导航入口改 `TopNav.vue`
- 加接口调用：先在 `api/*.js` 加函数，再在页面里用

### 4.3 不要做的

- **不要在页面里直接 `fetch` / `axios`**，一律走 `api/request.js`（否则前缀、错误处理、超时都会不一致）
- **不要写死后端地址**（`http://ip:port/...`）——前端是同源相对路径，部署时不知道后端在哪
- **不要改 `baseURL` 的前缀拼法**（`/<API_PREFIX>/api/v1`），这是内网 nginx 剥前缀路由的约定
- 不要引入 UI 组件库——视觉以原版 `origin.css` 为准，引库会破坏一致性且增大体积

### 4.4 几个已经踩过的坑

| 坑 | 正确做法 |
|---|---|
| 同路由内切换（如点「同类知识」跳另一篇文章）页面不刷新 | `onMounted` 不会重跑，必须 `watch(() => props.id, load)`——三个详情页已这样写，新详情页照做 |
| 弹窗 Esc / 点遮罩关不掉 | 用 `Dialog.vue`，它用 `showModal()`；父组件必须传 `@close` |
| `v-show` 隐藏表格列后 grid 错位 | 隐藏列 `display:none` 不占轨道，要同步把 `grid-template-columns` 减一列 |
| 原版 CSS 有按 `nth-child` 隐藏列的顶层规则 | `.lib8 .tr > :nth-child(5){display:none}` 是原版有意为之，不是 bug |

---

## 5. 提交与出包

### 5.1 提交

```sh
git add -A && git commit -m "feat(scope): 说明" && git push origin ux-knowledge
```

- 分支固定用 `ux-knowledge`，不要新建分支（除非明确要求）
- 提交前跑完 3.4 的三套验收
- `deploy/dist/*.zip` 如果重新出过，一起提交（内网部署从仓库取包）

### 5.2 出包（改了服务端代码后）

```sh
cd deploy && ./build.sh --all
```

产出 `deploy/dist/docker-ux-knowledge-server.zip`（后端）和 `deploy/dist/ux-knowledge-web-dist.zip`（前端）。

**顺序很重要**：skill 出包脚本会**清空 `deploy/dist/`**，所以 `build.sh --all` 内部是**先出后端包、再打前端 zip**。如果分开跑，务必后端先、前端后，否则前端 zip 会被删掉。

### 5.3 内网部署（给运维的，协作开发者了解即可）

```sh
# 后端：解压 → 填 deploy.env（DB_HOST/DB_USER/DB_PASSWORD/NPM_REGISTRY）→ 两步
sh ./intranet-load-build.sh && sh ./intranet-start.sh
# 前端：解压到 nginx 的 /designAssets/ux-knowledge/，加一条剥前缀转发
location /ux-knowledge-server/ { proxy_pass http://<后端IP>:5190/; }
```

建表全自动，运维不需要手工执行 SQL。

---

## 6. 常见任务速查

| 我想… | 去哪 |
|---|---|
| 改某个页面的样式 | `web/src/views/XxxView.vue` 的 `<style scoped>`；先查 `origin.css` 有没有现成类 |
| 加一个筛选条件 | `web/src/api/*.js` 参数 → `routes/*.js` 透传 → `services/*Service.js` 加 `where` |
| 给文章加字段 | 按 §3.2 六步走，**别漏 migrate.js** |
| 加一个后端接口 | `services/` 写逻辑 → `routes/` 挂 → `index.js` 注册（在 misc 之前）→ 补验收 → 更新 `docs/api-design.md` |
| 加一个页面 | `views/` 新建 → `router/index.js` → 需要的话 `TopNav.vue` 加入口 |
| 隐藏某个按钮/列 | 用 `v-show="false"` 保留 DOM，不要删代码（之前多个地方这样做，方便恢复） |
| 改导入逻辑 | `services/importService.js`，改完必跑 `test:acceptance` |
| 改 AI 召回 | `services/recallService.js`，改完必跑 `test:recall`，不要放宽授权/范围约束 |

---

## 7. 遇到不确定的事

- 涉及 **`plugin/`、Dockerfile、lockfile、部署脚本、路由模式、API 前缀** 的改动 → 先问项目负责人
- 涉及 **上游数据格式**（想加/改 JSONL 字段）→ 先与采集团队对齐，再按 §3.2 改本项目
- 其他样式、交互、页面、接口 → 按本指南放手做，跑完验收即可
