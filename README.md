# UX Knowledge · 设计知识库 V2

数据流：**AI 对话提取 JSONL → 导入接口（schema 校验 + 入库）→ MySQL 5.7 → REST API → Vue3 前端**。

```
ux-knowledge/
├── server/     Express 服务端（MySQL 5.7，JSONL 导入 + 12 个 REST 接口）→ Docker 镜像独立部署
├── web/        Vue3 前端（components / router / axios 三模块）→ 纯静态产物独立部署
├── deploy/dist/ 后端内网离线交付包（单段模式，零 tar，含 intranet-load-build.sh / intranet-start.sh）
├── docs/       api-design.md（接口契约）
└── start.sh    本地一键启动（MySQL 容器 → 服务端 → 前端）
```

## 出包

```sh
cd deploy && ./build.sh --all        # 后端 docker 包 + 前端静态包 → deploy/dist/*.zip
./build.sh --backend             # 只出后端包
./build.sh --web                 # 只 build 前端并打 zip
```
skill（intranet-deploy 2.0）放在 `tools/intranet-deploy/` 使用，**不入库**（其 ssh2 包自带测试假私钥，会被 GitHub push protection 拦）。
新环境出包前把 skill 整目录放到该位置，或 `SKILL_DIR=/path/to/skill ./build.sh`。
交付包 `deploy/dist/*.zip` 里已含标准件，内网部署不依赖 skill。

## 部署模型（前后端分开部署 · 同域名 · 带路径前缀）

- **后端**：`deploy/dist/docker-ux-knowledge-server.zip`（intranet-deploy **2.0** 单段零 tar 包）。拷进内网解压出 `docker/deploy/`：
  `sh ./intranet-load-build.sh && sh ./intranet-start.sh`（Linux）；内网 Windows 无 docker 时 `node run.js` 远程部署（填 `REMOTE_*`）
- **建表全自动，运维零手工**：服务启动时自动执行 `sql/schema.sql`（全部 `IF NOT EXISTS`，幂等）+ 增量补列/补索引，并写 `kb_schema_migrations` 版本记录。
  连续重启安全；迁移不过则拒绝启动并明确报错。`DB_USER` 需对目标库有 CREATE/ALTER/INDEX 权限；
  若账号无建库权限，由 DBA 预建库 `ux_knowledge`（utf8mb4）即可，建表仍自动。
- **前端**：`cd web && npm run build` → `dist/` 纯静态文件，托管在 **`/designAssets/ux-knowledge/`** 子路径下（`.env.production` 的 `VITE_BASE`），
  index.html 引用为 `/designAssets/ux-knowledge/assets/xxx.js`。**hash 路由**（`#/articles/…`）→ 任意子路径、深链接刷新都不需要服务器 SPA 回退，
  纯静态托管即可；改托管路径只需改 `VITE_BASE` 重新构建
- **访问路径（硬约束 15）**：前端调后端统一走前缀 `/ux-knowledge-server/`（`VITE_API_PREFIX` 可改，默认=服务名）。内网 nginx 只配一条剥前缀路由：
  `location /ux-knowledge-server/ { proxy_pass http://<后端IP:5190>/; }`（尾部斜杠勿省）。直连 `IP:5190/xxx` 不带前缀也可用
- **外置依赖**：MySQL 5.7 由内网独立部署，`DB_HOST/DB_PORT/DB_NAME/DB_USER/DB_PASSWORD` 只在 `deploy.env` 填（`DB_` 前缀自动透传进容器）
- **登录**：W3 门户（独立前端，无人员搜索）；登录页唯一来源是内网 W3 门户 `/signIn/index.html`，不进交付包；外网联调由 skill 常驻静态服务 `127.0.0.1:8930/signIn/` 提供

浏览器打开 **http://127.0.0.1:5175**。

## 本地 Docker 环境（lima + vz，Intel Mac）

