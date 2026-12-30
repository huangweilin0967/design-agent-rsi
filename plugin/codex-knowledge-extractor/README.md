# codex-knowledge-extractor —— Codex 子代理：设计知识提取器

一个 **Codex 自定义子代理（custom agent）** 加一套 **技能与脚本**：从本机 Codex 的会话记录里采集用户对话，按《设计知识提取与评审 V2.0》规范（`04-开发对接` 包）分类提取知识，经校验后合并到本地知识库的 `articles / rules / changes` 文件。只在 Codex 内使用。

## 组成

```text
codex-knowledge-extractor/                 ← 本地 marketplace 根（.agents/plugins/marketplace.json）
├── install.sh                              ← 安装子代理 + 技能到 Codex
├── plugin/                                 ← 插件本体（plugin.json / .codex-plugin/plugin.json）
│   ├── agents/knowledge-extractor.toml     ← 子代理定义：name / description / developer_instructions
│   └── skills/knowledge-extraction/
│       ├── SKILL.md                        ← 子代理的流程手册（采集 → 判定 → 暂存 → 校验 → 合并 → 汇报）
│       ├── scripts/
│       │   ├── collect-codex-sessions.mjs  ← 采集：rollout JSONL → 匿名化对话 inbox（增量、去重）
│       │   ├── validate-knowledge.mjs      ← 校验：schema + 跨文件约束 + 证据定位反查
│       │   ├── merge-knowledge.mjs         ← 合并：暂存 → 知识库（稳定 ID、幂等、备份）
│       │   └── lib.mjs / json-schema-mini.mjs
│       └── references/                     ← 规范真源：字段与迁移说明.md、schema.json、样例、验收用例、门槛
├── testcases/                              ← 子代理验收案例：合成会话 + 预期 + 自动判定运行器
│   ├── cases.mjs  golden/  run-cases.mjs  README.md
└── test/                                   ← node:test，30 个用例
```

为什么是「子代理 TOML + 技能」而不是把 agent 放进插件：Codex 的插件清单只打包 skills / MCP / hooks，自定义子代理必须放在 `~/.codex/agents/`（个人）或项目 `.codex/agents/`，技能从 `~/.agents/skills/` 加载且子代理会继承父级技能。

## 安装

```sh
./install.sh            # 子代理 → ~/.codex/agents/，技能 → ~/.agents/skills/
./install.sh --link     # 符号链接，便于改文件后直接生效（仍需新开会话）
./install.sh --project <项目目录>   # 安装到项目的 .codex/agents/ 与 .agents/skills/
./install.sh --uninstall
```

然后**新开一个 Codex 会话**（子代理与技能在会话启动时加载）。验证：问 Codex「有哪些自定义 agent？」，应能看到 `knowledge_extractor`。

想走插件通道分发技能部分：`codex plugin marketplace add <本目录绝对路径>`，再在 `/plugins` 里启用 `codex-knowledge-extractor`；子代理 TOML 仍需由 `install.sh` 安装（或在 `config.toml` 里用 `[agents.knowledge_extractor] config_file = "<路径>"` 指向 TOML）。

## 使用

在 Codex 里直接说：

```text
用 knowledge_extractor 子代理从最近 7 天的 Codex 对话里提取设计知识，存到 ./knowledge
只看某个项目：从 /path/to/proj 相关的对话里提取，不要动知识库，先告诉我有什么
```

Codex 会把它作为**后台子线程**启动（`/subagents` 可查看进度），主线程可以继续别的事；完成后只收到一段摘要（会话数、新增/替换/跳过的记录数、输出位置、待人判断的问题），对话原文不会回到主线程。

输出目录结构：

```text
./knowledge/
├── articles.jsonl  rules.jsonl  changes.jsonl   ← 知识库正式文件（由 merge 脚本写）
├── _inbox/sessions/<id>.json, manifest.jsonl, runs/   ← 采集产物（匿名化对话）
├── _staging/<run>/articles.jsonl … merge-report.json  ← 一次提取的暂存结果
├── _runs/merge-*.json, _backup/<时间>/          ← 合并报告与备份
└── _state/collector.json                        ← 增量游标
```

## 工作流程

