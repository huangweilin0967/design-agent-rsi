# UX Knowledge 服务端 · API 设计

> 数据来源：AI 对话提取的 JSONL（articles / rules / changes，V2.0 schema）。
> 服务端职责：**导入解析 → 存 MySQL → 供前端 REST 渲染**。
> 基础路径 `/api/v1`，响应统一 JSON。DB 连接走 `DB_*` 环境变量（对齐内网部署约定）。

## 总览

| 模块 | 接口 | 说明 |
|---|---|---|
| 文章 | `GET /api/v1/articles` | 列表（筛选/搜索/分页） |
| | `GET /api/v1/articles/:id` | 详情（含证据/缺口/示例） |
| | `GET /api/v1/articles/:id/rules` | 该文章修订下的规则 |
| | `GET /api/v1/articles/:id/changes` | 该文章修订下的建议 |
| 规则 | `GET /api/v1/rules` | 列表（状态/用途筛选） |
| | `GET /api/v1/rules/:id` | 详情（含用例当前态） |
| | `GET /api/v1/rules/:id/checks` | 用例列表 + 执行历史 |
| | `POST /api/v1/rules/:id/checks/:checkId/runs` | 追加一次执行记录 |
| 建议 | `GET /api/v1/changes` | 列表 |
| | `GET /api/v1/changes/:id` | 详情 |
| 分类 | `GET /api/v1/taxonomy` | 分类树 + 计数（侧边栏动态数据） |
| 统计 | `GET /api/v1/stats` | 状态/动作/分类计数（徽标） |
| 证据 | `GET /api/v1/evidence/:articleId/:evidenceId/references` | 反向检索 |
| 导入 | `POST /api/v1/import` | JSONL 文本/文件导入（校验+入库+报告） |
| 健康 | `GET /api/v1/healthz` | DB 连通探活 |

---

## 1. 文章

### GET /api/v1/articles

Query：

| 参数 | 类型 | 说明 |
|---|---|---|
| `category` | string | 主分类（如 `设计规范`） |
| `subcategory` | string | 二级分类 |
| `status` | string | `候选`/`可用`/`已归档` |
| `level` | string | `company`/`domain`/`project` |
| `project_id` | string | 项目 ID |
| `domain` | string | 领域 |
| `q` | string | 标题/概述关键词 |
| `page` / `page_size` | int | 分页，默认 `1` / `20`，`page_size ≤ 100` |

响应：
```json
{
  "total": 18, "page": 1, "page_size": 20,
  "items": [{
    "id": "A-01", "revision": 1, "title": "待复核状态如何用色",
    "category": "设计规范", "subcategory": "基础设计规范", "tag": "颜色",
    "status": "候选",
    "scope": { "level": "project", "project_id": "DEMO-01", "domain": null,
               "version": "demo-v1", "context": "检测结果列表 · 浅色主题" },
    "rule_ids": ["A-01-R01", "A-01-R02"],
    "evidence_count": 2, "is_example": true,
    "updated_at": "2026-12-25T04:00:00.000Z"
  }]
}
```

### GET /api/v1/articles/:id?revision=N

`revision` 缺省 = 最新修订。响应为完整文章（结构对齐 JSONL article 记录 + `updated_at`）：
`schema_version, example, id, revision, category, subcategory, tag, scope{}, status, title, overview, scenario, boundary, rationale, rationale_type, examples[], resources[], rule_ids[], evidence[{id,kind,locator,excerpt}], gaps[], interpretation`

### GET /api/v1/articles/:id/rules?revision=N

规则核心字段列表：`id, revision, status, use, target, when, then, exception, artifact_verified, evidence_ids[]`

### GET /api/v1/articles/:id/related?limit=4
同类知识。沿用原版 `reader()` 的加权算法（V2 无「场景」维度，去掉原版 15 分项）：
`weight = 8×(二级分类相同) + 4×(业务领域相同) + 2×(一级分类相同)`，从全部未归档文章中排除自己，按权重降序取前 N，同分按更新时间。
响应 items 含 `weight` 字段。