```sh
export PATH="$HOME/bin:$PATH"     # docker / limactl 在 ~/bin
limactl list                      # VM：uxk（vz 虚拟化，无 qemu 依赖）
docker context use lima-uxk       # docker CLI 连 VM
docker ps                         # uxk-mysql 容器（mysql:5.7.44）
```

VM 停止/重启：`limactl stop uxk` / `limactl start uxk`；MySQL 容器随 VM 自启。

## 数据表（server/sql/schema.sql · MySQL 5.7）

| 表 | 粒度 | 说明 |
|---|---|---|
| `kb_article` | 文章修订 `(id, revision)` | 设计师阅读：范围/概述/前提/边界/依据/示例/证据/缺口 |
| `kb_rule` | 规则修订 `(id, revision)` | 绑定 `article_id+article_revision`；when/then/exception/why/fields/用例 |
| `kb_change` | 建议 `id` | 待比对→…；baseline/counts/minimum/decision |
| `kb_check_run` | 执行记录（追加式） | 用例实测按次追加，不覆盖 checks 当前态 |
| `kb_import_log` | 导入批次 | 逐行错误与统计 |

## API（完整契约：docs/api-design.md）

`GET /api/v1/articles`（筛选/搜索/分页）· `GET /api/v1/articles/:id` · `GET /api/v1/articles/:id/rules|changes` ·
`GET /api/v1/rules` · `GET /api/v1/rules/:id` · `GET|POST /api/v1/rules/:id/checks`（执行记录）·
`GET /api/v1/changes` · `GET /api/v1/changes/:id` · `GET /api/v1/taxonomy` · `GET /api/v1/stats` ·
`GET /api/v1/evidence/:articleId/:evidenceId/references`（反向检索）· `POST /api/v1/import`（JSONL 文本/文件）
`GET /api/v1/recall`（**AI 召回**：只返回授权可生成的规则，按项目/领域范围匹配，命中带回完整上下文）·
`POST /api/v1/recall/rules/:id/authorize|revoke`（授权 / 撤回）· `DELETE /api/v1/delete/…`（单条 / 按分类删除）

## 前端结构（web/src/）

- **api/** — axios 请求模块：`request.js` 统一实例 + articles/rules/changes/misc
- **router/** — 8 条懒加载路由 + 标题联动
- **components/** — TopNav（原版顶栏 top8）、StatusBadge（原版 pill）、ScopeTag、Pagination、EmptyState
- **views/** — 首页（原版门户：Hero 搜索 + tiles8 磁贴 + explore8 两栏）/ 知识库列表（domain8 分类行 + lib8 表格，URL 参数同步）/ 文章详情（原版三栏：directory8 + reader8 + toc8）/ 规则列表 / 规则详情（用例四态 + 执行记录）/ 建议列表 / 建议详情 / 数据导入
- **视觉**：`src/assets/origin.css` = 原 UX_Knowledge 全量 CSS（404KB，设计 token / 磁贴渐变 / 插画 base64 原样复用），已用 CDP 逐项核对关键样式与原版一致（顶栏 68px 毛玻璃 / Hero #eef7ff 220px / 搜索框 690×58 r15 / 磁贴 307×126 r16 / 右侧卡片 #f8faff r16）
- 截图存档：`docs/screenshots/`（8 条路由）

## 导入契约

- 逐行解析 + ajv 按 schema.json（draft 2020-12）校验，单行失败不阻断整批；**符合规范即入库即展示，不做示例隔离**
- `(id, revision)` 自然键 upsert：**重复导入覆盖不复制**（同消息重复导入不增计数）
- 批后一致性报告：规则指向的文章修订是否解析、文章 `rule_ids` 与实际规则集是否一致
- 通过/不通过 必须附 `observed` + ≥1 条 `run_evidence`（四态：未执行/通过/不通过/无法判断）

## 种子数据

`server/seed/*.jsonl`（articles 18 / rules 37 / changes 18，DEMO 模拟资料，禁止作为正式规范导入）；
来源：`~/Desktop/设计规范-AI对话提取与专家评审/v2/设计知识提取与评审-V2.0/04-开发对接`。
