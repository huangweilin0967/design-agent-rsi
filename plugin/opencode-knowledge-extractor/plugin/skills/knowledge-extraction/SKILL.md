---
name: knowledge-extraction
description: 从本机 OpenCode v2 会话库（~/.local/share/opencode/opencode.db）采集用户对话，按《设计知识提取与评审 V2.0》规范分类提取设计知识，经校验后合并到本地知识库（articles / rules / changes 的 JSONL）。当用户要求从 OpenCode 对话、历史会话、聊天记录里提取、整理、沉淀或更新设计知识、设计规范、设计决策，或维护本地设计知识库时使用。
---

# 设计知识提取（OpenCode 会话 → 知识库）

下文 `$SKILL_DIR` 指本文件所在目录；脚本都在 `$SKILL_DIR/scripts/`，零依赖，Node ≥ 20（采集器读 SQLite 需要 Node ≥ 22.5 的 `node:sqlite`，或本机有 `sqlite3` 命令）。

```text
OpenCode v2 会话库 ──▶ collect ──▶ _inbox/（匿名化对话）──▶ 你阅读、判定、分类 ──▶ _staging/<run>/*.jsonl
                      （脚本）                                                      │
                                              validate ◀──────────────────────────┘
                                                 │ 结构 + 跨文件 + 证据定位反查
                                                 ▼
                                       merge ──▶ ./knowledge/{articles,rules,changes}.jsonl（稳定 ID、幂等、备份）
```

不要直接改知识库里的正式文件：模型只写 `_staging`，落盘交给脚本。

## 0. 先定参数

| 参数 | 默认 | 怎么定 |
|---|---|---|
| 输出目录 `KNOWLEDGE_DIR` | 当前工作目录下 `./knowledge` | 用户指定了目录就用用户的；目录须可写 |
| 范围 | 最近 7 天（`--since 7d`） | 用户说"全部"就不加 `--since`；"某个项目"加 `--cwd <项目路径>`（匹配该目录及其子目录，前缀相同的其他目录不算） |
| `project_id` | 会话 cwd 的目录名 | 用户给了项目名就传 `--project`；多项目用 `--project-map` |
| 会话库 | `~/.local/share/opencode/opencode.db` | OpenCode v2 的 SQLite 库（`session_v2` / `session_message`）；不在默认位置时传 `--db <路径>` |
| 子代理会话 | 不采集 | 它们是 AI 之间的委派（`parent_id` 非空），不是用户对话；确需时加 `--include-subagents` |
| 归档会话 | 不采集 | `time_archived` 非空的多为脚本/CI 运行；确需时加 `--include-archived` |

## 1. 采集（可放后台）

```sh
node "$SKILL_DIR/scripts/collect-opencode-sessions.mjs" --out ./knowledge --since 7d --json
# 会话很多时放后台，先读规范，稍后再 wait：
# node "$SKILL_DIR/scripts/collect-opencode-sessions.mjs" --out ./knowledge --since 30d --json > ./knowledge/_collect.log 2>&1 &
```

产物（都在 `<KNOWLEDGE_DIR>` 下）：
- `_inbox/sessions/<session_id>.json`：一个会话一条记录，`messages[]` 里每条消息有稳定 ID `<session_id>#L<seq>`（seq 是 OpenCode 给每条消息的稳定序号）、`role`、`time`、`text`；`designer.id` 是化名 `d_xxxxxxxxxxxx`；`cwd`、`project_id`、`model`、`source.title`（会话标题）等。
- `_inbox/manifest.jsonl`：每次采集的会话清单（增量追加，含标题与消息数，便于挑会话）。
- `_inbox/runs/<run_id>.json`：本次采集的统计与过滤情况。`_state/collector-opencode.json` 记录增量游标，重复运行不会重复采集。

采集器只保留用户与助手的真实消息：剔除 `synthetic`（`<system-reminder>`、子代理回执 `<background-result>`）、`system`、`compaction`、`idle`、模型/代理切换等系统消息，以及 reasoning / tool 片段；文件与图片附件只留其文字。先读 `runs/<run_id>.json`，再按 `manifest` 挑会话读；大会话用 `jq` 或分段读取，不要把整段对话贴进上下文。

## 2. 读规范（每次都读，不要凭记忆）

1. `$SKILL_DIR/references/字段与迁移说明.md`：字段含义、证据结构、空值规则、V1 迁移、开发验收六项。
2. `$SKILL_DIR/references/schema.json`：校验真源。条件约束：`status≠可用` ⇒ `use=仅供查阅`；`use∈{验证,生成与验证}` ⇒ 至少一条 `checks`；`check.result∈{通过,不通过}` ⇒ 必须有 `run_evidence` 且 `observed≠null`；`scope.level=project` ⇒ 必须有 `project_id`。
3. `$SKILL_DIR/references/{articles,rules,changes}.json`：示范样例（`example: true`），只用来对照格式与颗粒度，**禁止照抄**。
4. `$SKILL_DIR/references/分流验收用例.csv` 与 `thresholds.json`：去重、权限、分流、窗口等期望行为与门槛。