### GET /api/v1/articles/:id/changes

建议核心字段列表：`id, action, change, status, route, rule_ids[]`

---

## 2. 规则

### GET /api/v1/rules

Query：`status`（候选/可用/暂停/已归档）、`use`（仅供查阅/生成/验证/生成与验证）、`article_id`、`q`、`page`、`page_size`。
响应 items：`id, revision, article_id, article_revision, status, use, target, when, then, artifact_verified`

### GET /api/v1/rules/:id?revision=N

完整规则（对齐 JSONL rule 记录，`when`/`use` 对外字段名保持 schema 原名，库内列名 `when_cond`/`use_type`）：
`{ id, revision, article_id, article_revision, status, use, target, when, then, exception, why, fields{}, evidence_ids[], checks[], artifact_verified, updated_at }`

### POST /api/v1/rules/:id/checks/:checkId/runs

追加一次执行（更新 `checks[]` 当前态 + 写 `kb_check_run` 历史）：

```json
{
  "result": "通过",
  "observed": "圆点色值 #F28C28FF，文字存在",
  "run_evidence": [{ "kind": "截图", "locator": "build 123 / 01.png" }],
  "environment": "Chrome 120 / demo-v1",
  "executed_by": "00123456"
}
```

约束（对齐 schema）：`result` 为 `通过`/`不通过` 时 `run_evidence` 至少 1 条、`observed` 非空。响应：更新后的 check + `run`。

---

## 3. 变更建议

### GET /api/v1/changes

Query：`status`、`action`（待比对/新增/补充/修订/例外/关联）、`article_id`、`page`、`page_size`。

### GET /api/v1/changes/:id

完整建议（对齐 JSONL change 记录 + `decision`）。

---

## 4. 分类与统计

### GET /api/v1/taxonomy

从库内数据动态派生（侧边栏；前端可先写死，此接口为动态化预留）：
```json
{ "categories": [
    { "name": "设计规范", "count": 10, "subcategories": [
        { "name": "基础设计规范", "count": 1 }, { "name": "图标与插画规范", "count": 1 } ] },
    { "name": "设计方法与实践", "count": 5, "subcategories": [...] } ] }
```

### GET /api/v1/stats

`{ "articles": {"候选": 18, "可用": 0, "已归档": 0}, "rules": {...}, "changes": {"待处理": 18}, "checks": {"未执行": 37, "通过": 0, "不通过": 0, "无法判断": 0} }`

---

## 5. 证据反向检索

### GET /api/v1/evidence/:articleId/:evidenceId/references

输入一条证据（文章 + 短编号），返回引用它的内容（验收第 6 条）：
```json
{
  "evidence": { "id": "S01", "kind": "任务依据", "locator": "设计评审纪要 D1", "excerpt": "…" },
  "rules": [{ "id": "A-01-R01", "status": "候选", "target": "待复核状态如何用色" }],
  "checks": [{ "rule_id": "A-01-R01", "check_id": "A-01-R01-T01", "result": "未执行" }],
  "changes": [{ "id": "C-01", "action": "待比对", "change": "待复核状态如何用色" }]
}
```

---

## 6. 导入

### POST /api/v1/import

Body（二选一）：
- `application/json`：`{ "type": "auto|articles|rules|changes", "content": "<JSONL 文本>" }`
- `multipart/form-data`：`file=<articles.json|rules.json|changes.json>`（按文件名/首行结构识别类型），`source=<来源说明>`

