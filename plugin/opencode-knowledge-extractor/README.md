# opencode-knowledge-extractor —— OpenCode v2 插件子代理：设计知识提取器

一个 **OpenCode v2 插件**，加载时注册自定义子代理 `knowledge_extractor` 和它依赖的 **技能 `knowledge-extraction`**
（SKILL.md + 采集 / 校验 / 合并脚本 + 规范真源）。子代理从**本机 OpenCode v2 自己的会话库**
（`~/.local/share/opencode/opencode.db` 的 `session_v2` / `session_message` 表）里采集用户对话，
按《设计知识提取与评审 V2.0》规范分类提取知识，经校验后合并到本地知识库的 `articles / rules / changes` 文件。

流程分五步：采集（`collect-opencode-sessions.mjs`，会话库 → 匿名化对话 inbox）→ 判定与分类（子代理按 SKILL.md）→
暂存（`_staging/<run>/`）→ 校验（`validate-knowledge.mjs`）→ 合并（`merge-knowledge.mjs`，稳定 ID、幂等、备份）。
证据定位统一为 `opencode-session:<会话 id>#L<序号>`。

## 组成

```text
opencode-knowledge-extractor/                ← OpenCode v2 插件目录（也是 npm 包 / 本地插件）
├── index.js                                  ← 插件 server part：Plugin.define → 注册子代理 + 技能 + 命令
├── defs.mjs                                   ← 读子代理 Markdown 与 SKILL.md（只拆 frontmatter，不改内容）
├── package.json                              ← 插件清单（exports "." → index.js）+ 测试脚本
├── install.sh                                ← 安装到 OpenCode 会自动发现的位置（全局 / 项目 / 符号链接）
├── plugin/
│   ├── agents/knowledge-extractor.md         ← 子代理定义（OpenCode Markdown agent：description / mode / 正文=system prompt）
│   └── skills/knowledge-extraction/          ← 技能：SKILL.md、scripts/、references/
│       ├── SKILL.md                          ← 流程手册（采集 → 判定 → 暂存 → 校验 → 合并 → 汇报）
│       └── scripts/
│           ├── collect-opencode-sessions.mjs ← 采集：OpenCode v2 会话库（SQLite）→ 匿名化对话 inbox（增量、去重）
│           ├── opencode-db.mjs                ← 读 SQLite 的最小封装（node:sqlite，回退 sqlite3 命令）
│           ├── validate-knowledge.mjs        ← 校验：schema + 跨文件约束 + 证据定位反查
│           ├── merge-knowledge.mjs           ← 合并：暂存 → 知识库（稳定 ID、幂等、备份）
│           └── lib.mjs / json-schema-mini.mjs ← 公共库（cleanUserText、参数 / JSONL / 稳定 ID；迷你 JSON Schema 校验器）
├── testcases/                                ← 验收案例 + OpenCode 运行器与合成会话库
└── test/                                     ← node:test：插件层、采集器、验收判定器、校验 / 合并、install.sh
```

为什么是「插件 + 子代理」：OpenCode v2 的子代理可以写成 Markdown 文件（`.opencode/agents/` 或 `~/.config/opencode/agents/`），
但技能要另放进 skills 目录、两边分别安装。做成插件后 `index.js` 在加载时把两者一起注册（`ctx.agent.transform` /
`ctx.skill.transform`），一个目录拷进去就齐了；`plugin/agents/knowledge-extractor.md` 也可以单独当 Markdown agent 用（见下文）。

## 安装

```sh
./install.sh                     # 全局（复制）：~/.config/opencode/plugins/opencode-knowledge-extractor/，所有项目可用
./install.sh --link              # 全局（符号链接）：改文件后 touch index.js 即可热重载
./install.sh --project <项目目录>  # 项目安装：<项目>/.opencode/plugins/opencode-knowledge-extractor/，只对该项目生效
./install.sh --uninstall [--project <目录>]
```