## 3. 阅读对话，判定信号

对每个会话，找「设计知识信号」：设计师对设计对象做出的**决定、偏好、阈值、命名、流程约定、经验教训、业务口径**。逐条对照：

| 对话里出现的情况 | 处理 |
|---|---|
| 设计师明确确认 / 定稿："就按这个""确认""定了" | 写成规则（`when/then`），文章 `status=候选`（可用与否由专家评审决定） |
| 设计师先确认，后来又撤销且未给替代 | 不写为规则；建议里 `missing` 写"待替代"，证据里保留撤销那条 |
| AI 提了建议，设计师只说"先试试/看看" | 探索线索，不进规则；可在 `gaps` 或 `rationale_type=未证实的假设` 记一笔 |
| 同一需求跨多个会话、多轮修改后定稿 | 同一篇文章；`counts.tasks` 只算 1（任务=需求），`modules` 按涉及的子分类 |
| 两位设计师确认同一结果 | `counts.designers=2`、`tasks=1`；互斥定稿 → `route=合并争议`，一张建议带双方证据 |
| 只有代码实现细节、bug 修复 | 一般不算设计知识；若体现还原/验收方法，归「设计方法与实践」 |
| 用户研究、可用性测试的观察 | 归「用户研究与评测」，只记录观察与假设，不下因果结论、不生成改名之类指令 |
| 指标口径、业务定义 | 归「业务知识」，写明适用字典/版本 |

分类表（`category / subcategory`，`tag` 为可选关键词，未知就留空，不要发明新分类硬塞）：

| category | subcategory |
|---|---|
| 设计规范 | 基础设计规范、组件规范、图标与插画规范、布局与适配规范、动效规范、内容设计规范、图表与数据可视化、交互模式与行为、拓扑规范、视觉表达规范 |
| 设计方法与实践 | 设计方法、AI 协作方法、设计还原、设计验证、问题与解决方案 |
| 设计架构 | 页面框架 |
| 业务知识 | 指标口径 |
| 用户研究与评测 | 可用性评测 |

一篇文章只讲一个设计问题；一个判断一条规则（例如"短请求不显示 / 超过门槛显示 / 每圈 1 秒"是三条规则）。没有可生成规则的文章仍然有价值（纯观察）。

## 4. 写暂存结果

目录：`<KNOWLEDGE_DIR>/_staging/<run_id>/`，三个文件 `articles.jsonl`、`rules.jsonl`、`changes.jsonl`（每行一个 JSON 对象，UTF-8），外加 `extract-report.json`。`run_id` 用采集的 run_id 便于对应。

**默认值**（正式提取，`example` 一律 `false`）：

| 记录 | 字段默认 |
|---|---|
| 文章 | `schema_version:"2.0"`、`revision:1`、`status:"候选"`、`rule_ids` 列出本文章的规则 ID、`gaps[]` 写缺口 |
| 规则 | `status:"候选"`、`use:"仅供查阅"`、`checks:[]`（没有可执行判定依据就不编检查项）、`artifact_verified:false` |
| 建议 | `action:"待比对"`、`baseline:{checked:false,match:null,ref:null,before:null}`、`published_delta:0`、`route:"补证与比对"` |

**ID 规则**（合并脚本会重写为稳定 ID，所以只需保证暂存目录内自洽）：
- 文章 `A-tmp-<简短英文或拼音 slug>`；规则 `<文章 ID>-R01、-R02…`；建议 `C-<文章 ID>`。
- 证据 `S01、S02…` 在文章内唯一；检查项 `<规则 ID>-T01…`。
- 规则 `evidence_ids`、建议 `evidence_ids` 只能引用**同一文章修订**内的证据编号。

**证据 `evidence[]`**：每项 `{ id, kind, locator, excerpt }`。
- 对话：`kind:"对话"`，`locator:"opencode-session:<session_id>#L<seq>"`（就是 inbox 里的消息 ID 前面加 `opencode-session:`），`excerpt` 必须是该消息的**原文摘录**（≤ 200 字，不要改写）。
- 文件/代码：`kind:"代码"`，`locator:"file:<相对路径>#L<行号>"`；设计稿 `kind:"设计节点"`。定位失效就标记补证，不要把"参考图 2"之类口述改写成图像事实。
- 身份只用化名 `d_xxx`，绝不写姓名、邮箱、账号。

**范围 `scope`**：`level` 用 `project`，`project_id` 取 inbox 的 `project_id`（用户另有指定除外），`version` 用对话中可确认的版本，确认不了写 `"unknown"`，`context` 写一句"产品 · 页面/主题"，`domain` 可为 null。

