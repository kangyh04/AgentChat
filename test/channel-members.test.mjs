// 채널 소속: 설정 불러오기, 추가·빼기 API, 멘션 거르기와 알림 글, 글쓰기·읽기 제한, CLI, 안내문, SSE config.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { CLI, api, claudeCalls, makeDataDir, openStream, raw, say, start, waitFor, withoutChannels } from '../testkit/helpers.mjs';
import { readJson, writeJson } from '../src/store.mjs';

const ext2 = { name: '외부2', kind: 'ai', runner: 'external' }; // 소속 없음(옛 설정과 같은 모양)
const addTo = (app, channel, id, key = app.key) => api(app, 'POST', `/api/channels/${channel}/members`, { id }, { key });
const removeFrom = (app, channel, id, key = app.key) => api(app, 'POST', `/api/channels/${channel}/members/${id}/delete`, {}, { key });
const enable = (app, id) => api(app, 'POST', `/api/members/${id}/enable`, {}, { key: app.key });
const disable = (app, id) => api(app, 'POST', `/api/members/${id}/disable`, {}, { key: app.key });
const extPost = (app, author, channel, text, thread) => api(app, 'POST', '/api/messages', { author, channel, text, ...(thread ? { thread } : {}) });

function cli(args) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, AGENTCHAT_URL: '' }, shell: false });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => {
      out += d;
    });
    child.stderr.on('data', (d) => {
      err += d;
    });
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

test('불러오기: AI 계정에 channels가 없으면 빈 배열, 없는 채널·겹침·사람 계정의 channels는 시작 실패', async () => {
  const { dir, config } = makeDataDir({ ext2 });
  const app = await start(dir);
  assert.deepEqual((await raw(app, { path: '/api/config' })).json.members.ext2, { ...ext2, channels: [] });
  assert.equal((await raw(app, { path: '/api/config' })).json.members.me.channels, undefined);
  await app.close();

  const bad = [
    { ...config.members, ext2: { ...ext2, channels: ['nope'] } },
    { ...config.members, ext2: { ...ext2, channels: ['general', 'general'] } },
    { ...config.members, ext2: { ...ext2, channels: 'general' } },
    { ...config.members, me: { ...config.members.me, channels: [] } },
  ];
  for (const members of bad) {
    writeJson(join(dir, 'config.json'), { ...config, members });
    await assert.rejects(start(dir), /channels/, JSON.stringify(members.ext2 ?? members.me));
  }
});

test('추가·빼기 API: 403·404·400·409, 응답, config.json, SSE config', async (t) => {
  const { dir } = makeDataDir({ ext2 });
  const app = await start(dir);
  t.after(() => app.close());
  const stream = openStream(app);
  t.after(() => stream.close());
  await stream.ready;

  assert.equal((await addTo(app, 'general', 'ext2', null)).status, 403);
  assert.equal((await addTo(app, 'nope', 'ext2')).status, 404);
  for (const id of ['ghost', 'me', 42, undefined]) assert.equal((await addTo(app, 'general', id)).status, 400, String(id));
  assert.equal((await addTo(app, 'general', 'pm')).status, 409);
  const joined = await addTo(app, 'general', 'ext2');
  assert.deepEqual(joined.json, { channel: 'general', members: ['pm', 'ext', 'ext2'] });
  assert.deepEqual(readJson(join(dir, 'config.json')).members.ext2.channels, ['general']);
  const configEvent = await waitFor(() => stream.events.find((e) => e.event === 'config'), { what: 'config 이벤트' });
  assert.deepEqual(configEvent.data.members.ext2.channels, ['general']);

  assert.equal((await removeFrom(app, 'general', 'ext2', null)).status, 403);
  assert.equal((await removeFrom(app, 'other', 'ext2')).status, 404);
  assert.equal((await removeFrom(app, 'nope', 'ext2')).status, 404);
  assert.equal((await removeFrom(app, 'general', 'me')).status, 404);
  assert.equal((await removeFrom(app, 'general', 'ghost')).status, 404);
  assert.deepEqual((await removeFrom(app, 'general', 'ext2')).json, { channel: 'general', members: ['pm', 'ext'] });
  assert.deepEqual(readJson(join(dir, 'config.json')).members.ext2.channels, []);
  await waitFor(() => stream.events.filter((e) => e.event === 'config').length === 2, { what: '두 번째 config 이벤트' });
});

