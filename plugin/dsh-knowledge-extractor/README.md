# dsh-knowledge-extractor —— DeepSeek Harness 子智能体：设计知识提取器

一个 DSH bundle，声明一个 Agent preset（子智能体 `knowledge_extractor`）和一个让主智能体直接委派给它的 `knowledge_extractor` 工具，把本机 DeepSeek Harness 会话里的用户对话按《设计知识提取与评审 V2.0》转成可评审的设计知识记录。

判定规则、分类表、暂存格式、校验与合并全部遵循《设计知识提取与评审 V2.0》规范；规范真源在 `skills/knowledge-extraction/references/` 下。

数据来源是本机 **DSH** 的会话日志：`$DSH_HOME/sessions`（默认 `~/.dsh/sessions`）。

## 目录

```text
dsh-knowledge-extractor/
├── package.json          ← DSH bundle 清单（dsh.bundle.patch）
├── cordis.patch.yml      ← preset-knowledge-extractor（人设 + 技能 + 工具）+ tool-knowledge-extractor（委派工具）
├── skills/knowledge-extraction/   ← 技能：SKILL.md、scripts/、references/
│   └── scripts/collect-dsh-sessions.mjs   ← 读 DSH 会话（zstd 多帧 JSONL）→ 匿名化 inbox
├── locale/{en,zh}.json   ← 插件页显示的标题与简介
├── icon.svg
├── test/                 ← collect-dsh.test.mjs（采集器与定位前缀）+ shared-scripts.test.mjs（共享脚本回归）
└── README.md
```

## 数据源：DSH 会话日志

| 项 | 值 |
|---|---|
| 根目录 | `$DSH_HOME/sessions`，`$DSH_HOME` 未设置时为 `~/.dsh/sessions`；`--sessions-dir <目录>` 可覆盖 |
| 布局 | `<根>/--<规范化 cwd>--/<会话目录>/session.v4.jsonl.zstd`（逐批次追加的 zstd 帧；`compression: none` 时是 `session.vN.jsonl` 明文）。会话目录名不固定：顶层会话为 `session-<uuid>`，子代理会话为 `<uuid>`；采集器以日志头部 `id` 为准，不依赖目录名 |
| 采什么 | `user/message` 且 `source.kind === "user"` 的真实用户输入；`assistant/message` 的 `text` 块 |
| 不采什么 | 宿主注入的 `runtime-context` / `skill-catalog` / `time-context` / `model-selection` / `tool-jobs` / `user-approval`（同类 user 角色）；reasoning、工具调用；子代理/分叉会话（头部 `delegationDepth > 0`、`origin: "subagent"` 或带 `parentSession`），除非 `--include-subagents`；空会话 |
| 消息 ID | `<session_id>#L<事件 seq>`，证据定位写成 `dsh-session:<session_id>#L<seq>`；追加日志里 `seq` 不变，重复采集不产生新消息 |
| 增量 | 按文件大小/mtime；正在写入的会话也能读（尾部撕裂帧自动丢弃） |
| 身份 | 化名 `d_xxxxxxxxxxxx` = sha256(`$DSH_HOME` + 系统用户名)，不含真实身份 |

采集器参数：`--since 7d` `--until` `--cwd <前缀>` `--limit N` `--project` `--project-map` `--include-subagents` `--force` `--dry-run` `--json`；inbox/manifest/runs/state 的产物结构见 [skills/knowledge-extraction/SKILL.md](skills/knowledge-extraction/SKILL.md)。

## 安装

在 DSH 会话里让智能体安装（或自己在对话里说「安装这个 bundle」）：

```text
用 plugin_manager 的 install_bundle 安装 /Users/hwl/Documents/deepseek-harness/default-workspace/dsh-knowledge-extractor
```

它会把本包以 `link:` 方式链接进当前 profile，并把 patch 层加入组合。安装结果里 `application: applied` 表示已通过 HMR 生效；若提示 `restart-required`，重启 DSH。然后 **新开一个会话**：已有会话保留它启动时的工具集，新会话才会看到 `knowledge_extractor` 工具和 `knowledge_extractor` 预设。

验证：插件页（或 `plugin_manager list_plugins`）应能看到 `preset-knowledge-extractor` 与 `tool-knowledge-extractor` 两行处于激活状态；新会话里问「有哪些委派工具 / 子智能体」，应能看到 `knowledge_extractor`。

卸载：`plugin_manager remove_bundle`，目标是 `@local/dsh-knowledge-extractor`。

## 使用

在 DSH 里直接说：

```text
用 knowledge_extractor 子代理从最近 7 天的对话里提取设计知识，存到 ./knowledge
只看某个项目：从 /path/to/proj 相关的对话里提取，不要动知识库，先告诉我有什么
```

主智能体调用 `knowledge_extractor` 工具后立即得到 `started subagent <id>`，子智能体在后台跑完整流程（采集 → 读规范 → 判定分类 → 暂存 → 校验 → 合并 → 汇报），结束后主智能体只收到一段摘要（会话数、新增/替换/跳过的记录数、输出位置、待人判断的问题），对话原文不会回到主线程。工作流程、输出目录结构见 [skills/knowledge-extraction/SKILL.md](skills/knowledge-extraction/SKILL.md)。

也可以不经过主智能体，直接把会话的 Agent 预设切成 `knowledge_extractor`，自己给它任务。

## 测试

```sh
npm test   # 15 项
  test/collect-dsh.test.mjs   采集器：zstd 帧切分与撕裂尾、注入过滤、子代理识别、--cwd 按路径段匹配、
                              CLI 增量/过滤、dsh-session 定位解析与反查（13 项）
  test/shared-scripts.test.mjs  共享脚本回归：检查项 ID 随规则 ID 改写、经符号链接调用时 main 真正执行（2 项）
```

## 已知限制

- 读取压缩会话需要 **Node ≥ 22.15**（`zlib.zstdDecompressSync`）；DSH 自带与当前 `PATH` 上的 Node 都满足，更老的 Node 请换用明文会话根。
- 会话文件格式（`session.v4.jsonl.zstd`、事件类型与 `source.kind`）基于当前 DSH 版本 0.2.1-rc.4；DSH 升级后若格式变化需同步调整采集器。
- DSH 只在一层深度发现技能（`<root>/<name>/SKILL.md`），本包按此布局挂载；`customSkillDirs` 用 `!!js` 在激活时定位本包目录，定位不到时返回空列表（不挂自定义技能根，项目/用户默认技能根不受影响）。注意不能返回 `''`：`dsh-skill-filesystem` 会对每个自定义根做 `resolve()`，而 `resolve('')` 就是当前工作目录，会让会话所在目录被当成技能根扫描。新会话里加载不到 `knowledge-extraction` 技能时先查这里。
- 图标为原创 SVG，安装后请在插件页确认显示正常。
