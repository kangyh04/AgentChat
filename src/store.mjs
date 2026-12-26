// 글 저장·번호·멘션·AI 연속 글 계산. 글은 messages.jsonl에 한 줄씩 덧붙인다.
// 글 번호는 늘기만 한다. 채널을 지워도 다시 쓰지 않도록 마지막 번호를 meta.json에 남긴다.
import { appendFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EventEmitter } from 'node:events';
import { CodedError } from '../public/i18n.js';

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

// 사람은 모든 채널을, AI는 소속 채널(channels)만 본다.
export const canSee = (member, channel) => member.kind === 'human' || member.channels.includes(channel);

// `@id`·`@이름`·`@all`(그 채널에 속한 AI). 가장 긴 이름을 먼저 맞춘다(@기획팀이 @기획으로 읽히지 않게).
// 영문으로 끝나는 이름 뒤에 영문이 이어지면 멘션이 아니다(@pmx). 한글 조사는 붙어도 된다(@기획에게).
// 이름으로 부른 AI는 소속과 상관없이 돌려준다. 소속을 따지는 것은 글쓰기 쪽이다.
export function parseMentions(text, members, author, channel) {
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
    else for (const [id, m] of Object.entries(members)) if (m.kind === 'ai' && id !== author && canSee(m, channel)) found.add(id);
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
    this.metaPath = join(dataDir, 'meta.json');
    this.lastId = existsSync(this.metaPath) ? readJson(this.metaPath).lastId : 0;
    this.#reset();
    if (!existsSync(this.file)) return;
    readFileSync(this.file, 'utf8').split('\n').forEach((line, i) => {
      if (!line) return;
      let m;
      try {
        m = JSON.parse(line);
      } catch {
        throw new CodedError('messagesBadJson', { file: this.file, line: i + 1 });
      }
      const prev = this.messages.at(-1)?.id ?? 0;
      if (!Number.isInteger(m.id) || m.id <= prev) throw new CodedError('messagesBadId', { file: this.file, line: i + 1, prev, id: m.id });
      this.#index(m);
    });
  }

  get maxId() {
    return this.lastId;
  }

  get(id) {
    return this.byId.get(id);
  }

  since(id) {
    return this.messages.filter((m) => m.id > id);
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

  #reset() {
    this.messages = [];
    this.byId = new Map();
    this.replyCounts = new Map();
    this.streaks = new Map();
  }

  #index(m) {
    this.messages.push(m);
    this.byId.set(m.id, m);
    this.lastId = Math.max(this.lastId, m.id);
    if (m.thread) this.replyCounts.set(m.thread, this.replies(m.thread) + 1);
    if (m.kind === 'human') this.streaks.set(flowOf(m), 0);
    if (m.kind === 'ai') this.streaks.set(flowOf(m), (this.streaks.get(flowOf(m)) ?? 0) + 1);
  }

  // files는 [{id, name, size}]. 첨부가 없는 글(옛 글 포함)에는 files 항목이 없다.
  // notice {code, params}는 앱 알림 글에만 있다(옛 알림 글에는 없고 text만 있다).
  append({ channel, thread, author, kind, text, notice, mentions, files = [] }) {
    const m = { id: this.maxId + 1, ts: new Date().toISOString(), channel, thread: thread ?? null, author, kind, text, ...(notice ? { notice } : {}), mentions, ...(files.length ? { files } : {}), wake: true };
    // 마지막 사람 글 이후 AI 글이 한도를 넘으면 아무도 깨우지 않는다(AI끼리 끝없는 대화 방지).
    m.wake = kind !== 'ai' || (this.streaks.get(flowOf(m)) ?? 0) < AI_STREAK_LIMIT;
    appendFileSync(this.file, `${JSON.stringify(m)}\n`);
    this.#index(m);
    this.emit('message', m);
    return m;
  }

  // 글 전체를 바꾼다. 파일은 임시 파일에 쓴 뒤 바꿔 넣는다.
  #replaceAll(messages) {
    writeFileSync(`${this.file}.tmp`, messages.map((m) => `${JSON.stringify(m)}\n`).join(''));
    renameSync(`${this.file}.tmp`, this.file);
    this.#reset();
    for (const m of messages) this.#index(m);
  }

  // 채널의 글을 모두 지우고 지운 글을 돌려준다.
  deleteChannel(name) {
    const removed = this.messages.filter((m) => m.channel === name);
    writeJson(this.metaPath, { lastId: this.lastId }); // 가장 큰 번호의 글을 지워도 번호가 되돌아가지 않게
    this.#replaceAll(this.messages.filter((m) => m.channel !== name));
    return removed;
  }

  renameChannel(from, to) {
    this.#replaceAll(this.messages.map((m) => (m.channel === from ? { ...m, channel: to } : m)));
  }
}