脚本按 POSIX sh 写，macOS 自带的 bash 3.2 在 UTF-8 locale 下也验证过（含复制 / 链接 / 卸载 / dry-run，见 `test/install.test.mjs`）。

或不装、直接在 `opencode.json(c)` 里引用本目录（可带插件选项）：

```jsonc
{ "plugins": [{ "package": "/abs/path/opencode-knowledge-extractor", "options": { "model": "provider/model#variant" } }] }
```

OpenCode 会从 `.opencode/plugins/` 与 `~/.config/opencode/plugins/` 自动发现插件目录，并从 `index.js` 加载。
配置目录有监听，改动会自动重载；也可以执行 `opencode reload`，然后**新开一个会话**。验证：

```sh
opencode debug agents | grep -A2 knowledge_extractor       # 应看到 knowledge_extractor（"mode": "subagent"）
opencode api skill.list -H "x-opencode-directory:$PWD" | grep knowledge-extraction   # 技能已注册（首次查询可能还在加载，再查一次）
opencode api command.list -H "x-opencode-directory:$PWD"   # 命令 /knowledge-extractor
```

运行环境：脚本零 npm 依赖。OpenCode 采集器读 SQLite 需要 **Node ≥ 22.5**（内置 `node:sqlite`）或本机有 `sqlite3` 命令
（macOS 自带）；校验 / 合并脚本仍是 Node ≥ 20。OpenCode 服务运行中也可以直接读（只读查询，不锁库）。

## 使用

在 OpenCode 里直接说需求即可，不必点名子代理。插件默认把技能对主代理**隐藏**（`autoinvoke=false`），主代理只能从子代理描述里
看到这项能力，需求匹配时会自己把任务委派给 `knowledge_extractor`（后台子会话运行，完成后只回一段摘要，对话原文不进主代理）：

```text
我们最近在 OpenCode 里讨论了不少设计上的决定，帮我把最近的设计讨论整理成设计知识库，存到 ./knowledge
把 /path/to/proj 相关的对话沉淀成设计规范库，不要动现有知识库，先告诉我有什么
/knowledge-extractor          ← 命令：发出"用 knowledge_extractor 子代理从最近的 OpenCode 对话里提取设计知识，存到 ./knowledge"
用 knowledge_extractor 子代理 …   ← 也可以直接点名
```

子代理自己用 `skill` 工具加载技能（对模型隐藏不影响按 ID 加载，加载不到就读 system prompt 里给出的技能目录）。
如果希望主代理也能自己加载技能、在主会话里直接做（会把 inbox 和 references 读进主代理上下文），在 `opencode.json(c)` 里设
`"options": { "skillAutoinvoke": true }`。子代理是否被委派最终由模型按描述判断；想确定性触发就用命令或点名。

输出目录结构：

```text
./knowledge/
├── articles.jsonl  rules.jsonl  changes.jsonl   ← 知识库正式文件（由 merge 脚本写）
├── _inbox/sessions/<id>.json, manifest.jsonl, runs/   ← 采集产物（匿名化对话，manifest 带会话标题）
├── _staging/<run>/articles.jsonl … merge-report.json  ← 一次提取的暂存结果
├── _runs/merge-*.json, _backup/<时间>/          ← 合并报告与备份
└── _state/collector-opencode.json               ← 增量游标
```

## 工作流程

1. **采集** `collect-opencode-sessions.mjs`：读 OpenCode v2 会话库；只留用户与助手的真实文字——`user` 消息取 `text`，
   `assistant` 消息取 `content` 里的 `text` 片段；剔除 `synthetic`（`<system-reminder>`、子代理回执 `<background-result>`）、
   `system`、`compaction`、`idle`、模型/代理切换等系统消息以及 reasoning / tool 片段，附件只留文字。每条消息 ID 为
   `<session_id>#L<seq>`（seq 是 OpenCode 给每条消息的稳定序号，重复采集不产生新消息）；身份替换为化名 `d_xxxxxxxxxxxx`；
   按会话最后活动时间 + 消息数增量；默认排除子代理会话（`parent_id` 非空）、归档会话与没有用户消息的空会话。
   支持 `--db`、`--since 7d`、`--until`、`--cwd`、`--project`、`--project-map`、`--limit`、`--include-subagents`、
   `--include-archived`、`--force`、`--dry-run`、`--json`，可放后台运行。
