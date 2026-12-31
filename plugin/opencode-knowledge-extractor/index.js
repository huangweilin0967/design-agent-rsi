#!/usr/bin/env node
/**
 * index.js —— opencode-knowledge-extractor 的 server part（OpenCode v2 插件）。
 *
 * 做什么：
 *   1. 注册子代理 knowledge_extractor（mode=subagent，正文为 system prompt）；
 *   2. 注册技能 knowledge-extraction（SKILL.md + scripts/ + references/，原样暴露给 skill 工具）；
 *   3. 注册命令 /knowledge-extractor（发出提取设计知识的默认指令）。
 *
 * 不做什么：不改任何提取逻辑。采集 / 校验 / 合并都是技能目录里的脚本，由子代理用 bash 运行：
 *   node <技能目录>/scripts/collect-opencode-sessions.mjs … → validate-knowledge.mjs … → merge-knowledge.mjs …
 * 数据源是 OpenCode v2 自己的会话库（~/.local/share/opencode/opencode.db 的 session_v2 / session_message）。
 *
 * 插件选项（opencode.json(c) 里 plugins 条目的 options）：
 *   { "model": "provider/model#variant" }  覆盖子代理模型（不填则继承父会话；也可写在 agent 文件 frontmatter）
 *   { "color": "#RRGGBB" }                覆盖子代理颜色
 *   { "agent": false } / { "skill": false } / { "command": false }   不注册对应部分
 *   { "skillAutoinvoke": true }          把技能也放进主代理的可用技能列表（默认 false：主代理只委派，技能由子代理自己加载）
 *   { "prompt": "…" }                    命令发出的指令（默认见 defs.mjs 的 DEFAULT_PROMPT）
 *
 * 用法：把本目录放进 <项目>/.opencode/plugins/ 或 ~/.config/opencode/plugins/（见 install.sh），
 *       或在 opencode.json(c) 里写 "plugins": [{ "package": "<本目录绝对路径>", "options": {…} }]。
 */
import { Model, Plugin, Skill } from '@opencode/plugin';
import {
  AGENT_ID,
  DEFAULT_PROMPT,
  PLUGIN_ID,
  SKILL_FILE,
  readAgentDefinition,
  readSkillDefinition,
  skillPathNote,
} from './defs.mjs';

/** 只接受布尔，其他类型回落到默认值。 */
const boolOption = (value, fallback) => (typeof value === 'boolean' ? value : fallback);
const stringOption = (value) => (typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined);

export default Plugin.define({
  id: PLUGIN_ID,
  async setup(ctx) {
    const options = ctx.options ?? {};

    // ---- 1. 子代理 knowledge_extractor --------------------------------------------
    if (boolOption(options.agent, true)) {
      const agent = readAgentDefinition();
      const model = stringOption(options.model) ?? agent.model;
      const color = stringOption(options.color) ?? agent.color;
      // 正文之后追加一行技能目录，让子代理不依赖 skill 工具也能直接找到 scripts/ 与 references/。
      const system = `${agent.system}\n\n${skillPathNote()}\n`;
      await ctx.agent.transform((editor) => {
        editor.update(AGENT_ID, (a) => {
          a.description = agent.description;
          a.mode = agent.mode;
          a.system = system;
          if (color) a.color = color;
          if (model) a.model = Model.Ref.parse(model);
          // 原约束「子代理无法向用户提问」：在 OpenCode 里用权限落实（与内置 general 子代理的做法一致）。
          a.permissions = [...(a.permissions ?? []), { action: 'question', resource: '*', effect: 'deny' }];
        });
      });
    }

    // ---- 2. 技能 knowledge-extraction --------------------------------------------
    if (boolOption(options.skill, true)) {
      const skill = readSkillDefinition();
      await ctx.skill.transform((editor) => {
        editor.add({
          id: Skill.ID.make(skill.id),
          name: Skill.Name.make(skill.name),
          description: skill.description,
          // 默认不把技能放进主代理的“可用技能”列表（autoinvoke=false）。否则主代理一看到需求匹配，
          // 会自己加载技能在主会话里把采集、读 inbox、写暂存全做了，对话原文都进主代理上下文。
          // 隐藏后主代理只能凭子代理的描述把需求委派给 knowledge_extractor，技能由子代理自己加载
          //（system prompt 里给了技能目录，skill 工具加载不到就直接读 SKILL.md）。
          // 想让主代理也能自己加载技能做，设 options.skillAutoinvoke=true。
          autoinvoke: boolOption(options.skillAutoinvoke, false),
          path: Skill.Info.fields.path.make(SKILL_FILE),
          content: skill.content,
        });
      });
    }

    // ---- 3. 命令 /knowledge-extractor -------------------------------------------
    if (boolOption(options.command, true)) {
      const prompt = stringOption(options.prompt) ?? DEFAULT_PROMPT;
      await ctx.command.transform((editor) => {
        editor.add({
          name: 'knowledge-extractor',
          description: prompt,
          execute: async ({ sessionID, prompt: current, delivery }) => {
            await ctx.session.prompt({ ...current, sessionID, text: prompt, delivery });
          },
        });
      });
    }
  },
});