处理流程（逐行）：
1. JSON 解析 → 识别记录类型（`article_id` + `when/then` = rule；`article_id` + `action` = change；其余 = article）
2. **ajv 按 schema.json（draft 2020-12）结构校验**，失败行进 errors 不阻断整批
3. 业务校验：`status≠可用 → use=仅供查阅`；`use∈验证/生成与验证 → checks≥1`（schema 内嵌规则）
4. upsert：`(id, revision)` 唯一键（change 为 `id`），重复导入覆盖不复制 —— 满足「同一消息重复导入不增计数」
5. 批后一致性报告：规则指向的文章修订是否存在、文章 `rule_ids` 与实际规则集是否一致

响应：
```json
{
  "ok": true, "import_id": 3,
  "report": { "articles": 18, "rules": 37, "changes": 18, "skipped": 0,
    "errors": [{ "line": 12, "message": "缺少必填字段 when" }],
    "consistency": {
      "unresolved_rules": [],
      "rule_id_mismatch": [{ "article": "A-01 r1", "declared": ["A-01-R01","A-01-R02"], "actual": ["A-01-R01"] }]
    } }
}
```

---

## 6.5 数据准入与召回语义

- **上传即展示**：只要通过 schema 校验就入库并展示，不做示例隔离。`example: true` 仅作为标识保留在记录里，**不参与过滤**。
- **规则用途约束**（F23）：`status ≠ 可用` 的规则 `use` 必须为 `仅供查阅`——由 schema `allOf` 在导入时强制拒绝。
- **依赖带回**（文档 2.2）：规则可带 `depends_on: [id…]`，召回时原样返回。

## 6.6 删除接口（前端后续接入）

导入语义：**增量 + 按主键幂等覆盖**（文章/规则按 `(id, revision)`，建议按 `id`）。文件里没出现的记录不会被删，需显式调用删除接口。

| 接口 | 说明 |
|---|---|
| `GET /api/v1/delete/articles/:id/impact` | 预览：删这篇文章会连带删什么 |
| `DELETE /api/v1/delete/articles/:id` | 删文章 → 全部修订 + 绑定规则 + 执行记录 + 指向它的建议 |
| `GET /api/v1/delete/rules/:id/impact` | 预览 |
| `DELETE /api/v1/delete/rules/:id` | 删规则 → 全部修订 + 执行记录（文章/建议保留） |
| `DELETE /api/v1/delete/changes/:id` | 删建议（仅自身） |
| `GET /api/v1/delete/category/impact?category=X[&subcategory=Y]` | 预览分类删除范围 |
| `DELETE /api/v1/delete/category?category=X[&subcategory=Y]` | 删分类下文章及其级联（对应左侧目录树） |
| `POST /api/v1/delete/verify` | 各类剩余计数（验收用） |

级联规则：删**文章**会连带删它的规则/建议/执行记录；删**规则**不级联到文章和建议；删**建议**只删自身。全部在事务里执行；删不存在返回 404。响应形如 `{ok, articles, rules, changes, check_runs}` 为各类实际删除行数。

## 6.7 AI 召回（下游 AI 使用知识时调用）

对照《字段与迁移说明》§4「召回」与《知识评审与演进》§3 范围规则实现。**查阅 ≠ 执行授权**：规则默认是「候选/仅供查阅」，AI 不能直接使用，须授权后才能召回。

### GET /api/v1/recall?project_id=P&domain=D[&q=…&category=…&subcategory=…&limit=20&include_checks=1]

召回规则给 AI 使用。**只返回** `status=可用` 且 `use ∈ {生成, 生成与验证}` 的最新修订；候选/暂停/已归档/仅查阅一律不返回。

**范围匹配（必传 project_id 或 domain，否则只匹配公司级）**：

| 规则所属文章的 level | 生效范围 |
|---|---|
| `company` | 所有项目 |
| `domain` | 同 `domain` 的项目 |
| `project` | **仅** `project_id` 相同的项目（项目经验不跨项目，F22） |