2. **判定与分类**（子代理阅读 inbox，按 SKILL.md）：只有设计师明确确认/定稿的内容才成为规则；AI 建议未采纳只是线索；撤销的确认不作为依据；按 设计规范 / 设计方法与实践 / 设计架构 / 业务知识 / 用户研究与评测 分类。
3. **暂存** `_staging/<run>/`：写 `articles/rules/changes.jsonl`（`example:false`，新文章用临时 ID `A-tmp-…`，证据定位 `opencode-session:<id>#L<seq>` + 原文 excerpt）。
4. **校验** `validate-knowledge.mjs`：迷你 JSON Schema（覆盖 `schema.json` 用到的全部关键字）+ 跨文件约束（说明文档 §4 第 1 项）+ 可选的 inbox 证据反查（验收第 6 项）。`--real-only` 把 `example=true` 当错误。
5. **合并** `merge-knowledge.mjs`：临时 ID → 稳定哈希 ID（同知识再提取同 ID，内容相同跳过）；同 ID 不同内容默认原地替换并备份，`--keep-history` 追加修订号；引用悬空 / `rule_ids` 不一致 / 示例数据一律阻塞。

## 脚本速查

| 脚本 | 常用参数 |
|---|---|
| `collect-opencode-sessions.mjs` | `--db <opencode.db>`（默认 `~/.local/share/opencode/opencode.db`）`--out ./knowledge` `--since 7d` `--until` `--cwd <目录>（匹配该目录及其子目录）` `--project <id>` `--project-map map.json` `--include-subagents` `--include-archived` `--limit N` `--force` `--dry-run` `--json` |
| `validate-knowledge.mjs` | `--dir <知识库>` 或 `--staging <目录>` 或三个文件路径；`--inbox ./knowledge` `--strict-locators` `--real-only` `--type rules` `--json` |
| `merge-knowledge.mjs` | `--from <暂存目录>` `--into ./knowledge` `--keep-history` `--allow-dangling` `--ext json` `--dry-run` `--report <path>` `--json` |

退出码：0 成功，1 校验失败/有阻塞，2 用法错误。子代理通过 bash 运行它们：`node <技能目录>/scripts/collect-opencode-sessions.mjs …`
（技能目录会出现在子代理的 system prompt 末尾，也是 skill 工具给出的 base directory）。

## 插件选项

`opencode.json(c)` 里 `plugins` 条目的 `options`：

| 选项 | 默认 | 说明 |
|---|---|---|
| `model` | 不设 → 继承父会话模型 | `"provider/model#variant"`；需要更高推理强度时在模型支持的情况下用 `#variant` |
| `color` | `#F28C28`（agent 文件 frontmatter） | 子代理在界面里的颜色 |
| `agent` / `skill` / `command` | `true` | 设 `false` 则不注册对应部分 |
| `skillAutoinvoke` | `false` | `false`：技能不进主代理的可用技能列表，主代理只能委派给子代理（默认）；`true`：主代理也能自己加载技能做 |
| `prompt` | 见 `defs.mjs` 的 `DEFAULT_PROMPT` | `/knowledge-extractor` 命令发出的指令 |

子代理权限：沿用 OpenCode 新建自定义代理的默认策略，另外把「子代理无法向用户提问」落实为 `question: deny`
（与内置 `general` 子代理一致）；要读写项目外的目录时按 OpenCode 的 `external_directory` 规则处理。

## 不用插件、只要子代理

把 `plugin/agents/knowledge-extractor.md` 复制到 `~/.config/opencode/agents/`（或项目 `.opencode/agents/`），
把 `plugin/skills/knowledge-extraction/` 复制到 `~/.config/opencode/skills/`。两种方式二选一，不要同时装。