**建议里的统计**：`counts` 用 `{designers, tasks, modules, opposing_tasks}`——`designers` 按独立化名数，`tasks` 按独立需求，`modules` 按涉及子分类，`opposing_tasks` 按互斥定稿数；没法统计的字段填 `null`，不要填 0。`window` 写统计窗口 `{start, end, timezone}`。`minimum` 写当时适用的门槛快照：按文章 `subcategory` 取 `thresholds.json` 的 `by_subcategory`（例如 设计还原 → `{designers:2,tasks:2,modules:1}`，布局与适配规范 → `{designers:2,tasks:3,modules:2}`）；页面框架 / 指标口径 / 可用性评测 三类未配置门槛，写 `null`，不要套用其他分类的数值。`review_question` 写一句必须由人判断的问题；`missing` 写证据缺口。

**`route` 的取值**（来自验收用例的"预期去向"）：补证与比对（默认）、项目候选（单项目可信记录）、常规专家队列（达到普通门槛）、合并争议（互斥定稿）、继续观察（接近门槛但未到）、执行问题（生成违反已知规范，不改规范）、冲突核查（提议改强制条款）、保留观察与假设（研究类）、待比对（缺生效目录）。没有正式目录可比对时，`action` 保持 `待比对`，`baseline.checked` 为 false。

## 5. 校验（错误清零才能合并）

```sh
node "$SKILL_DIR/scripts/validate-knowledge.mjs" --staging ./knowledge/_staging/<run> --inbox ./knowledge --real-only
```

三层：结构（schema）、跨文件（`rule_ids` 一致、引用可解析、ID 唯一、状态/用途）、证据定位（inbox 里能否找到该消息、excerpt 是否出自该消息）。警告尽量也处理掉；`--strict-locators` 可把定位问题升级为错误。

## 6. 合并到知识库

```sh
node "$SKILL_DIR/scripts/merge-knowledge.mjs" --from ./knowledge/_staging/<run> --into ./knowledge --report ./knowledge/_staging/<run>/merge-report.json
```

- 临时 ID 被重写为稳定 ID：`A-tmp-…` → `A-xxxxxxxxxx`（标题 + 分类 + 项目的哈希），同一知识再次提取得到同一 ID，内容相同即跳过（验收 F01、F07）。
- 同 ID 不同内容默认原地替换并备份到 `_backup/<时间>/`；加 `--keep-history` 则追加为修订号 +1（此时规则与建议也要指向新修订，否则会被阻塞）。
- 引用悬空、`rule_ids` 与实际规则不一致、`example=true`、`schema_version≠2.0` 都会阻塞写入，按提示修 staging 再跑。
- 文件扩展名默认 `.jsonl`；若知识库里已有同名 `.json` 文件则沿用（与 `04-开发对接` 示例包一致）。新建时想用 `.json` 加 `--ext json`。

## 7. 汇报

写 `./knowledge/_staging/<run>/extract-report.json`（采集 run_id、分析的会话数与消息数、各分类文章数、新增/替换/跳过记录数、合并报告路径、待补证的缺口列表），然后只向主代理返回一段摘要：路径、数量、需要人判断的 `review_question`。不要贴对话原文。

## 不要做的事

- 不把 AI 的建议、探索、未确认的尝试写成规则；不给没有证据的关键参数赋值。
- 不把示范样例（`example: true`）或 DEMO 项目写进知识库。
- 不直接编辑 `articles/rules/changes` 正式文件，不删除 `_backup`。
- 不在记录或汇报中写入真实身份信息。
- 用户只要"看看有什么知识"时，只做 1–3 步并汇报发现，不要合并。

## 排错

| 现象 | 处理 |
|---|---|
| 采集到 0 个会话 | 先看 `runs/<run_id>.json`：`skipped_unchanged` 大于 0 说明没有新会话，`_inbox` 里已有的会话照常可用，不是错误；真的一个都没有时检查 OpenCode 数据目录（`$XDG_DATA_HOME/opencode` 或 `~/.local/share/opencode`）下是否有 `opencode.db`，装在别处时传 `--db <路径>`；`--since` 太窄也会全被过滤 |
| 提示不是 OpenCode v2 会话库 / 没有 session_v2 表 | `--db` 指向的不是 v2 的 `opencode.db`（v1 的 `session` 表不读） |
| 消息 ID 对不上 | 以 inbox 文件里的 `id` 为准，不要自己拼序号 |
| 合并提示"rule_ids 与实际规则不一致" | 文章的 `rule_ids` 必须等于绑定到它的规则集合；检查是否漏写/多写规则 |
| 想重新采集 | 加 `--force`；默认按会话的最后活动时间 + 消息数增量 |
