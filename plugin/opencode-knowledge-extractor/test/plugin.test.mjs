/**
 * OpenCode v2 插件层测试：子代理 Markdown / SKILL.md 的读取与 frontmatter 解析。
 * 只验证“插件把原定义原样交给 OpenCode”（数据源为 OpenCode v2 会话库），不涉及提取逻辑（那部分由 collect/validate/merge 的测试覆盖）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AGENT_FILE,
  AGENT_ID,
  DEFAULT_PROMPT,
  PLUGIN_ID,
  SKILL_DIR,
  SKILL_FILE,
  SKILL_ID,
  parseFrontmatter,
  readAgentDefinition,
  readSkillDefinition,
  skillPathNote,
} from '../defs.mjs';
import { readFileSync } from 'node:fs';

test('parseFrontmatter：key: value、# 注释、成对引号、CRLF、无 frontmatter', () => {
  const r = parseFrontmatter('---\r\n# 注释\r\ndescription: "甲：乙 \\"丙\\""\r\nmode: subagent\r\ncolor: \'#F28C28\'\r\n---\r\n正文一\r\n正文二\r\n');
  assert.deepEqual(r.meta, { description: '甲：乙 "丙"', mode: 'subagent', color: '#F28C28' });
  assert.equal(r.body, '正文一\r\n正文二');
  const none = parseFrontmatter('# 没有 frontmatter\n正文');
  assert.deepEqual(none.meta, {});
  assert.equal(none.body, '# 没有 frontmatter\n正文');
  // 冒号出现在值里不影响 key 的切分；不是 key: value 的行被忽略
  assert.deepEqual(parseFrontmatter('---\nurl: https://x.y/z\n- 列表项\n---\n').meta, { url: 'https://x.y/z' });
});

test('readAgentDefinition：由 knowledge-extractor.md 读到子代理定义，正文原样作为 system prompt', () => {
  const agent = readAgentDefinition();
  assert.equal(agent.id, AGENT_ID);
  assert.equal(agent.mode, 'subagent');
  assert.equal(agent.color, '#F28C28');
  assert.equal(agent.model, undefined, '不固定模型，继承父会话');
  assert.match(agent.description, /OpenCode v2 会话库/);
  assert.match(agent.description, /OpenCode 对话/);
  assert.match(agent.description, /设计知识提取与评审 V2\.0/);
  assert.match(agent.description, /子代理/);
  // 正文就是文件里 frontmatter 之后的内容（逐字节，除首尾空白）
  const text = readFileSync(AGENT_FILE, 'utf8');
  const body = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim();
  assert.equal(agent.system, body);
  // 六步工作方式与约束都在
  for (const needle of ['1. 采集', '2. 读规范', '3. 判定', '4. 产出', '5. 校验与合并', '6. 汇报', '约束：身份只用采集器给的化名']) {
    assert.ok(agent.system.includes(needle), needle);
  }
  assert.match(agent.system, /^你是 OpenCode 的「设计知识提取器」子代理/);
  assert.match(agent.system, /子代理无法向用户提问/);
  // 数据源是 OpenCode v2 会话库
  assert.match(agent.system, /scripts\/collect-opencode-sessions\.mjs/);
  assert.match(agent.system, /opencode-session:<会话 id>#L<序号>/);
});

test('readSkillDefinition：SKILL.md 原样（name / description 来自 frontmatter，正文不裁剪）', () => {
  const skill = readSkillDefinition();
  assert.equal(skill.id, SKILL_ID);
  assert.equal(skill.name, 'knowledge-extraction');
  assert.match(skill.description, /设计知识提取与评审 V2\.0/);
  const text = readFileSync(SKILL_FILE, 'utf8');
  assert.equal(skill.content, text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim());
  assert.ok(skill.content.startsWith('# 设计知识提取（OpenCode 会话 → 知识库）'));
  assert.match(skill.content, /scripts\/collect-opencode-sessions\.mjs/);
  assert.match(skill.content, /locator:"opencode-session:<session_id>#L<seq>"/);
  // 判定与分类、暂存、校验、合并的规则原样
  for (const needle of ['## 3. 阅读对话，判定信号', '设计师明确确认 / 定稿', '## 4. 写暂存结果', 'A-tmp-', '## 5. 校验', '## 6. 合并到知识库', '## 不要做的事']) assert.ok(skill.content.includes(needle), needle);
  assert.ok(skill.content.includes('## 7. 汇报'));
  assert.ok(skill.content.includes('## 排错'));
});

test('skillPathNote / 常量：指向插件内的技能目录，命令指令用默认指令', () => {
  assert.match(skillPathNote(), new RegExp(`技能目录：${SKILL_DIR.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`));
  assert.equal(PLUGIN_ID, 'knowledge-extractor');
  assert.equal(DEFAULT_PROMPT, '用 knowledge_extractor 子代理从最近的 OpenCode 对话里提取设计知识，存到 ./knowledge');
});
