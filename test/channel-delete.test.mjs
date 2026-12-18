// 채널 삭제: 오류 응답, 글·첨부 정리, 번호가 되돌아가지 않음(재시작 포함), SSE, 실행기 대기열·lastSeen 정리.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { api, makeDataDir, openStream, raw, say, start, waitFor } from '../testkit/helpers.mjs';

const enable = (app, id) => api(app, 'POST', `/api/members/${id}/enable`, {}, { key: app.key });
const disable = (app, id) => api(app, 'POST', `/api/members/${id}/disable`, {}, { key: app.key });
const remove = (app, name, key = app.key) => api(app, 'POST', `/api/channels/${name}/delete`, {}, { key });
const upload = (app, name) => raw(app, {
  method: 'POST',
  path: '/api/files?as=me',
  headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': name, 'X-Human-Key': app.key },
  body: name,
}).then((r) => r.json.id);
const humanPost = (app, body) => api(app, 'POST', '/api/human/messages', { author: 'me', ...body }, { key: app.key }).then((r) => r.json);

test('채널 삭제 오류: 키 없으면 403, 없는 채널 404, 실행 중인 스레드가 있으면 409, 마지막 채널 400', async (t) => {
  const { dir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  assert.equal((await remove(app, 'other', null)).status, 403);
  assert.equal((await remove(app, 'nope')).status, 404);

  await enable(app, 'pm');
  await say(app, '@pm 느리게 MODE=slow', { channel: 'other' });
  await waitFor(() => app.runners.state('pm').state === 'running', { what: 'pm 실행' });
  const busy = await remove(app, 'other');
  assert.equal(busy.status, 409);
  assert.match(busy.json.error, /pm/);
  await waitFor(() => app.runners.state('pm').state === 'idle', { what: 'pm 끝' });

  assert.deepEqual((await remove(app, 'other')).json, { deleted: 'other' });
  assert.equal((await remove(app, 'general')).status, 400);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')).channels, ['general']);
});

test('채널 삭제: 글을 지우고, 첨부는 남은 글이 참조하면 남기고 아니면 지운다. SSE로 알리고 번호는 재시작 뒤에도 되돌아가지 않는다', async (t) => {
  const { dir } = makeDataDir();
  let app = await start(dir);
  t.after(() => app.close());
  const shared = await upload(app, 'shared.txt');
  const only = await upload(app, 'only.txt');
  const kept = await humanPost(app, { channel: 'general', text: '남는 글', files: [shared] });
  const root = await humanPost(app, { channel: 'other', text: '지울 글', files: [shared, only] });
  await humanPost(app, { channel: 'other', thread: root.id, text: '지울 답글' });
  const last = await humanPost(app, { channel: 'other', text: '가장 큰 번호' });
  const stream = openStream(app, '?client=web');
  t.after(() => stream.close());
  await stream.ready;

  assert.equal((await remove(app, 'other')).status, 200);
  await waitFor(() => stream.events.some((e) => e.event === 'channel-deleted'), { what: 'channel-deleted' });
  assert.deepEqual(stream.events.find((e) => e.event === 'channel-deleted').data, { name: 'other' });
  assert.deepEqual(app.store.messages.map((m) => m.id), [kept.id]);
  assert.deepEqual(readFileSync(join(dir, 'messages.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l).id), [kept.id]);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')), { lastId: last.id });
  assert.ok(existsSync(join(dir, 'files', shared)));
  assert.ok(!existsSync(join(dir, 'files', only)));
  assert.equal((await api(app, 'GET', '/api/messages?channel=other')).status, 404);
  assert.equal((await api(app, 'GET', `/api/files/${shared}`)).status, 200);

  await app.close();
  app = await start(dir);
  assert.equal((await humanPost(app, { channel: 'general', text: '재시작 뒤' })).id, last.id + 1);
  assert.deepEqual(app.store.messages.map((m) => m.id), [kept.id, last.id + 1]);
});

test('채널 삭제: 실행기 대기열과 sessions.json lastSeen에서 그 채널을 뺀다', async (t) => {
  const { dir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  await enable(app, 'pm');
  const seen = await say(app, '@pm 답해 MODE=ok', { channel: 'other' });
  await waitFor(() => app.runners.state('pm').state === 'idle' && app.store.messages.some((m) => m.author === 'pm'), { what: 'pm 답' });
  await disable(app, 'pm');
  await say(app, '@pm 꺼진 동안 other', { channel: 'other' });
  await say(app, '@pm 꺼진 동안 general', { channel: 'general' });
  assert.equal(app.runners.state('pm').queue, 2);
  const sessions = () => JSON.parse(readFileSync(join(dir, 'sessions.json'), 'utf8')).pm;
  assert.ok(Object.hasOwn(sessions().lastSeen, String(seen.id)));

  assert.equal((await remove(app, 'other')).status, 200);
  assert.equal(app.runners.state('pm').queue, 1);
  assert.deepEqual(sessions().lastSeen, {});
});
