import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { api, makeDataDir, openStream, raw, say, start, waitFor } from '../testkit/helpers.mjs';
import { writeJson } from '../src/store.mjs';

test('Host 검사와 정적 파일', async (t) => {
  const { dir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());

  assert.equal((await raw(app, { path: '/api/config', headers: { Host: `evil.example:${app.port}` } })).status, 403);
  assert.equal((await raw(app, { path: '/api/config', headers: { Host: '127.0.0.1:1' } })).status, 403);
  assert.equal((await raw(app, { path: '/api/config', headers: { Host: `localhost:${app.port}` } })).status, 200);
  const page = await raw(app, { path: '/' });
  assert.equal(page.status, 200);
  assert.match(page.headers['content-type'], /text\/html/);
  assert.equal(page.headers['access-control-allow-origin'], undefined);
  assert.equal((await raw(app, { path: '/app.js' })).status, 200);
  for (const path of ['/..%2fpackage.json', '/%2e%2e%2fsrc%2fserver.mjs', '/..%5cpackage.json']) {
    const res = await raw(app, { path });
    assert.equal(res.status, 403, path);
    assert.deepEqual(Object.keys(res.json), ['error', 'code', 'params']);
    assert.equal(res.json.code, 'outsidePublic');
  }
  assert.equal((await raw(app, { path: '/nope.js' })).status, 404);
  assert.equal((await raw(app, { path: '/api/nope' })).status, 404);
});

