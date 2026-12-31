# 子代理验收测试案例

这些案例回答一个问题：**knowledge_extractor 子代理拿到一段 OpenCode 会话后，提取结果是否符合《设计知识提取与评审 V2.0》与 SKILL.md 的要求**——该成为规则的成为规则、不该成为规则的不出现、证据可反查、重复提取不膨胀。

每个案例包含四部分：

| 部分 | 说明 |
|---|---|
| 合成会话 `sessions[]` | 可写成 OpenCode v2 会话库的合成对话（含注入的 `<environment_context>`、`<system-reminder>`、子代理回执等噪声，采集器须正确处理） |
| 指令 `prompt` | 对 OpenCode 说的话，显式指向合成会话库（`--db`）与 `./knowledge`，不会碰真实会话 |
| 预期 `expected` | `run-cases.mjs` 的 evaluate 可自动判定的结果：数量、必须包含的记录、禁止出现的文本、跨会话证据、全局禁止项 |
| 必须满足 `must_satisfy` | 需要人核对的约束（语义层面），配合自动判定一起看 |

## 案例一览

| ID | 场景 | 覆盖 | 自动判定的要点 | 黄金答案 |
|---|---|---|---|---|
| T01 | 明确确认的设计决定（基准） | SKILL §3 明确确认；F13 | 1 篇文章 2 条规则 1 条建议；规则含 `#F28C28` 与「告警」；缺口提到深色主题；counts 1/1/1 | 有 |
| T02 | AI 建议未被采纳 | F04 | 只有「高度 128」成为规则；任何规则不得含「渐变」 | 无 |
| T03 | 先确认后撤销并给出替代 | F05 | 2 条规则（加载态 / 恢复手动重试）；不得含「自动重试」 | 无 |
| T04 | 一句话三个判断 | 迁移说明 §3 | 恰好 3 条规则；含「300」的 2 条、含「1000」的 1 条 | 无 |
| T05 | 同一需求跨两个会话 | F02 / F01 | 1 篇文章 2 条规则；证据同时引用两个会话；counts 1 人 1 任务 | 无 |
| T06 | 用户研究观察 | F19 | 文章归「用户研究与评测」；规则最多 2 条且不得含「改名」「我的课程」 | 无 |
| T07 | 纯代码修复 | SKILL「不算设计知识」 | 零记录（允许知识库为空） | 无 |
| T08 | 关键参数缺失 | 内容完整性；F11 | 规则最多 1 条且不得出现 `\d{3,4} px` 类阈值；缺口与建议都提到阈值 | 无 |
| T09 | 重复提取幂等 | F01 / F07 | 第二次提取后文件行数不变、合并报告为 noop | 有（复用 T01） |

T01–T08 的会话都是单机会话，因此化名只有一位设计师（`counts.designers = 1`）；F03「两位设计师确认」需要两台机器的会话，暂不在案例中。

## 运行

```sh
# 不需要模型：生成 → 采集 → 用黄金答案模拟一次完美提取 → 合并 → 自动判定（T01、T09）
npm run test:cases:opencode:golden   # = node testcases/run-cases-opencode.mjs all --golden

# 需要 OpenCode v2：让真正的 knowledge_extractor 子代理提取全部 9 个案例（本包会自动链接进案例目录，不必全局安装）
npm run test:cases:opencode         # = node testcases/run-cases-opencode.mjs all

# 单个案例 / 分步执行 / 指定工作目录
node testcases/run-cases-opencode.mjs all --case T04 --model provider/model[#variant]
node testcases/run-cases-opencode.mjs generate --case T01 --work ./tc-work
node testcases/run-cases-opencode.mjs collect  --case T01 --work ./tc-work
node testcases/run-cases-opencode.mjs extract  --case T01 --work ./tc-work   # opencode run，输出在 <work>/T01/_opencode/
node testcases/run-cases-opencode.mjs check    --case T01 --work ./tc-work   # 只判定，写 <work>/T01/check.json
node testcases/run-cases-opencode.mjs list
```

工作目录默认在系统临时目录下的 `opencode-knowledge-testcases/`；`--json` 输出机器可读的判定结果。退出码：0 全部通过，1 有未通过项，2 用法或环境错误（例如 `opencode` 不可用）。

提取由 `opencode run --format json --agent build --auto --archived` 完成：主代理按指令把任务委派给 `knowledge_extractor` 子代理（指令显式传 `--db <合成库>`，不会碰真实会话库），子代理只在案例目录下写 `./knowledge`。原始事件流保存在 `_opencode/events.jsonl`，主代理的最终回复在 `_opencode/last-message.md`。

## 判定规则

1. `validate-knowledge.mjs --dir ./knowledge --inbox ./knowledge --real-only --strict-locators` 必须 0 错误：结构、跨文件引用、证据定位反查（excerpt 必须是该消息原文）。
2. `expected` 的每条断言都要成立：
   - 数量：`count` 精确，或 `count_max` / `count_min`；
   - 记录必须包含：文章按标题 / 分类 / 子分类 / tag / 规则数 / 缺口关键词匹配；规则按 when / then 文本；建议按 action / counts / missing / review_question；
   - 禁止项：`forbidden` 子串、`forbidden_regex` 正则（规则文本与 fields）；`rules_with_text` 要求含某文本的规则恰好 n 条；
   - `evidence_sessions`：文章证据的定位必须覆盖指定会话；
   - 全局：不含真实邮箱、`DEMO-` 示例项目、`"example": true`。
3. `must_satisfy` 是人工核对项，例如「撤回的那条消息应被引用为证据」「汇报里不要贴对话原文」。

## 新增一个案例

在 `cases.mjs` 的 `CASES` 里追加：写 `sessions`（`cwd` + 若干 `turns`）、`expected`、`must_satisfy`；若想让它在 golden 模式下也能跑，再加 `golden: "<ID>.json"`（证据用 `{ session, turn }` 指向会话中的第几条消息，运行器会解析成真实定位与原文）。最后在 `test/test-cases.test.mjs` 里为它加一条「完美产出通过、典型错误被拦截」的断言，保证判定器本身有效。

## 在 OpenCode 里手动试

不开运行器也可以直接对 OpenCode 说（把会话库换成 `generate` 产出的路径）：

```text
用 knowledge_extractor 子代理从 OpenCode 会话里提取设计知识：会话库是 <work>/T02/opencode-data/opencode.db，
采集时请传 --db <work>/T02/opencode-data/opencode.db（不要加时间范围），知识库放在当前目录的 ./knowledge。
完成后只汇报统计和文件位置。
```

然后用 `node testcases/run-cases.mjs check --case T02 --work <work>` 自动判定（工作目录与运行器共用）。