## 测试

```sh
npm test                      # node --test test/*.test.mjs：39 个用例（插件层 4 + OpenCode 采集器 8 + 验收判定器 10 + OpenCode 验收案例 3 + 校验 6 + 合并 4 + install.sh 5）
npm run test:cases:opencode:golden   # 不用模型：黄金答案模拟一次完美提取，验证 采集 → 合并 → 判定 链路（T01、T09）
npm run test:cases:opencode   # OpenCode 运行器：合成 OpenCode v2 会话库 → 真正的 knowledge_extractor 子代理提取全部 9 个案例
node testcases/run-cases-opencode.mjs all --golden --case T01   # 同上，但用黄金答案、不用模型
```

`testcases/run-cases-opencode.mjs` 复用共享判定器 `run-cases.mjs`（案例定义、自动判定 evaluate、黄金答案、check），
把 generate / collect 做成 OpenCode v2 格式（`opencode-fixture.mjs` 把合成对话写进 SQLite 会话库，并加入 synthetic / system / tool / reasoning 噪声），
extract 用 `opencode run --auto --archived --agent build "<指令>"`（指令显式传 `--db <合成库>`，不会碰真实会话库；`--archived` 让测试
会话不进 OpenCode 会话列表、也不会被采集器采集；指令前加一句当前目录的绝对路径，避免主代理猜错 `./knowledge` 的位置），
并先把本包链接进案例目录的 `.opencode/plugins/`，所以不必全局安装插件：

```sh
node testcases/run-cases-opencode.mjs all --case T01 --model provider/model   # 单个案例
node testcases/run-cases-opencode.mjs extract --case T04 --work ./tc-work     # 只重跑提取，再 check 复判
```

单元与 CLI 用例含合成会话库、消息过滤、seq 稳定 ID、子代理 / 归档 / 空会话排除、增量、`--cwd` 目录边界、符号链接调用、
`opencode-session` 证据反查、幂等合并、备份、阻塞。验收案例（`testcases/`）每个都是一段合成的对话 + 预期提取结果 + 自动判定，覆盖明确确认、
AI 建议未采纳、撤销、拆分判断、跨会话、研究观察、零产出、参数缺失、幂等，详见 [testcases/README.md](testcases/README.md)。

## 与 `04-开发对接` 的对应关系

- 规范真源拷贝在 `plugin/skills/knowledge-extraction/references/`（字段与迁移说明.md、schema.json、三份样例、分流验收用例.csv），校验器默认读这里的 `schema.json`。
- 样例文件是 JSONL 内容但扩展名为 `.json`；合并脚本默认写 `.jsonl`，若知识库里已有同名 `.json` 文件则沿用，新建时也可 `--ext json`。
- `thresholds.json` 的普通门槛（3 人 / 5 任务 / 2 模块）是由验收用例 F12、F13 反推的，规范正文未显式给出数值，使用前请确认。

## 已知限制

- 采集器按 OpenCode v2 的表结构（`session_v2` / `session_message`）读取；OpenCode 升级后若表结构变化需同步调整（v1 的 `session` 表不读）。
- 默认会话库优先读 `opencode.db`；`opencode-local.db`（local 通道）只有在 `opencode.db` 不存在时才会用，主要使用 local 通道时需显式传 `--db`。
- 会话库只有一个时无法区分多台机器的使用者，`counts.designers` 只能按化名数统计；要合并多台机器需各自采集后汇总。
- 没有正式的"现行规范目录"，所以建议记录默认 `action: 待比对`、`baseline.checked: false`，不会自动判新增或发布。
- 插件 API 以 `@opencode/plugin` 2.6.x 为准（本机 OpenCode v2.6.7 验证）；OpenCode 大版本升级后若 `ctx.agent` / `ctx.skill` 接口变化，只需改 `index.js`。
- 子代理无法向用户提问；不确定之处记入 `gaps` / `review_question`，由专家评审环节处理。