test('사람 글쓰기: 키·형식·크기·존재 검증', async (t) => {
  const { dir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  const good = { author: 'me', channel: 'general', text: '안녕' };

  assert.equal((await api(app, 'POST', '/api/human/messages', good)).status, 403);
  assert.equal((await api(app, 'POST', '/api/human/messages', good, { key: 'x'.repeat(48) })).status, 403);
  assert.equal((await api(app, 'POST', '/api/human/messages', good, { key: app.key.slice(1) })).status, 403);
  const plain = await raw(app, { method: 'POST', path: '/api/human/messages', headers: { 'Content-Type': 'text/plain', 'X-Human-Key': app.key }, body: JSON.stringify(good) });
  assert.equal(plain.status, 415);
  const broken = await raw(app, { method: 'POST', path: '/api/human/messages', headers: { 'Content-Type': 'application/json', 'X-Human-Key': app.key }, body: '{' });
  assert.equal(broken.status, 400);
  const huge = await raw(app, { method: 'POST', path: '/api/human/messages', headers: { 'Content-Type': 'application/json', 'X-Human-Key': app.key }, body: JSON.stringify({ ...good, text: 'x'.repeat(70 * 1024) }) });
  assert.equal(huge.status, 400);
  assert.equal((await api(app, 'POST', '/api/human/messages', { ...good, text: '  ' }, { key: app.key })).status, 400);
  assert.equal((await api(app, 'POST', '/api/human/messages', { ...good, text: 'x'.repeat(20001) }, { key: app.key })).status, 400);
  assert.equal((await api(app, 'POST', '/api/human/messages', { ...good, text: 'x'.repeat(20000) }, { key: app.key })).status, 201);
  assert.equal((await api(app, 'POST', '/api/human/messages', { ...good, channel: 'nope' }, { key: app.key })).status, 404);
  assert.equal((await api(app, 'POST', '/api/human/messages', { ...good, author: 'pm' }, { key: app.key })).status, 403);
  assert.equal((await api(app, 'POST', '/api/human/messages', { ...good, author: 'ghost' }, { key: app.key })).status, 404);

  const root = await say(app, '루트');
  const reply = await say(app, '답글', { thread: root.id });
  assert.equal(reply.thread, root.id);
  assert.equal((await api(app, 'POST', '/api/human/messages', { ...good, thread: 999 }, { key: app.key })).status, 404);
  assert.equal((await api(app, 'POST', '/api/human/messages', { ...good, thread: reply.id }, { key: app.key })).status, 400);
  assert.equal((await api(app, 'POST', '/api/human/messages', { ...good, channel: 'other', thread: root.id }, { key: app.key })).status, 400);
  assert.equal((await api(app, 'POST', '/api/human/messages', { ...good, thread: String(root.id) }, { key: app.key })).status, 400);
});

test('AI 글쓰기 경로는 external 계정만', async (t) => {
  const { dir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  const res = await api(app, 'POST', '/api/messages', { author: 'ext', channel: 'general', text: '@me 확인 부탁' });
  assert.equal(res.status, 201);
  assert.deepEqual(res.json.mentions, ['me']);
  assert.equal(res.json.kind, 'ai');
  assert.equal((await api(app, 'POST', '/api/messages', { author: 'pm', channel: 'general', text: 'x' })).status, 403);
  assert.equal((await api(app, 'POST', '/api/messages', { author: 'me', channel: 'general', text: 'x' })).status, 403);
  assert.equal((await api(app, 'POST', '/api/messages', { author: 'system', channel: 'general', text: 'x' })).status, 404);
});

test('채널 만들기와 글 읽기(limit·thread·답글 수)', async (t) => {
  const { dir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  assert.equal((await api(app, 'POST', '/api/channels', { name: 'new' })).status, 403);
  assert.equal((await api(app, 'POST', '/api/channels', { name: 'Bad Name' }, { key: app.key })).status, 400);
  assert.equal((await api(app, 'POST', '/api/channels', { name: 'general' }, { key: app.key })).status, 409);
  assert.equal((await api(app, 'POST', '/api/channels', { name: 'new' }, { key: app.key })).status, 201);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')).channels, ['general', 'other', 'new']);

  const root = await say(app, '루트');
  for (let i = 0; i < 3; i += 1) await say(app, `답 ${i}`, { thread: root.id });
  for (let i = 0; i < 205; i += 1) await say(app, `글 ${i}`);
  const list = (await raw(app, { path: '/api/messages?channel=general' })).json;
  assert.equal(list.length, 200);
  assert.ok(list.every((m) => m.thread === null));
  const all = (await raw(app, { path: '/api/messages?channel=general&limit=1000' })).json;
  assert.equal(all[0].id, root.id);
  assert.equal(all[0].replies, 3);
  assert.equal((await raw(app, { path: '/api/messages?channel=general&limit=1001' })).status, 400);
  assert.equal((await raw(app, { path: '/api/messages?channel=general&limit=0' })).status, 400);
  assert.equal((await raw(app, { path: '/api/messages' })).status, 400);
  assert.equal((await raw(app, { path: '/api/messages?channel=nope' })).status, 404);
  const thread = (await raw(app, { path: `/api/messages?channel=general&thread=${root.id}&limit=2` })).json;
  assert.deepEqual(thread.map((m) => m.text), ['루트', '답 1', '답 2']);
  assert.equal((await raw(app, { path: `/api/messages?channel=other&thread=${root.id}` })).status, 404);
  assert.equal((await raw(app, { path: `/api/messages?channel=general&thread=${root.id + 1}` })).status, 400);
});

test('계정 편집 PUT: 검증과 저장', async (t) => {
  const { dir, workdir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  const put = (id, body, key = app.key) => api(app, 'PUT', `/api/members/${id}`, body, { key });
  const claude = { name: '기획', kind: 'ai', runner: 'claude', cwd: workdir, allowedTools: ['Read', 'Bash(git status)'] };

  assert.equal((await put('plan', claude, null)).status, 403);
  const bad = [
    ['Bad', claude],
    ['all', claude],
    ['system', claude],
    ['plan', { ...claude, cwd: 'relative\\path' }],
    ['plan', { ...claude, cwd: join(workdir, 'missing') }],
    ['plan', { ...claude, allowedTools: [] }],
    ['plan', { ...claude, allowedTools: ['Read', 'Bash rm'] }],
    ['plan', { ...claude, allowedTools: ['--dangerously-skip-permissions'] }],
    ['plan', { ...claude, allowedTools: 'Read' }],
    ['plan', { ...claude, allowedTools: ['mcp__'] }],
    ['plan', { ...claude, allowedTools: ['mcp__comfy mcp'] }],
    ['plan', { ...claude, allowedTools: ['mcp__comfy(x)'] }],
    ['plan', { ...claude, allowedTools: ['mcp__comfy__run.workflow'] }],
    ['plan', { ...claude, model: '--evil' }],
    ['plan', { ...claude, extra: 1 }],
    ['plan', { ...claude, runner: 'gpt' }],
    ['plan', { ...claude, runner: undefined }],
    ['plan', { ...claude, name: 'PM' }],
    ['plan', { ...claude, name: 'all' }],
    ['plan', { ...claude, name: 'has space' }],
    ['plan', { ...claude, name: 'ext' }],
    ['plan', { name: '봇', kind: 'ai', runner: 'ollama', model: 'm' }],
    ['plan', { name: '봇', kind: 'ai', runner: 'ollama', model: 'm', ollamaUrl: 'file:///x' }],
    ['me', { name: '사용자', kind: 'ai', runner: 'external' }],
    ['plan', { name: '사람', kind: 'robot' }],
  ];
  for (const [id, body] of bad) {
    const res = await put(id, body);
    assert.equal(res.status, 400, `${id} ${JSON.stringify(body)}`);
    assert.equal(typeof res.json.error, 'string');
  }
  assert.equal((await put('mcponly', { ...claude, name: 'MCP전용', allowedTools: ['mcp__comfy-mcp', 'mcp__comfy-mcp__run_workflow'] })).status, 200);
  const ok = await put('plan', claude);
  assert.equal(ok.status, 200);
  assert.deepEqual(ok.json, { ...claude, channels: [] });
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')).members.plan, { ...claude, channels: [] });
  assert.ok((await raw(app, { path: '/api/runners' })).json.some((s) => s.id === 'plan' && s.state === 'off'));
  assert.equal((await put('bot', { name: '봇', kind: 'ai', runner: 'ollama', model: 'qwen3:1.7b', ollamaUrl: 'http://127.0.0.1:9', system: '짧게' })).status, 200);
  assert.equal((await put('ext2', { name: '외부2', kind: 'ai', runner: 'external' })).status, 200);
  assert.equal(JSON.parse(readFileSync(join(dir, 'cursors.json'), 'utf8')).ext2, 0);
});

test('SSE: after 뒤의 글 재전송, ready, runner 상태, 새 글', async (t) => {
  const { dir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  for (let i = 1; i <= 3; i += 1) await say(app, `글 ${i}`);
  const stream = openStream(app, '?after=1');
  t.after(() => stream.close());
  const res = await stream.ready;
  assert.match(res.headers['content-type'], /text\/event-stream/);
  await waitFor(() => stream.events.some((e) => e.event === 'runner'), { what: 'runner 이벤트' });
  assert.deepEqual(stream.events.filter((e) => e.event === 'message').map((e) => e.data.text), ['글 2', '글 3']);
  assert.deepEqual(stream.events.find((e) => e.event === 'ready').data, { lastId: 3 });
  const runner = stream.events.find((e) => e.event === 'runner');
  assert.deepEqual(runner.data, { id: 'pm', enabled: false, state: 'off', queue: 0, sessionId: null, lastError: null, runningThread: null, context: null });
  assert.match(runner.raw, /^event: runner\ndata: /);

  await say(app, '글 4');
  await waitFor(() => stream.events.some((e) => e.data?.text === '글 4'), { what: '새 글' });
  assert.equal((await api(app, 'POST', '/api/members/pm/enable', {}, { key: app.key })).status, 200);
  await waitFor(() => stream.events.some((e) => e.event === 'runner' && e.data.state === 'idle'), { what: '켜진 상태' });
  assert.equal((await raw(app, { path: '/api/stream?after=x' })).status, 400);

  const live = openStream(app);
  t.after(() => live.close());
  await waitFor(() => live.events.some((e) => e.event === 'ready'), { what: 'ready' });
  assert.equal(live.events.filter((e) => e.event === 'message').length, 0);
});

test('mentions/next: 검증, 커서, 즉시 204, 기다리다 받기, 시간 초과', async (t) => {
  const { dir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  const next = (q) => raw(app, { path: `/api/mentions/next?${q}` });

  assert.equal((await next('as=ghost')).status, 404);
  assert.equal((await next('as=pm')).status, 400);
  assert.equal((await next('as=me')).status, 400);
  for (const timeout of ['0', '3601', 'x', '1.5']) assert.equal((await next(`as=ext&timeout=${timeout}`)).status, 400);
  assert.equal((await next('as=ext')).status, 204);

  await say(app, '@ext 하나');
  await api(app, 'POST', '/api/messages', { author: 'ext', channel: 'general', text: '@ext 자기 글은 아니다' });
  await say(app, '@pm 남의 멘션');
  const m = await next('as=ext');
  assert.equal(m.status, 200);
  assert.equal(m.json.text, '@ext 하나');
  assert.equal((await next('as=ext')).status, 204);
  assert.equal(JSON.parse(readFileSync(join(dir, 'cursors.json'), 'utf8')).ext, m.json.id);

  const waiting = next('as=ext&timeout=5');
  await new Promise((resolve) => setTimeout(resolve, 200));
  await say(app, '@외부 둘');
  const got = await waiting;
  assert.equal(got.status, 200);
  assert.equal(got.json.text, '@외부 둘');

  const began = Date.now();
  assert.equal((await next('as=ext&timeout=1')).status, 204);
  assert.ok(Date.now() - began >= 950);
});

test('재시작 뒤 글·번호·커서·세션 유지, 커서 없는 external은 최대 id부터', async (t) => {
  const { dir } = makeDataDir();
  let app = await start(dir);
  await say(app, '@ext 처음');
  await say(app, 'MODE=ok @pm 꺼진 동안');
  assert.equal((await raw(app, { path: '/api/mentions/next?as=ext' })).status, 200);
  await say(app, '@ext 재시작 뒤에 받을 것');
  const sessions = JSON.parse(readFileSync(join(dir, 'sessions.json'), 'utf8'));
  sessions.pm.lastSeen = { 99: 5 };
  await app.close();
  writeJson(join(dir, 'sessions.json'), sessions);

  app = await start(dir);
  const m = await raw(app, { path: '/api/mentions/next?as=ext' });
  assert.equal(m.json.text, '@ext 재시작 뒤에 받을 것');
  const posted = await say(app, '다음 번호');
  assert.equal(posted.id, 4);
  assert.deepEqual(JSON.parse(readFileSync(join(dir, 'sessions.json'), 'utf8')).pm.lastSeen, { 99: 5 });
  // 꺼진 동안 온 멘션을 재시작 뒤에도 들고 있다가 켜면 처리한다
  assert.equal((await raw(app, { path: '/api/runners' })).json[0].queue, 1);
  await api(app, 'POST', '/api/members/pm/enable', {}, { key: app.key });
  await waitFor(() => app.store.messages.find((x) => x.author === 'pm'), { what: 'pm 답' });
  await waitFor(() => app.runners.state('pm').state === 'idle', { what: 'pm 대기' });
  const sessionId = app.runners.state('pm').sessionId;
  assert.match(sessionId, /^[0-9a-f-]{36}$/);
  await app.close();

  app = await start(dir);
  t.after(() => app.close());
  assert.deepEqual(app.runners.state('pm'), { id: 'pm', enabled: true, state: 'idle', queue: 0, sessionId, lastError: null, runningThread: null, context: null });

  // 커서 파일이 없으면 지금까지의 멘션은 건너뛴다
  await app.close();
  rmSync(join(dir, 'cursors.json'));
  app = await start(dir);
  assert.equal((await raw(app, { path: '/api/mentions/next?as=ext' })).status, 204);
});