**命中规则连带带回**（§2.1「单独召回规则时也要带回必要条件」）：
```json
{ "id": "A-07-R02", "revision": 1, "status": "可用", "use": "生成",
  "target": "…", "when": "请求耗时 > 300 ms 且仍挂起", "then": "进入加载状态", "exception": null, "why": null,
  "fields": { "op": ">", "wait_ms": 300 }, "depends_on": ["A-07-R01"],
  "article": { "id": "A-07", "title": "…", "overview": "…", "scenario": "…", "boundary": "…",
              "scope": { "level": "project", "project_id": "DEMO-07", "domain": "通用设计", "version": "demo-v1", "context": "…" },
              "gaps": ["…"] },
  "evidence": [{ "id": "S01", "kind": "任务依据", "locator": "…", "excerpt": "…" }],
  "checks": [ … ] }
```
- `depends_on` 指向的规则即使未被筛中也会**同批带回**（标 `_via_dependency_of`），避免 AI 拿到缺条件的规则
- `include_checks=1` 时额外返回 `use ∈ {验证, 生成与验证}` 的规则（供验证程序用），`mode` 标为 `generate+verify`
- 空结果时返回可解释原因：`blocked` ∈ `NO_DATA` / `NO_AUTHORIZED_RULES` / `OUT_OF_SCOPE`，`blocked_hint` 是中文说明

### GET /api/v1/recall/rules/:id[?revision=N]
查阅单条规则（含完整上下文），**不受授权限制**；`executable` 字段标明 AI 能否直接执行。

### POST /api/v1/recall/rules/:id/authorize　body `{ revision?, use: '生成'|'生成与验证'|'验证'|'仅供查阅', by }`
授权：`status→可用`、`use→指定值`，写 `authorized_at/by` 与 `decision_json`。文档 F06/F23：获授权的设计师确认后，规则才可被 AI 使用。

### POST /api/v1/recall/rules/:id/revoke　body `{ revision?, by }`
撤回：`status→候选`、`use→仅供查阅`。F24：撤权后立即停止召回。

## 6.8 知识目录管理（专家模式，左侧目录树）

目录是分类的**事实来源**，存于 `kb_category` / `kb_subcategory`，首次启动自动种子写入原版 5 个一级 + 30 个二级。
`GET /api/v1/taxonomy` 已改为从这里读（没文章的分类也显示，count=0）。

| 接口 | 说明 |
|---|---|
| `GET /api/v1/category` | 目录树（含每级文章数） |
| `POST /api/v1/category` `{name}` | 新增一级（icon 固定 folder-open） |
| `PATCH /api/v1/category/:id` `{name}` | 重命名一级 → **同步 `kb_article.category`** |
| `DELETE /api/v1/category/:id` | 删除一级（有二级则 400「请先移除子目录」） |
| `POST /api/v1/category/:id/sub` `{name}` | 新增二级 |
| `PATCH /api/v1/category/sub/:subId` `{name}` | 重命名二级 → **同步 `kb_article.subcategory`** |
| `DELETE /api/v1/category/sub/:subId` | 删除二级（有文章则 400「该分类仍有关联知识，无法删除」） |
| `POST /api/v1/category/:kind/:id/move` `{dir:'up'\|'down'}` | 同级排序，kind = `cat` / `sub` |

校验：名称非空、≤24 字、不含 `<>&"'`、全局唯一（二级在所有一级间唯一）。所有写操作返回 `{ ok, tree }`（最新目录）。

## 7. 错误格式

`{ "error": { "code": "NOT_FOUND", "message": "…" } }`；HTTP 4xx/5xx。
分页参数越界自动收敛；未知查询参数忽略。

---

## 8. 字段名约定

- **对外 API 字段名 = schema.json 原名**（`when`/`then`/`use` 保留原名，仅数据库列改名 `when_cond`/`then_text`/`use_type` 避开 MySQL 保留字）
- `example` 在 API 中保持 `is_example` 布尔（避免与关键字混淆）
- 时间统一 ISO 8601 UTC
