import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { api, claudeCalls, makeDataDir, raw, say, start, waitFor } from '../testkit/helpers.mjs';

const bot = { name: 'robo', kind: 'ai', runner: 'ollama', model: 'm', ollamaUrl: 'http://127.0.0.1:9', channels: ['general'] };
const action = (app, id, act, body = {}, key = app.key) => api(app, 'POST', `/api/members/${id}/${act}`, body, { key });
const readData = (dir, file) => JSON.parse(readFileSync(join(dir, file), 'utf8'));
const starts = () => claudeCalls().filter((c) => c.phase === 'start');

test('rename: 검사(키·없는 id·사람·켜짐·id 규칙·겹침·이름과 같음·같은 id)', async (t) => {
  const { dir } = makeDataDir({ bot });
  const app = await start(dir);
  t.after(() => app.close());
  const rename = (id, to, key) => action(app, id, 'rename', { to }, key);

  assert.equal((await rename('ext', 'ext2', null)).status, 403);
  assert.equal((await rename('ghost', 'x')).status, 404);
  assert.equal((await rename('me', 'me2')).status, 400);
  await action(app, 'pm', 'enable');
  assert.equal((await rename('pm', 'pm2')).status, 409);
  await action(app, 'pm', 'disable');
  for (const to of ['Bad', 'all', 'system', '', 'x'.repeat(33), 'ext', 'robo', 'pm', 42, undefined]) {
    const res = await rename('pm', to);
    assert.equal(res.status, 400, String(to));
    assert.equal(typeof res.json.error, 'string');
  }
  assert.deepEqual(Object.keys(readData(dir, 'config.json').members), ['me', 'pm', 'ext', 'bot']);
});

test('rename: config 키·sessions·cursors를 옮기고 순서를 지킨다, messages.jsonl은 그대로, 재시작 뒤에도 유지', async (t) => {
  const { dir, config } = makeDataDir({ bot });
  let app = await start(dir);
  t.after(() => app.close());
  await say(app, '@ext @robo @pm 옛 멘션');
  await api(app, 'POST', '/api/messages', { author: 'ext', channel: 'general', text: '외부가 쓴 글' });
  assert.equal((await raw(app, { path: '/api/mentions/next?as=ext' })).status, 200);
  const before = readFileSync(join(dir, 'messages.jsonl'), 'utf8');
  const sessions = readData(dir, 'sessions.json');
  const extCursor = readData(dir, 'cursors.json').ext;

  const renamed = await action(app, 'ext', 'rename', { to: 'ext-new' });
  assert.equal(renamed.status, 200);
  assert.deepEqual(renamed.json, { id: 'ext-new', member: config.members.ext });
  assert.equal((await action(app, 'bot', 'rename', { to: 'bot2' })).status, 200);

  const check = () => {
    assert.deepEqual(Object.keys(readData(dir, 'config.json').members), ['me', 'pm', 'ext-new', 'bot2']);
    assert.deepEqual(readData(dir, 'config.json').members.bot2, bot);
    assert.deepEqual(readData(dir, 'sessions.json'), { pm: sessions.pm, bot2: sessions.bot });
    assert.deepEqual(readData(dir, 'cursors.json'), { 'ext-new': extCursor });
    assert.equal(readFileSync(join(dir, 'messages.jsonl'), 'utf8'), before);
  };
  check();
  assert.deepEqual(app.runners.ids(), ['pm', 'bot2']);
  // 옛 id 앞으로 쌓인 멘션은 새 id로 넘어가지 않는다
  assert.equal(app.runners.state('bot2').queue, 0);
  assert.equal((await raw(app, { path: '/api/mentions/next?as=ext' })).status, 404);
  assert.equal((await raw(app, { path: '/api/mentions/next?as=ext-new' })).status, 204);

  await app.close();
  app = await start(dir);
  check();
  await say(app, '@ext-new 새 id로');
  assert.equal((await raw(app, { path: '/api/mentions/next?as=ext-new' })).json.text, '@ext-new 새 id로');
});

