/**
 * opencode-fixture.mjs —— 把合成对话写成 OpenCode v2 会话库（SQLite），供 OpenCode 采集器读取。
 *
 * 会话 ID 用 run-cases.mjs 的 sessionIdFor 从案例 id 与会话 key 推导（稳定、UUID 形状），
 * 并加入 OpenCode 特有的噪声——synthetic（<system-reminder>、<background-result> 子代理回执）、
 * system、compaction、idle 消息，以及 assistant 的 reasoning / tool 片段——
 * 采集器都应正确处理，只留下用户与助手的真实文字。
 *
 * 只建采集器会读到的列（列名与真实库一致），不依赖 OpenCode 本身。写库需要 Node ≥ 22.5 的 node:sqlite，或本机 sqlite3 命令。
 */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { createDatabase } from '../plugin/skills/knowledge-extraction/scripts/opencode-db.mjs';
import { sessionIdFor } from './run-cases.mjs';

/** 采集器查询用到的列（与真实 opencode.db 同名）。 */
export const FIXTURE_SCHEMA = `
CREATE TABLE session_v2 (
  id text PRIMARY KEY,
  project_id text NOT NULL,
  parent_id text,
  fork_session_id text,
  directory text NOT NULL,
  title text,
  agent text,
  model text,
  time_created integer NOT NULL,
  time_updated integer NOT NULL,
  time_archived integer
);
CREATE TABLE session_message (
  id text PRIMARY KEY,
  session_id text NOT NULL,
  type text NOT NULL,
  seq integer NOT NULL,
  time_created integer NOT NULL,
  time_updated integer NOT NULL,
  data text NOT NULL
);
`;

const MODEL = { id: 'deepseek-v4-flash', providerID: 'huawei' };

/**
 * 写一个合成会话库。每个 session：
 *   { id, cwd, turns: [{ role: 'user'|'assistant', text }], title?, agent?, parent_id?, archived_at?, started_at?, noise?: boolean }
 * seq 用全局递增但稀疏的序号（模拟真实库里 seq 不连续、不从 1 开始），消息 ID 应等于 <session_id>#L<seq>。
 * @returns `{ db, sessions: [{ id, key?, messages: [{ role, text, seq }] }] }`，messages 只列真正的用户/助手消息及其 seq。
 */
export function writeOpencodeDb(dbPath, sessions, { startSeq = 4 } = {}) {
  mkdirSync(dirname(dbPath), { recursive: true });
  const db = createDatabase(dbPath);
  try {
    db.exec('DROP TABLE IF EXISTS session_v2');
    db.exec('DROP TABLE IF EXISTS session_message');
    db.exec(FIXTURE_SCHEMA);
    let seq = startSeq;
    const nextSeq = () => {
      seq += 1 + (seq % 7);
      return seq;
    };
    const out = [];
    for (const [index, session] of sessions.entries()) {
      const base = session.started_at ? Date.parse(session.started_at) : Date.parse(`2026-12-20T${String(10 + index).padStart(2, '0')}:00:00Z`);
      let tick = 0;
      const ts = () => new Date(base + tick++ * 1000).toISOString();
      const ms = (iso) => Date.parse(iso);
      const insert = (type, data) => {
        const id = `msg_${session.id}_${seq}`;
        const time = ts();
        db.run('INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)', [
          id, session.id, type, nextSeq(), ms(time), ms(time), JSON.stringify(data),
        ]);
        return { id, type, time };
      };
      const rows = [];
      const noise = session.noise !== false;
      if (noise) {
        rows.push(insert('system', { text: '<environment_context>\n<cwd>x</cwd>\n</environment_context>', description: 'Environment', metadata: { notice: 'env' }, time: { created: Date.now() } }));
        rows.push(insert('synthetic', { text: '<system-reminder>Note: The user opened the file "/x/y.ts"</system-reminder>', time: { created: Date.now() } }));
      }
      const messages = [];
      for (const [n, turn] of session.turns.entries()) {
        const data = turn.role === 'user'
          ? { text: turn.text, files: n === 0 ? [{ uri: 'file:///tmp/a.png', source: { type: 'inline' }, data: 'iVBORw0KGgoAAA' }] : undefined, time: { created: Date.now() } }
          : { agent: session.agent ?? 'build', model: MODEL, content: [{ type: 'reasoning', text: '…' }, { type: 'tool', tool: 'bash', state: { status: 'completed' } }, { type: 'text', text: turn.text }], finish: 'stop', time: { created: Date.now() } };
        const row = insert(turn.role === 'user' ? 'user' : 'assistant', data);
        rows.push(row);
        messages.push({ role: turn.role, text: turn.text, seq: seq });
      }
      let lastTime = rows.at(-1)?.time;
      if (noise) {
        rows.push(insert('assistant', { agent: 'build', model: MODEL, content: [{ type: 'tool', tool: 'read', state: { status: 'completed' } }], finish: 'tool-calls', time: { created: Date.now() } }));
        rows.push(insert('compaction', { status: 'complete', summary: '…', time: { created: Date.now() } }));
        rows.push(insert('synthetic', { text: '<background-result kind="subagent" sessionID="ses_child" state="completed">子代理已完成：这不该被当作用户消息</background-result>', metadata: { source: 'subagent', childID: 'ses_child' }, time: { created: Date.now() } }));
        rows.push(insert('user', { text: '   ', time: { created: Date.now() } }));
        rows.push(insert('idle', { outcome: 'idle', time: { created: Date.now() } }));
        lastTime = rows.at(-1).time;
      }
      db.run('INSERT INTO session_v2 (id, project_id, parent_id, fork_session_id, directory, title, agent, model, time_created, time_updated, time_archived) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
        session.id, `prj_${session.id}`, session.parent_id ?? null, null, session.cwd, session.title ?? null, session.agent ?? (session.parent_id ? 'general' : 'build'),
        JSON.stringify(MODEL), ms(rows[0].time), session.archived_at ? ms(session.archived_at) : ms(lastTime), session.archived_at ? ms(session.archived_at) : null,
      ]);
      out.push({ id: session.id, key: session.key, messages });
    }
    return { db: dbPath, sessions: out };
  } finally {
    db.close();
  }
}

/** 把一个验收案例的合成对话写成 <caseDir>/opencode-data/opencode.db（会话 ID 由 sessionIdFor 推导，与案例定义对应）。 */
export function generateOpencodeCase(caseObj, caseDir, { extra = [] } = {}) {
  const sessions = caseObj.sessions.map((session) => ({ id: sessionIdFor(caseObj.id, session.key), key: session.key, cwd: session.cwd, turns: session.turns, title: `${caseObj.id} ${session.key}` }));
  return writeOpencodeDb(`${caseDir}/opencode-data/opencode.db`, [...sessions, ...extra]);
}

/** 给 OpenCode 子代理的指令：显式指向合成会话库与输出目录，不会碰真实会话库。 */
export const PROMPT_OPENCODE = (db) =>
  `用 knowledge_extractor 子代理从 OpenCode 会话里提取设计知识：会话库是 ${db}，采集时请传 --db ${db}（不要加时间范围），知识库放在当前目录的 ./knowledge。完成后只汇报统计和文件位置。`;
