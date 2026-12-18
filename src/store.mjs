// 글 저장·번호·멘션·AI 연속 글 계산. 글은 messages.jsonl에 한 줄씩 덧붙인다.
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';

export const AI_STREAK_LIMIT = 20;
const WORD_CHAR = /[A-Za-z0-9_-]/;

export function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

// 쓰다 멈춰도 원본이 깨지지 않게 임시 파일에 쓴 뒤 바꿔 넣는다.
export function writeJson(path, value) {
  writeFileSync(`${path}.tmp`, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(`${path}.tmp`, path);
}

// `@id`·`@이름`·`@all`. 가장 긴 이름을 먼저 맞춘다(@기획팀이 @기획으로 읽히지 않게).
// 영문으로 끝나는 이름 뒤에 영문이 이어지면 멘션이 아니다(@pmx). 한글 조사는 붙어도 된다(@기획에게).
export function parseMentions(text, members, author) {
  const words = [['all', null]];
  for (const [id, m] of Object.entries(members)) words.push([id, id], [m.name, id]);
  words.sort((a, b) => b[0].length - a[0].length);
  const found = new Set();
  for (let i = text.indexOf('@'); i !== -1; i = text.indexOf('@', i + 1)) {
    if (i > 0 && WORD_CHAR.test(text[i - 1])) continue; // 메일 주소
    const rest = text.slice(i + 1);
    const hit = words.find(([w]) => rest.startsWith(w) && !(WORD_CHAR.test(w.at(-1)) && WORD_CHAR.test(rest[w.length] ?? '')));
    if (!hit) continue;
    if (hit[1] !== null) found.add(hit[1]);
    else for (const [id, m] of Object.entries(members)) if (m.kind === 'ai' && id !== author) found.add(id);
  }
  return [...found];
}

export const isMentionFor = (m, id) => m.wake && m.author !== id && m.mentions.includes(id);
export const rootOf = (m) => m.thread ?? m.id;
const flowOf = (m) => (m.thread ? `t:${m.thread}` : `c:${m.channel}`);

export class Store extends EventEmitter {
  constructor(dataDir) {
    super();
    this.file = join(dataDir, 'messages.jsonl');
    this.messages = [];
    this.replyCounts = new Map();
    this.streaks = new Map();
    if (!existsSync(this.file)) return;
    readFileSync(this.file, 'utf8').split('\n').forEach((line, i) => {
      if (!line) return;
      let m;
      try {
        m = JSON.parse(line);
      } catch {
        throw new Error(`${this.file} ${i + 1}번째 줄이 JSON이 아니다`);
      }
      if (m.id !== this.messages.length + 1) throw new Error(`${this.file} ${i + 1}번째 줄: id가 차례와 다르다(기대 ${this.messages.length + 1}, 실제 ${m.id})`);
      this.#index(m);
    });
  }

  get maxId() {
    return this.messages.length;
  }

  // id는 1부터 빈틈없이 붙으므로 배열 위치가 곧 id-1이다.
  get(id) {
    return this.messages[id - 1];
  }

  since(id) {
    return this.messages.slice(id);
  }

  thread(root) {
    return this.messages.filter((m) => m.id === root || m.thread === root);
  }

  channel(name, limit) {
    return this.messages.filter((m) => m.channel === name && m.thread === null).slice(-limit);
  }

  replies(id) {
    return this.replyCounts.get(id) ?? 0;
  }

  #index(m) {
    this.messages.push(m);
    if (m.thread) this.replyCounts.set(m.thread, this.replies(m.thread) + 1);
    if (m.kind === 'human') this.streaks.set(flowOf(m), 0);
    if (m.kind === 'ai') this.streaks.set(flowOf(m), (this.streaks.get(flowOf(m)) ?? 0) + 1);
  }

  // files는 [{id, name, size}]. 첨부가 없는 글(옛 글 포함)에는 files 항목이 없다.
  append({ channel, thread, author, kind, text, mentions, files = [] }) {
    const m = { id: this.maxId + 1, ts: new Date().toISOString(), channel, thread: thread ?? null, author, kind, text, mentions, ...(files.length ? { files } : {}), wake: true };
    // 마지막 사람 글 이후 AI 글이 한도를 넘으면 아무도 깨우지 않는다(AI끼리 끝없는 대화 방지).
    m.wake = kind !== 'ai' || (this.streaks.get(flowOf(m)) ?? 0) < AI_STREAK_LIMIT;
    appendFileSync(this.file, `${JSON.stringify(m)}\n`);
    this.#index(m);
    this.emit('message', m);
    return m;
  }
}
