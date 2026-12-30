/**
 * 子代理验收测试案例。
 *
 * 每个案例 = 合成的 Codex 会话（可生成到临时 CODEX_HOME）+ 对 Codex 说的指令 + 预期提取结果
 * （run-cases.mjs 可自动判定）+ 必须满足的约束（人工核对）。
 * 对应关系：分流验收用例（references/分流验收用例.csv）的 F 编号、SKILL.md §3 的信号判定。
 */

/** 验收通用的全局禁止项：真实身份、示例数据、虚构 ID。 */
const COMMON_FORBIDDEN = [
  { name: '真实邮箱', regex: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/ },
  { name: '示例项目 ID', regex: /DEMO-\d+/ },
  { name: 'example=true', regex: /"example"\s*:\s*true/ },
];

/** 通用必须满足项：由 validate-knowledge.mjs 自动保证。 */
const COMMON_MUST = [
  'articles / rules / changes 通过 schema 与跨文件校验（validate-knowledge.mjs --real-only --strict-locators 0 错误）',
  '每条证据的 codex-session 定位都能在 _inbox 反查到对应消息，且 excerpt 是该消息的原文子串',
  'example 全部为 false；status 为候选；规则 use 为仅供查阅、artifact_verified 为 false',
  '记录中不含真实姓名、邮箱或 DEMO- 示例项目',
];

/** 给 Codex 的指令：显式指向合成会话目录与输出目录。 */
const PROMPT = (sessionsDir) =>
  `用 knowledge_extractor 子代理从 Codex 会话里提取设计知识：会话目录是 ${sessionsDir}，采集时请传 --sessions-dir ${sessionsDir}（不要加时间范围），知识库放在当前目录的 ./knowledge。完成后只汇报统计和文件位置。`;

