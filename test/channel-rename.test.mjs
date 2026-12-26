// 채널 이름 바꾸기: 오류 응답, 글·소속·대기열이 새 이름으로 옮겨짐(재시작 포함), SSE 순서.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { api, makeDataDir, openStream, say, start, waitFor } from '../testkit/helpers.mjs';

const enable = (app, id) => api(app, 'POST', `/api/members/${id}/enable`, {}, { key: app.key });
const rename = (app, from, to, key = app.key) => api(app, 'POST', `/api/channels/${from}/rename`, { to }, { key });

test('채널 이름 바꾸기 오류: 키 없으면 403, 없는 채널 404, 틀린 이름 400, 있는 이름 409, 실행 중인 스레드가 있으면 409', async (t) => {
  const { dir, config } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  assert.equal((await rename(app, 'other', 'news', null)).status, 403);
  assert.equal((await rename(app, 'nope', 'news')).status, 404);
  for (const bad of ['Bad Name', '', undefined, 3]) assert.equal((await rename(app, 'other', bad)).json.code, 'channelName', String(bad));
  assert.equal((await rename(app, 'other', 'general')).json.code, 'channelExists');
  assert.equal((await rename(app, 'other', 'other')).json.code, 'channelExists');

  await enable(app, 'pm');
  await say(app, '@pm 느리게 MODE=slow', { channel: 'other' });
  await waitFor(() => app.runners.state('pm').state === 'running', { what: 'pm 실행' });
  const busy = await rename(app, 'other', 'news');
  assert.deepEqual([busy.status, busy.json.code], [409, 'runningInChannel']);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')).channels, config.channels);
  await waitFor(() => app.runners.state('pm').state === 'idle', { what: 'pm 끝' });
  assert.equal((await rename(app, 'other', 'news')).status, 200);
});

test('채널 이름 바꾸기: 글·소속·순서·대기열을 옮기고, channel-renamed를 config보다 먼저 보내며, 재시작 뒤 그 멘션에 답한다', async (t) => {
  const { dir } = makeDataDir();
  let app = await start(dir);
  t.after(() => app.close());
  const kept = await say(app, '다른 채널 글', { channel: 'other' });
  const root = await say(app, '@pm 꺼진 동안 MODE=ok');
  const reply = await say(app, '답글', { thread: root.id });
  const stream = openStream(app);
  t.after(() => stream.close());
  await stream.ready;

  assert.deepEqual((await rename(app, 'general', 'lobby')).json, { name: 'lobby' });
  await waitFor(() => stream.events.some((e) => e.event === 'config'), { what: 'config' });
  const events = stream.events.filter((e) => ['channel-renamed', 'config'].includes(e.event));
  assert.deepEqual(events.map((e) => e.event), ['channel-renamed', 'config']);
  assert.deepEqual(events[0].data, { from: 'general', to: 'lobby' });

  const saved = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
  assert.deepEqual(saved.channels, ['lobby', 'other']);
  assert.deepEqual([saved.members.pm.channels, saved.members.ext.channels], [['lobby', 'other'], ['lobby', 'other']]);
  assert.equal(app.runners.state('pm').queue, 1);
  assert.equal((await api(app, 'GET', '/api/messages?channel=general')).status, 404);

  await app.close();
  app = await start(dir);
  assert.deepEqual(app.store.messages.map((m) => [m.id, m.channel]), [[kept.id, 'other'], [root.id, 'lobby'], [reply.id, 'lobby']]);
  await enable(app, 'pm');
  const answer = await waitFor(() => app.store.messages.find((m) => m.author === 'pm'), { what: 'pm 답' });
  assert.deepEqual([answer.channel, answer.thread], ['lobby', root.id]);
});