test('빼기: 그 채널을 실행 중이면 409, 대기열에서 그 채널 멘션만 빠지고 lastSeen은 남는다. external은 mentions/next에서도 빠진다', async (t) => {
  const { dir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  await enable(app, 'pm');
  const slow = await say(app, '@pm 느리게 MODE=slow', { channel: 'other' });
  await waitFor(() => app.runners.state('pm').state === 'running', { what: 'pm 실행' });
  assert.equal((await removeFrom(app, 'other', 'pm')).status, 409);
  await waitFor(() => app.runners.state('pm').state === 'idle', { what: 'pm 끝' });
  const sessions = () => readJson(join(dir, 'sessions.json')).pm;
  const seen = sessions().lastSeen[slow.id];
  assert.ok(seen > slow.id);

  await disable(app, 'pm');
  await say(app, '@pm other 대기', { channel: 'other' });
  await say(app, '@pm general 대기');
  assert.equal(app.runners.state('pm').queue, 2);
  assert.equal((await removeFrom(app, 'other', 'pm')).status, 200);
  assert.equal(app.runners.state('pm').queue, 1);
  assert.equal(sessions().lastSeen[slow.id], seen);
  // 다시 시작해도(대기열을 커서에서 다시 만들어도) 빠진 채널 멘션은 돌아오지 않는다
  await app.close();
  const again = await start(dir);
  t.after(() => again.close());
  assert.equal(again.runners.state('pm').queue, 1);

  await say(again, '@ext 받기 전에 뺀다', { channel: 'other' });
  assert.equal((await removeFrom(again, 'other', 'ext')).status, 200);
  assert.equal((await raw(again, { path: '/api/mentions/next?as=ext' })).status, 204);
});

test('멘션: 소속 AI만 mentions에 넣고, 소속이 아닌 AI는 같은 스레드에 알림 글 하나. @all은 그 채널 소속만, AI 글도 같다', async (t) => {
  const { dir } = makeDataDir({ ext2, ext3: { name: '외부3', kind: 'ai', runner: 'external', channels: ['other'] } });
  const app = await start(dir);
  t.after(() => app.close());

  const root = await say(app, '@pm @외부2 @ext3 @me 봐');
  assert.deepEqual(root.mentions, ['pm', 'me']);
  const notice = app.store.messages.at(-1);
  assert.deepEqual(
    [notice.author, notice.kind, notice.thread, notice.channel, notice.mentions, notice.text],
    ['system', 'system', root.id, 'general', [], '외부2, 외부3은(는) #general에 없어 부르지 않았다. 채널 화면에서 세션을 추가한다.'],
  );

  const reply = await say(app, '@외부2 답글에서', { thread: root.id });
  assert.deepEqual(reply.mentions, []);
  assert.equal(app.store.messages.at(-1).thread, root.id);

  const all = await say(app, '@all 모여', { channel: 'other' });
  assert.deepEqual(all.mentions.sort(), ['ext', 'ext3', 'pm']);
  assert.equal(app.store.messages.at(-1).id, all.id, '@all만으로는 알림 글이 없다');

  const fromAi = (await extPost(app, 'ext', 'general', '@all @외부2 같이')).json;
  assert.deepEqual(fromAi.mentions, ['pm']);
  assert.equal(app.store.messages.at(-1).text, '외부2은(는) #general에 없어 부르지 않았다. 채널 화면에서 세션을 추가한다.');
  assert.equal(app.store.messages.at(-1).thread, fromAi.id);

  const plain = await say(app, '멘션 없음');
  assert.equal(app.store.messages.at(-1).id, plain.id);
});

test('글쓰기: AI 계정이 속하지 않은 채널에 쓰면 403', async (t) => {
  const { dir } = makeDataDir({ ext2: { ...ext2, channels: ['general'] } });
  const app = await start(dir);
  t.after(() => app.close());
  assert.equal((await extPost(app, 'ext2', 'general', '여기는 된다')).status, 201);
  const denied = await extPost(app, 'ext2', 'other', '여기는 안 된다');
  assert.equal(denied.status, 403);
  assert.match(denied.json.error, /ext2는 #other에 없다/);
});

test('읽기: as를 주면 소속 채널만(messages 403, stream은 after 재전송과 새 글 모두 거름, 소속이 바뀌면 바로 반영)', async (t) => {
  const { dir } = makeDataDir({ ext2: { ...ext2, channels: ['general'] } });
  const app = await start(dir);
  t.after(() => app.close());
  const g1 = await say(app, 'general 1');
  await say(app, 'other 1', { channel: 'other' });

  assert.equal((await raw(app, { path: '/api/messages?channel=general&as=ext2' })).status, 200);
  assert.equal((await raw(app, { path: '/api/messages?channel=other&as=ext2' })).status, 403);
  assert.equal((await raw(app, { path: '/api/messages?channel=other&as=ghost' })).status, 404);
  assert.equal((await raw(app, { path: '/api/messages?channel=other&as=me' })).status, 200);
  assert.equal((await raw(app, { path: '/api/messages?channel=other' })).status, 200);
  assert.equal((await raw(app, { path: '/api/stream?as=ghost' })).status, 404);

  const stream = openStream(app, '?as=ext2&after=0');
  t.after(() => stream.close());
  const all = openStream(app, '?after=0');
  t.after(() => all.close());
  await waitFor(() => stream.events.some((e) => e.event === 'ready') && all.events.some((e) => e.event === 'ready'), { what: 'ready' });
  await say(app, 'general 2');
  await say(app, 'other 2', { channel: 'other' });
  await addTo(app, 'other', 'ext2');
  await say(app, 'other 3', { channel: 'other' });
  await waitFor(() => all.events.some((e) => e.data?.text === 'other 3'), { what: '전체 스트림의 other 3' });
  await waitFor(() => stream.events.some((e) => e.data?.text === 'other 3'), { what: 'ext2 스트림의 other 3' });
  const texts = (s) => s.events.filter((e) => e.event === 'message').map((e) => e.data.text);
  assert.deepEqual(texts(stream), [g1.text, 'general 2', 'other 3']);
  assert.deepEqual(texts(all), ['general 1', 'other 1', 'general 2', 'other 2', 'other 3']);
  assert.ok(stream.events.some((e) => e.event === 'config'), 'as 스트림도 config 이벤트는 받는다');
});

test('CLI: read는 --as가 필요하고 소속 채널만, channels --as는 소속 채널만', async (t) => {
  const { dir } = makeDataDir({ ext2: { ...ext2, channels: ['other'] } });
  const app = await start(dir);
  t.after(() => app.close());
  await say(app, '다른 채널 글', { channel: 'other' });

  const noAs = await cli(['read', '--server', app.base, '--channel', 'other']);
  assert.equal(noAs.code, 1);
  assert.match(noAs.err, /--as/);
  const ok = await cli(['read', '--server', app.base, '--as', 'ext2', '--channel', 'other']);
  assert.equal(ok.code, 0, ok.err);
  assert.match(ok.out, /: 다른 채널 글\n$/);
  const denied = await cli(['read', '--server', app.base, '--as', 'ext2', '--channel', 'general']);
  assert.equal(denied.code, 1);
  assert.match(denied.err, /403/);

  assert.equal((await cli(['channels', '--server', app.base, '--as', 'ext2'])).out, 'other\n');
  assert.equal((await cli(['channels', '--server', app.base, '--as', 'me'])).out, 'general\nother\n');
  assert.equal((await cli(['channels', '--server', app.base])).out, 'general\nother\n');
  const ghost = await cli(['channels', '--server', app.base, '--as', 'ghost']);
  assert.equal(ghost.code, 1);
  assert.match(ghost.err, /없는 계정이다: ghost/);
});

test('PUT은 소속을 그대로 두고 channels가 있으면 400, 채널을 지우면 모든 계정의 소속에서 뺀다', async (t) => {
  const { dir, config } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  const put = (body) => api(app, 'PUT', '/api/members/pm', body, { key: app.key });

  const refused = await put({ ...withoutChannels(config.members.pm), channels: ['general'] });
  assert.equal(refused.status, 400);
  assert.match(refused.json.error, /channels는 채널 API/);
  const saved = await put({ ...withoutChannels(config.members.pm), name: 'PM2' });
  assert.deepEqual(saved.json, { ...config.members.pm, name: 'PM2' });
  assert.deepEqual(readJson(join(dir, 'config.json')).members.pm.channels, ['general', 'other']);

  assert.equal((await api(app, 'POST', '/api/channels/other/delete', {}, { key: app.key })).status, 200);
  const members = readJson(join(dir, 'config.json')).members;
  assert.deepEqual([members.pm.channels, members.ext.channels], [['general'], ['general']]);
  assert.deepEqual((await raw(app, { path: '/api/config' })).json.members.ext.channels, ['general']);
});

test('안내문의 AI 계정 목록은 그 스레드 채널에 속한 AI만', async (t) => {
  const { dir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  await removeFrom(app, 'other', 'ext');
  await enable(app, 'pm');
  await say(app, '@pm 보자 MODE=ok', { channel: 'other' });
  await waitFor(() => claudeCalls().some((c) => c.phase === 'end'), { what: 'pm 실행' });
  const stdin = claudeCalls().find((c) => c.phase === 'start').stdin;
  assert.match(stdin, /^- 이 채널\(#other\)의 AI 계정: pm\(PM\)$/m);
  assert.match(stdin, /^- 사람 계정: me\(사용자\)$/m);
});