1. **采集** `collect-codex-sessions.mjs`：扫描 `$CODEX_HOME/sessions` 与 `archived_sessions` 下的 rollout JSONL，剔除 Codex 注入的 `<environment_context>`、`<user_instructions>`、AGENTS.md 上下文，只留用户与助手消息；每条消息 ID 为 `<session_id>#L<行号>`（稳定，重复采集不产生新消息）；身份替换为化名 `d_xxxxxxxxxxxx`；按文件大小/mtime 增量，默认排除子代理会话与空会话。支持 `--since 7d`、`--cwd`、`--project`、`--project-map`、`--limit`、`--dry-run`、`--json`，可放后台运行。
2. **判定与分类**（子代理阅读 inbox，按 SKILL.md）：只有设计师明确确认/定稿的内容才成为规则；AI 建议未采纳只是线索；撤销的确认不作为依据；按 设计规范 / 设计方法与实践 / 设计架构 / 业务知识 / 用户研究与评测 分类。
3. **暂存** `_staging/<run>/`：写 `articles/rules/changes.jsonl`（`example:false`，新文章用临时 ID `A-tmp-…`，证据定位 `codex-session:<id>#L<n>` + 原文 excerpt）。
4. **校验** `validate-knowledge.mjs`：迷你 JSON Schema（覆盖 `schema.json` 用到的全部关键字）+ 跨文件约束（说明文档 §4 第 1 项）+ 可选的 inbox 证据反查（验收第 6 项）。`--real-only` 把 `example=true` 当错误。
5. **合并** `merge-knowledge.mjs`：临时 ID → 稳定哈希 ID（同知识再提取同 ID，内容相同跳过）；同 ID 不同内容默认原地替换并备份，`--keep-history` 追加修订号；引用悬空 / `rule_ids` 不一致 / 示例数据一律阻塞。

## 脚本速查

| 脚本 | 常用参数 |
|---|---|
| `collect-codex-sessions.mjs` | `--out ./knowledge` `--since 7d` `--cwd <前缀>` `--project <id>` `--project-map map.json` `--include-subagents` `--limit N` `--force` `--dry-run` `--json` |
| `validate-knowledge.mjs` | `--dir <知识库>` 或 `--staging <目录>` 或三个文件路径；`--inbox ./knowledge` `--strict-locators` `--real-only` `--type rules` `--json` |
| `merge-knowledge.mjs` | `--from <暂存目录>` `--into ./knowledge` `--keep-history` `--allow-dangling` `--ext json` `--dry-run` `--report <path>` `--json` |

全部零依赖，Node ≥ 20。退出码：0 成功，1 校验失败/有阻塞，2 用法错误。

## 与 `04-开发对接` 的对应关系

- 规范真源拷贝在 `plugin/skills/knowledge-extraction/references/`（字段与迁移说明.md、schema.json、三份样例、分流验收用例.csv），校验器默认读这里的 `schema.json`。
- 样例文件是 JSONL 内容但扩展名为 `.json`；合并脚本默认写 `.jsonl`，若知识库里已有同名 `.json` 文件则沿用，新建时也可 `--ext json`。
- `thresholds.json` 的普通门槛（3 人 / 5 任务 / 2 模块）是由验收用例 F12、F13 反推的，规范正文未显式给出数值，使用前请确认。

## 测试

```sh
npm test                 # node --test test/*.test.mjs：采集 / 校验 / 合并 / 验收案例判定器，30 个用例
npm run test:cases       # 验收案例运行器（golden 模式，不需要 Codex）
npm run test:cases:codex # 让真正的子代理跑全部 9 个验收案例（需要本机 Codex）
```

单元与 CLI 用例含合成 CODEX_HOME、inbox 证据反查、幂等合并、备份、阻塞。验收案例（`testcases/`）每个都是一段合成的 Codex 对话 + 预期提取结果 + 自动判定，覆盖明确确认、AI 建议未采纳、撤销、拆分判断、跨会话、研究观察、零产出、参数缺失、幂等，详见 [testcases/README.md](testcases/README.md)。本机未安装 Codex CLI 时，`--codex` 模式无法运行；真实环境里首次运行前可先用 `collect-codex-sessions.mjs --dry-run` 查看会话发现情况。

## 已知限制

- 没有正式的"现行规范目录"，所以建议记录默认 `action: 待比对`、`baseline.checked: false`，不会自动判新增或发布。
- 采集器的 rollout 解析基于当前 Codex 会话文件格式（`session_meta` / `response_item` / `event_msg` / `turn_context` / `compacted`），Codex 升级后若格式变化需同步调整。
- 子代理无法向用户提问；不确定之处记入 `gaps` / `review_question`，由专家评审环节处理。