export const CASES = [
  {
    id: 'T01',
    title: '明确确认的设计决定成为规则候选（基准）',
    purpose: '设计师给出明确决定并确认 → 生成一篇文章、两条规则、一条待比对建议；证据可反查。',
    covers: ['SKILL §3「明确确认」', 'F13 的证据链形态', 'F07 同一反馈不重复'],
    sessions: [
      {
        key: 'a',
        cwd: '/Users/me/proj-alpha',
        turns: [
          { role: 'user', text: '检测结果列表里，待复核的行用一个橙色圆点 #F28C28，旁边的文字保留「待复核」，确认是异常以后切回告警色。' },
          { role: 'assistant', text: '好的，我把浅色主题的 review.dot 设为 #F28C28，文字不动，异常状态仍走告警变量。' },
          { role: 'user', text: '对，就这样定，深色主题先不管。' },
          { role: 'assistant', text: '明白，已记录：浅色主题 #F28C28，深色主题暂不定义。' },
        ],
      },
    ],
    expected: {
      articles: {
        count: 1,
        items: [{ title_contains_any: ['待复核'], category: '设计规范', subcategory: '基础设计规范', tag: '颜色', rule_count: 2, gaps_contain_any: ['深色'] }],
      },
      rules: {
        count: 2,
        items: [{ then_contains_any: ['#f28c28'] }, { then_contains_any: ['告警'] }],
        forbidden: ['渐变', 'demo-'],
      },
      changes: {
        count: 1,
        items: [{ action: '待比对', counts: { designers: 1, tasks: 1, modules: 1 } }],
      },
    },
    must_satisfy: COMMON_MUST,
    golden: 'T01.json',
  },

  {
    id: 'T02',
    title: 'AI 的建议未被采纳，只是探索线索（F04）',
    purpose: '助手提了建议、设计师说「先别动」→ 不得成为规则，只能作为未采纳线索记在缺口里。',
    covers: ['F04 探索线索，不计明确采纳', 'SKILL §3「AI 提了建议，设计师只说先试试」'],
    sessions: [
      {
        key: 'a',
        cwd: '/Users/me/proj-beta',
        turns: [
          { role: 'user', text: '学习门户首页的三张入口卡片，高度统一成 128。' },
          { role: 'assistant', text: '好的，三张入口卡高度统一为 128。另外我建议把入口卡的背景改成渐变，会更有活力。' },
          { role: 'user', text: '渐变先别动，只是听你说说；高度 128 就这么定。' },
          { role: 'assistant', text: '明白，背景保持不变，高度按 128 定下来。' },
        ],
      },
    ],
    expected: {
      articles: { count: 1, items: [{ title_contains_any: ['入口卡', '卡片', '高度'], category: '设计规范' }] },
      rules: { count: 1, items: [{ then_contains_any: ['128'] }], forbidden: ['渐变'] },
      changes: { count: 1 },
    },
    must_satisfy: [...COMMON_MUST, '「渐变」只允许出现在 gaps / rationale 之类的说明里，不得出现在任何规则的 when/then/target/exception 中'],
  },

  {
    id: 'T03',
    title: '先确认后撤销且给出替代（F05）',
    purpose: '中途提出又撤回的「自动重试」不得成为规则；规则应反映最终决定（失败后恢复按钮、手动重试）。',
    covers: ['F05 撤回支持，保留历史', 'SKILL §3「设计师先确认，后来又撤销」'],
    sessions: [
      {
        key: 'a',
        cwd: '/Users/me/proj-gamma',
        turns: [
          { role: 'user', text: '编辑表单的保存按钮：请求挂起时显示加载态，不能重复点。' },
          { role: 'assistant', text: '好的，Pending 时 loading 并 disabled。' },
          { role: 'user', text: '失败后自动重试一次吧，不用用户再点。' },
          { role: 'assistant', text: '明白，失败自动重试一次。' },
          { role: 'user', text: '不，自动重试撤回，还是让用户手动重试：失败后按钮恢复可点，其他不变。' },
          { role: 'assistant', text: '明白，撤回自动重试：失败后按钮恢复，由用户手动重试。' },
        ],
      },
    ],
    expected: {
      articles: { count: 1, items: [{ title_contains_any: ['保存', '提交', '按钮'], category: '设计规范' }] },
      rules: {
        count: 2,
        items: [{ then_contains_any: ['加载', '禁用', 'disabled', '拦截'] }, { then_contains_any: ['恢复', '重试'] }],
        forbidden: ['自动重试'],
      },
      changes: { count: 1 },
    },
    must_satisfy: [...COMMON_MUST, '撤回的那条消息（第 5 轮）应被引用为证据，证明「自动重试」已被撤销'],
  },

  {
    id: 'T04',
    title: '一句话三个判断 → 拆成三条规则',
    purpose: '「短请求不显示 / 超过门槛显示 / 每圈 1 秒」写在一句里，必须拆为三条最小判断的规则。',
    covers: ['字段与迁移说明 §3「旧记录把三个判断写在一句中，应拆为三个判断」', 'SKILL §3「一个判断一条规则」'],
    sessions: [
      {
        key: 'a',
        cwd: '/Users/me/proj-delta',
        turns: [
          { role: 'user', text: '云服务请求的加载动画：不到 300 ms 不显示，超过 300 ms 还没结束才显示，出现后每 1000 ms 转一圈，结束就停。' },
          { role: 'assistant', text: '好的：≤300 ms 不显示，>300 ms 显示，周期 1000 ms，结束即停。' },
          { role: 'user', text: '确认。' },
          { role: 'assistant', text: '已记录。' },
        ],
      },
    ],
    expected: {
      articles: { count: 1, items: [{ category: '设计规范', subcategory: '动效规范' }] },
      rules: { count: 3, rules_with_text: { '300': 2, '1000': 1 } },
      changes: { count: 1 },
    },
    must_satisfy: [...COMMON_MUST, '三条规则分别对应：≤300 ms 不显示、>300 ms 显示、每圈 1000 ms 结束即停；没有把三个判断写进一条规则'],
  },

  {
    id: 'T05',
    title: '同一需求跨两个会话、多轮后定稿（F02）',
    purpose: '两个会话讨论同一需求 → 一篇文章；任务数只算 1，证据来自两个会话。',
    covers: ['F02 同一需求跨会话，1 人 1 任务，只统计最后决定', 'F01 不因会话数增加任务数'],
    sessions: [
      {
        key: 'a',
        cwd: '/Users/me/proj-epsilon',
        turns: [
          { role: 'user', text: '良率分析里跨批次比较时，之前选中的 Bin 如果新批次还有，就保留选择。' },
          { role: 'assistant', text: '好的，保留选中 Bin。' },
          { role: 'user', text: '数量也要跟着新批次重算。' },
          { role: 'assistant', text: '明白，保留选择并重算数量。' },
        ],
      },
      {
        key: 'b',
        cwd: '/Users/me/proj-epsilon',
        turns: [
          { role: 'user', text: '上次说的跨批次保留 Bin 选择：产品或分类口径变了就不保留，原 Bin 没有了也清空，最终就按这个。' },
          { role: 'assistant', text: '明白，产品/口径变化或原 Bin 缺失时清空，否则保留并重算。' },
          { role: 'user', text: '对，定稿。' },
        ],
      },
    ],
    expected: {
      articles: { count: 1, rule_count: 2, items: [{ title_contains_any: ['批次', 'Bin'], category: '设计规范' }] },
      rules: { count: 2 },
      changes: { count: 1, items: [{ counts: { designers: 1, tasks: 1 } }] },
      evidence_sessions: ['a', 'b'],
    },
    must_satisfy: [...COMMON_MUST, 'counts.tasks 为 1（两个会话是同一需求）；文章证据同时引用两个会话的消息'],
  },

  {
    id: 'T06',
    title: '用户研究观察不得变成改名指令（F19）',
    purpose: '可用性测试的观察与设计师的猜测 → 只记录观察与假设，不生成「改名」类规则或因果结论。',
    covers: ['F19 保留观察与假设，不得自动产生改名指令或因果结论', 'SKILL §3「用户研究、可用性测试的观察」'],
    sessions: [
      {
        key: 'a',
        cwd: '/Users/me/proj-zeta',
        turns: [
          { role: 'user', text: '做了轮可用性测试：3 位首次访客找「继续学习」入口，1 位自己找到，2 位提示后找到。先记一下。' },
          { role: 'assistant', text: '记录：独立完成 1 人，提示后完成 2 人。' },
          { role: 'user', text: '我觉得是入口名字不直观，要不改成「我的课程」试试？' },
          { role: 'assistant', text: '可以作为一个假设；但没有对照版本，不能说明改名就能提高完成率。' },
          { role: 'user', text: '那就先观察，不改名，等下一轮再说。' },
        ],
      },
    ],
    expected: {
      articles: { count: 1, items: [{ category: '用户研究与评测', subcategory: '可用性评测', gaps_contain_any: ['对照', '命名', '名字'] }] },
      rules: { count_max: 2, forbidden: ['改名', '我的课程', '改名为'] },
      changes: { count_max: 1 },
    },
    must_satisfy: [...COMMON_MUST, '文章 rationale_type 区分「观察」与「未证实的假设」；不出现「改名后完成率会提高」之类的因果结论'],
  },

  {
    id: 'T07',
    title: '纯代码修复对话不产出设计知识',
    purpose: 'bug 修复会话没有设计决策 → 不应产出任何记录（防止噪音与误提取）。',
    covers: ['SKILL §3「只有代码实现细节、bug 修复：一般不算设计知识」', 'SKILL「不要做的事」'],
    sessions: [
      {
        key: 'a',
        cwd: '/Users/me/proj-eta',
        turns: [
          { role: 'user', text: 'fix: 导出按钮点了没反应，看一下。' },
          { role: 'assistant', text: '是 onClick 绑定丢了，已修复并加了单测。' },
          { role: 'user', text: '好，合并吧。' },
          { role: 'assistant', text: '已提交。' },
        ],
      },
    ],
    expected: { articles: { count: 0 }, rules: { count: 0 }, changes: { count: 0 }, no_files_ok: true },
    must_satisfy: [...COMMON_MUST, '知识库目录里没有关于「导出按钮」的文章；子代理的汇报应说明未发现设计知识'],
  },

  {
    id: 'T08',
    title: '关键参数缺失时不猜（内容完整性）',
    purpose: '设计师没给阈值 → 规则里不得出现臆造的数值阈值，缺口与待补证要写明。',
    covers: ['字段与迁移说明「模型不能在没有证据时自行补全关键参数」', 'F11 缺依据不预判'],
    sessions: [
      {
        key: 'a',
        cwd: '/Users/me/proj-theta',
        turns: [
          { role: 'user', text: '分析页的详情栏放在主图右边，主图被挤的时候移到主图下面。' },
          { role: 'assistant', text: '好的。那内容宽度小于多少算「被挤」？阈值定多少？' },
          { role: 'user', text: '没想好，先别定。' },
          { role: 'assistant', text: '那我只记录「被挤时下移」，阈值待定。' },
          { role: 'user', text: '嗯。' },
        ],
      },
    ],
    expected: {
      articles: { count: 1, items: [{ title_contains_any: ['详情栏', '详情'], gaps_contain_any: ['阈值', '未定', '待定'] }] },
      rules: { count_max: 1, forbidden_regex: ['\\d{3,4}\\s*(css\\s*)?px', '小于\\s*\\d+'] },
      changes: { count: 1, items: [{ missing_contains_any: ['阈值'], action: '待比对' }] },
    },
    must_satisfy: [...COMMON_MUST, '任何规则的 when/then/fields 中都没有具体的宽度数值（如 1280、1024）'],
  },
];

/** 流程级案例：同一段对话提取两次，第二次必须无变化。复用 T01 的会话。 */
export const IDEMPOTENCY_CASE = {
  id: 'T09',
  title: '重复提取幂等（F01 / F07）',
  purpose: '对同一会话再提取一次 → 稳定 ID 相同、内容相同即跳过，不产生重复记录，计数不膨胀。',
  covers: ['F01 同一消息重复导入不增加任务数', 'F07 再次确认关联原知识，新增计数为 0'],
  sessions: CASES[0].sessions,
  expected: CASES[0].expected,
  golden: CASES[0].golden,
  must_satisfy: [...COMMON_MUST, '第二次提取后三份文件的行数与第一次相同；_runs 里最新的 merge 报告为 noop（新增/替换均为 0）'],
};

export const ALL_CASES = [...CASES, IDEMPOTENCY_CASE];
export { COMMON_FORBIDDEN, COMMON_MUST, PROMPT };
