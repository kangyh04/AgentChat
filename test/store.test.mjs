import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AI_STREAK_LIMIT, Store, parseMentions } from '../src/store.mjs';

const members = {
  me: { name: '사용자', kind: 'human' },
  pm: { name: 'PM', kind: 'ai', channels: ['general'] },
  plan: { name: '기획', kind: 'ai', channels: ['general'] },
  'plan-lead': { name: '기획팀', kind: 'ai', channels: ['general'] },
  ext: { name: '외부', kind: 'ai', channels: ['general', 'other'] },
};

test('멘션 파싱: id·이름·all·경계·중복', () => {
  assert.deepEqual(parseMentions('@pm 봐 줘', members, 'me'), ['pm']);
  assert.deepEqual(parseMentions('@PM에게 묻는다', members, 'me'), ['pm']);
  assert.deepEqual(parseMentions('@기획팀 그리고 @기획', members, 'me').sort(), ['plan', 'plan-lead']);
  assert.deepEqual(parseMentions('@plan-lead', members, 'me'), ['plan-lead']);
  assert.deepEqual(parseMentions('@pmx 아님, a@pm.com 아님', members, 'me'), []);
  assert.deepEqual(parseMentions('@pm @PM @pm', members, 'me'), ['pm']);
  assert.deepEqual(parseMentions('@사용자 확인', members, 'pm'), ['me']);
  // @all은 그 채널에 속한 AI 중 글쓴이를 뺀 계정, 이름으로 부른 AI는 소속과 상관없이 돌려준다(글쓰기가 거른다)
  assert.deepEqual(parseMentions('@all 모여', members, 'pm', 'general').sort(), ['ext', 'plan', 'plan-lead']);
  assert.deepEqual(parseMentions('@all @pm', members, 'me', 'general').sort(), ['ext', 'plan', 'plan-lead', 'pm']);
  assert.deepEqual(parseMentions('@all 모여', members, 'me', 'other'), ['ext']);
  assert.deepEqual(parseMentions('@all @기획', members, 'me', 'other').sort(), ['ext', 'plan']);
});

function newStore() {
  return new Store(mkdtempSync(join(tmpdir(), 'agentchat-store-')));
}

const add = (store, kind, extra = {}) => store.append({ channel: 'general', thread: null, author: kind === 'human' ? 'me' : 'pm', kind, text: 'x', mentions: [], ...extra });

test('연속 글 한도: 21번째 AI 글부터 wake:false, 사람 글이 되돌린다, system은 세지 않는다', () => {
  const store = newStore();
  add(store, 'human');
  const ai = [];
  for (let i = 0; i < AI_STREAK_LIMIT; i += 1) {
    ai.push(add(store, 'ai'));
    add(store, 'system', { author: 'system' });
  }
  assert.ok(ai.every((m) => m.wake));
  assert.equal(add(store, 'ai').wake, false);
  assert.equal(add(store, 'ai').wake, false);
  assert.equal(add(store, 'human').wake, true);
  assert.equal(add(store, 'ai').wake, true);
});

test('연속 글 한도: 스레드와 채널 최상위, 채널끼리 흐름이 따로다', () => {
  const store = newStore();
  const root = add(store, 'human');
  for (let i = 0; i < AI_STREAK_LIMIT; i += 1) add(store, 'ai', { thread: root.id });
  assert.equal(add(store, 'ai', { thread: root.id }).wake, false);
  // 최상위 흐름은 그 스레드의 AI 글을 세지 않는다
  assert.equal(add(store, 'ai').wake, true);
  for (let i = 0; i < AI_STREAK_LIMIT; i += 1) add(store, 'ai', { channel: 'other' });
  assert.equal(add(store, 'ai', { channel: 'other' }).wake, false);
  assert.equal(add(store, 'ai').wake, true);
  // 스레드 안 사람 글은 그 스레드만 되돌린다
  add(store, 'human', { thread: root.id });
  assert.equal(add(store, 'ai', { thread: root.id }).wake, true);
  assert.equal(add(store, 'ai', { channel: 'other' }).wake, false);
});

test('다시 읽으면 글·번호·연속 수가 이어진다', () => {
  const store = newStore();
  add(store, 'human');
  for (let i = 0; i < AI_STREAK_LIMIT; i += 1) add(store, 'ai');
  const reopened = new Store(join(store.file, '..'));
  assert.equal(reopened.maxId, AI_STREAK_LIMIT + 1);
  assert.deepEqual(reopened.messages, store.messages);
  const next = add(reopened, 'ai');
  assert.equal(next.id, AI_STREAK_LIMIT + 2);
  assert.equal(next.wake, false);
});

test('글 번호는 늘기만 하면 된다(빈틈 허용), 줄거나 같으면 읽기 실패. meta.json lastId가 크면 그 다음 번호를 쓴다', () => {
  const store = newStore();
  const dir = join(store.file, '..');
  const line = (id) => `${JSON.stringify({ id, ts: 't', channel: 'general', thread: null, author: 'me', kind: 'human', text: 'x', mentions: [], wake: true })}\n`;
  writeFileSync(store.file, line(2) + line(5));
  const gaps = new Store(dir);
  assert.deepEqual([gaps.get(5).id, gaps.get(3), gaps.since(2).map((m) => m.id), gaps.maxId], [5, undefined, [5], 5]);
  writeFileSync(join(dir, 'meta.json'), JSON.stringify({ lastId: 9 }));
  assert.equal(add(new Store(dir), 'human').id, 10);
  writeFileSync(store.file, line(2) + line(2));
  assert.throws(() => new Store(dir), /2번째 줄: id가 앞 글\(2\)보다 커야 한다\(실제 2\)/);
});
