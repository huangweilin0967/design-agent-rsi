# UX Knowledge · 设计知识库 V2

数据流：**AI 对话提取 JSONL → 导入接口（schema 校验 + 入库）→ MySQL 5.7 → REST API → Vue3 前端**。

> ## 项目地图与协作边界（先读这里）
>
> 本仓库有**两个独立协作的项目**，由不同的人维护，**唯一的接口是三个 JSONL 文件**。请只改自己负责的目录。
>
> | 目录 | 是什么 | 谁维护 | 数据流角色 |
> |---|---|---|---|
> | **`plugin/`** | **上游采集端**：从各平台的设计对话里提取知识，产出 `articles / rules / changes.jsonl`。按平台分三个子项目（见下表） | **上游采集团队**（协作方） | **生产者** — 产出数据 |
> | `server/` | 知识库服务端：Express + MySQL 5.7，导入 JSONL、提供 REST API、AI 召回 | 本项目 | **消费者** — 接收数据 |
> | `web/` | 知识库前端：Vue3，展示与检索 | 本项目 | 消费者 |
> | `deploy/`、`docs/`、`start.sh` | 出包脚本、接口契约、本地启动 | 本项目 | — |
>
> **`plugin/` 的三个子项目**（同一套提取规范，按运行平台区分）：
>
> | 子项目 | 运行平台 | 形态 |
> |---|---|---|
> | `dsh-knowledge-extractor` | **DeepSeek Harness** | DSH bundle（Agent preset + 委派工具） |
> | `opencode-knowledge-extractor` | **OpenCode** | OpenCode v2 插件（子代理 + 技能） |
> | `codex-knowledge-extractor` | **Codex** | Codex 自定义子代理 + 技能 |
>
> 三者产出的数据格式**完全相同**，知识库不区分来源平台。
>
> **两者关系**：`plugin/` 产出的三个 JSONL（符合 `schema.json` 规范）通过本项目的「导入知识」页或 `POST /api/v1/import` 入库。
> **除此之外没有代码依赖**：`plugin/` 不调用本项目任何接口，本项目也不读取 `plugin/` 的任何文件。
>
> ### ⚠️ 协作约定
>
> - **`plugin/` 由上游采集团队维护，本项目不修改其任何文件。** 它有自己的 README、安装方式和测试。
> - **采集团队请不要改动 `server/`、`web/`、`deploy/`、`docs/`、`start.sh`** — 这些是知识库服务端/前端及其部署脚本，有独立的验收测试（`server/scripts/test-*.js`）。
> - 如果提取产物的**格式需要变更**（增删字段），请先提出，由本项目同步更新 `server/schema/schema.json` 校验与数据表，再在 `plugin/` 侧修改。
> - 接口规范文档：`plugin/codex-knowledge-extractor/plugin/skills/knowledge-extraction/references/字段与迁移说明.md`、`schema.json`（上游提供，本项目遵循）。
>
> ### 快速导航
>
> - **要参与开发（改样式/交互、加页面、加接口、加字段）→ 先读 [`docs/CONTRIBUTING.md`](docs/CONTRIBUTING.md)**，里面写清了能改什么、不能动什么、每类改动的标准步骤和验收方法
> - 想了解**采集端**怎么用 → 看对应平台的子项目 README：`plugin/dsh-knowledge-extractor/`、`plugin/opencode-knowledge-extractor/`、`plugin/codex-knowledge-extractor/`
> - 想了解**知识库**怎么部署 → 继续往下读本 README
> - 想了解**接口字段** → `docs/api-design.md`（本项目 API 契约）

```
ux-knowledge/
├── plugin/     上游采集端（DeepSeek Harness / OpenCode / Codex 三平台，产出 JSONL）← 上游采集团队维护，本项目勿动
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
skill（intranet-deploy 2.0）随仓库放在 `tools/intranet-deploy/`，clone 后直接出包，不依赖外部路径。
（其 `ssh2` 包的 `test/fixtures` 自带**测试用假私钥**，GitHub push protection 已逐个放行；`deploy/` 标准件须与 skill 原版字节一致，请勿改动。）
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