test('rename: 실행 중이면 꺼도 409, 끝난 뒤 바꾸고 새 id로 켜면 같은 Claude 세션을 --resume으로 이어 쓴다', async (t) => {
  const { dir } = makeDataDir();
  const app = await start(dir, { runTimeoutMs: 1500 });
  t.after(() => app.close());
  await action(app, 'pm', 'enable');
  await say(app, '@pm 세션 만들기');
  await waitFor(() => app.store.messages.some((m) => m.author === 'pm'), { what: 'pm 첫 답' });
  await waitFor(() => app.runners.state('pm').state === 'idle', { what: 'pm 대기' });
  const { sessionId } = app.runners.state('pm');

  await say(app, '@pm MODE=hang');
  await waitFor(() => app.runners.state('pm').state === 'running', { what: '실행 시작' });
  await action(app, 'pm', 'disable');
  assert.equal(app.runners.state('pm').state, 'running');
  assert.equal((await action(app, 'pm', 'rename', { to: 'pm2' })).status, 409);
  assert.equal((await action(app, 'pm', 'delete')).status, 409);
  await waitFor(() => app.runners.state('pm').state === 'off', { what: '시간 초과 뒤 꺼짐' });

  assert.equal((await action(app, 'pm', 'rename', { to: 'pm2' })).status, 200);
  assert.equal(app.runners.state('pm2').sessionId, sessionId);
  await action(app, 'pm2', 'enable');
  await say(app, '@pm2 이어서');
  await waitFor(() => app.store.messages.some((m) => m.author === 'pm2'), { what: 'pm2 답' });
  const last = starts().at(-1);
  assert.deepEqual(last.argv.slice(-2), ['--resume', sessionId]);
  assert.match(last.stdin, /pm2\(PM\)/);
  assert.ok(existsSync(join(dir, 'logs', 'pm.log')));
  assert.match(readFileSync(join(dir, 'logs', 'pm2.log'), 'utf8'), /--resume/);
});

test('delete: 검사, config·sessions·cursors에서 사라짐, 지운 id 멘션은 아무도 깨우지 않음, 지난 글·로그는 그대로', async (t) => {
  const { dir } = makeDataDir({ bot });
  const app = await start(dir);
  t.after(() => app.close());
  const remove = (id, key) => action(app, id, 'delete', {}, key);

  await action(app, 'pm', 'enable');
  await say(app, '@pm 지우기 전');
  await waitFor(() => app.store.messages.some((m) => m.author === 'pm'), { what: 'pm 답' });
  await waitFor(() => app.runners.state('pm').state === 'idle', { what: 'pm 대기' });
  await api(app, 'POST', '/api/messages', { author: 'ext', channel: 'general', text: '외부 글' });

  assert.equal((await remove('pm', null)).status, 403);
  assert.equal((await remove('ghost')).status, 404);
  assert.equal((await remove('me')).status, 400);
  assert.equal((await remove('pm')).status, 409);
  await action(app, 'pm', 'disable');
  const before = readFileSync(join(dir, 'messages.jsonl'), 'utf8');
  const calls = claudeCalls().length;

  const res = await remove('pm');
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, { deleted: 'pm' });
  assert.equal((await remove('ext')).status, 200);
  assert.deepEqual(Object.keys(readData(dir, 'config.json').members), ['me', 'bot']);
  assert.deepEqual(Object.keys(readData(dir, 'sessions.json')), ['bot']);
  assert.deepEqual(readData(dir, 'cursors.json'), {});
  assert.deepEqual(app.runners.ids(), ['bot']);
  assert.equal(readFileSync(join(dir, 'messages.jsonl'), 'utf8'), before);
  assert.ok(existsSync(join(dir, 'logs', 'pm.log')));

  const m = await say(app, '@pm @ext 지운 계정');
  assert.deepEqual(m.mentions, []);
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(claudeCalls().length, calls);
  assert.equal((await action(app, 'pm', 'enable')).status, 404);
  const list = (await raw(app, { path: '/api/messages?channel=general' })).json;
  assert.ok(list.some((x) => x.author === 'ext' && x.text === '외부 글'));
  assert.ok(app.store.messages.some((x) => x.author === 'pm'));
});
