// Claude 구독 사용량(src/usage.mjs, GET /api/usage)과 글 찾아가기·멘션 표시가 쓰는 API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, claudeCalls, makeDataDir, say, start } from '../testkit/helpers.mjs';
import { parseUsage, readUsage } from '../src/usage.mjs';

test('parseUsage: 세션·주간(all models) 퍼센트와 초기화 시각, 초기화 시각은 없어도 되고 줄이 하나라도 없으면 null', () => {
  const week = 'Current week (all models): 6.5% used · day 2 of 7 · resets Mar 9, 5pm (UTC)';
  assert.deepEqual(parseUsage(`머리\nCurrent session: 41% used · 1h 10m of 5h · resets Mar 4, 9:30am (UTC)\n${week}\nCurrent week (Fable): 9% used · resets Jan 1`), {
    session: { percent: 41, resets: 'Mar 4, 9:30am' },
    week: { percent: 6.5, resets: 'Mar 9, 5pm' },
  });
  assert.deepEqual(parseUsage(`Current session: 0% used\n${week}`).session, { percent: 0, resets: null });
  assert.equal(parseUsage(week), null);
  assert.equal(parseUsage('Current session: 41% used\nCurrent week (Fable): 9% used'), null);
  assert.equal(parseUsage('Total cost: $0.00'), null);
});

test('GET /api/usage: 사람 키 필요, 잇단 요청은 claude를 한 번만 띄운다', async (t) => {
  const { dir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  assert.equal((await api(app, 'GET', '/api/usage')).status, 403);
  assert.equal(claudeCalls().length, 0);
  const get = () => api(app, 'GET', '/api/usage', undefined, { key: app.key });
  const [a, b] = await Promise.all([get(), get()]);
  assert.deepEqual([a.status, a.json], [200, { session: { percent: 41, resets: 'Mar 4, 9:30am' }, week: { percent: 12, resets: 'Mar 9, 5pm' } }]);
  assert.deepEqual(b.json, a.json);
  assert.equal(claudeCalls().length, 1);
});

test('사용량 실패: /usage를 모델에 보내는 CLI면 502이고 다시 부르지 않는다, 실행 파일이 없으면 usageFailed', async (t) => {
  const { dir } = makeDataDir();
  process.env.FAKE_CLAUDE_USAGE = 'model';
  const now = Date.now;
  t.after(() => {
    delete process.env.FAKE_CLAUDE_USAGE;
    Date.now = now;
  });
  const app = await start(dir);
  t.after(() => app.close());
  const get = () => api(app, 'GET', '/api/usage', undefined, { key: app.key });
  const first = await get();
  assert.deepEqual([first.status, first.json.code], [502, 'usageUnsupported']);
  Date.now = () => now() + 60 * 60 * 1000; // 캐시 시간이 지나도
  assert.equal((await get()).json.code, 'usageUnsupported');
  assert.equal(claudeCalls().length, 1);

  await assert.rejects(readUsage(['없는-claude-실행-파일'], dir), (err) => err.code === 'usageFailed');
});

test('GET /api/messages/<id>: 글이 있는 채널·스레드(본문은 주지 않는다), 없는 글은 404', async (t) => {
  const { dir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  const root = await say(app, '루트', { channel: 'other' });
  const reply = await say(app, '답글', { channel: 'other', thread: root.id });
  assert.deepEqual((await api(app, 'GET', `/api/messages/${root.id}`)).json, { id: root.id, channel: 'other', thread: null });
  assert.deepEqual((await api(app, 'GET', `/api/messages/${reply.id}`)).json, { id: reply.id, channel: 'other', thread: root.id });
  const missing = await api(app, 'GET', '/api/messages/99');
  assert.deepEqual([missing.status, missing.json.code], [404, 'messageNotFound']);
});

test('GET /api/mentions: after 뒤에 사람을 부른 글만', async (t) => {
  const { dir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  const ext = async (text, thread) => (await api(app, 'POST', '/api/messages', { author: 'ext', channel: 'general', text, thread })).json;
  const first = await ext('@me 하나');
  await ext('@pm 사람 아님');
  const second = await ext('@사용자 둘', first.id);
  const get = async (query) => (await api(app, 'GET', `/api/mentions${query}`)).json;
  assert.deepEqual(await get(''), [{ id: first.id, channel: 'general', thread: null }, { id: second.id, channel: 'general', thread: first.id }]);
  assert.deepEqual(await get(`?after=${first.id}`), [{ id: second.id, channel: 'general', thread: first.id }]);
  assert.equal((await api(app, 'GET', '/api/mentions?after=x')).status, 400);
});
