import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CLI, api, makeDataDir, say, start, waitFor } from '../testkit/helpers.mjs';
import { AI_STREAK_LIMIT, writeJson } from '../src/store.mjs';

// CLI를 자식 프로세스로 띄우고 stdout 줄을 모은다.
function runCli(args, { env = {}, stdin } = {}) {
  const child = spawn(process.execPath, [CLI, ...args], { env: { ...process.env, AGENTCHAT_URL: '', ...env }, shell: false });
  const lines = [];
  let out = '';
  let err = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (d) => {
    out += d;
    lines.push(...out.split('\n').slice(lines.length, -1));
  });
  child.stderr.on('data', (d) => {
    err += d;
  });
  if (stdin !== undefined) child.stdin.end(stdin);
  const exited = new Promise((resolve) => child.on('close', (code) => resolve({ code, out, err })));
  return { child, lines, exited };
}
const parse = (line) => [line.slice(0, line.indexOf(' ')), JSON.parse(line.slice(line.indexOf(' ') + 1))];

test('post: stdin 본문, 새 id 출력, channels·read, 서버 주소 없으면 오류', async (t) => {
  const { dir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());

  const posted = await runCli(['post', '--server', app.base, '--as', 'ext', '--channel', 'general'], { stdin: '여러 줄\n@me 본문\n' }).exited;
  assert.equal(posted.code, 0, posted.err);
  const id = Number(posted.out.trim());
  assert.equal(app.store.get(id).text, '여러 줄\n@me 본문\n');
  assert.equal(app.store.get(id).author, 'ext');

  const reply = await runCli(['post', '--as', 'ext', '--channel', 'general', '--thread', String(id), '답', '글'], { env: { AGENTCHAT_URL: app.base } }).exited;
  assert.equal(reply.code, 0, reply.err);
  assert.deepEqual([app.store.get(id + 1).text, app.store.get(id + 1).thread], ['답 글', id]);

  const denied = await runCli(['post', '--server', app.base, '--as', 'pm', '--channel', 'general', 'x']).exited;
  assert.equal(denied.code, 1);
  assert.match(denied.err, /403/);
  assert.equal((await runCli(['post', '--server', app.base, '--as', 'ext', '--channel', 'general', '--thread', 'abc', 'x']).exited).code, 1);

  const channels = await runCli(['channels', '--server', app.base]).exited;
  assert.equal(channels.out, 'general\nother\n');
  const read = await runCli(['read', '--server', app.base, '--as', 'ext', '--channel', 'general']).exited;
  assert.match(read.out, new RegExp(`^#${id} 외부\\(AI\\) \\S+ \\[답글 1\\]: 여러 줄\\n@me 본문\\n`));
  const thread = await runCli(['read', '--server', app.base, '--as', 'ext', '--channel', 'general', '--thread', String(id)]).exited;
  assert.match(thread.out, new RegExp(`\\n  #${id + 1} 외부\\(AI\\) \\S+: 답 글\\n$`));

  const noServer = await runCli(['channels']).exited;
  assert.equal(noServer.code, 1);
  assert.match(noServer.err, /서버 주소가 없다/);
});

test('wait: 멘션을 받으면 MENTION 한 줄과 0, 시간 초과는 2, 그 밖의 오류는 1', async (t) => {
  const { dir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());

  const waiting = runCli(['wait', '--server', app.base, '--as', 'ext', '--timeout', '10']);
  await new Promise((resolve) => setTimeout(resolve, 500));
  const root = await say(app, '@ext 일어나   여러\n줄');
  const got = await waiting.exited;
  assert.equal(got.code, 0, got.err);
  const [tag, fields] = parse(got.out.trim());
  assert.equal(tag, 'MENTION');
  assert.deepEqual(fields, { id: root.id, channel: 'general', thread: root.id, from: 'me', from_kind: 'human', text: '@ext 일어나 여러 줄', files: [] });

  const timedOut = await runCli(['wait', '--server', app.base, '--as', 'ext', '--timeout', '1']).exited;
  assert.equal(timedOut.code, 2);
  assert.equal(timedOut.out, '');
  assert.equal((await runCli(['wait', '--server', app.base, '--as', 'pm', '--timeout', '1']).exited).code, 1);
  assert.equal((await runCli(['wait', '--server', app.base, '--as', 'ext', '--timeout', '0']).exited).code, 1);
  assert.equal((await runCli(['wait', '--server', 'http://127.0.0.1:9', '--as', 'ext', '--timeout', '1']).exited).code, 1);
});

test('listen: READY·MENTION 줄, 자기 글과 wake:false는 거름, 끊기면 백오프로 다시 붙어 빠진 글을 받음', async (t) => {
  const { dir } = makeDataDir({ ext2: { name: '외부2', kind: 'ai', runner: 'external', channels: ['general'] } });
  let app = await start(dir);
  const { port } = app;
  const listener = runCli(['listen', '--server', app.base, '--as', 'ext']);
  t.after(() => listener.child.kill());

  await waitFor(() => listener.lines.length >= 1, { what: 'READY 줄' });
  assert.deepEqual(parse(listener.lines[0]), ['LISTENER-READY', { workspace: 'test', as: 'ext' }]);

  const root = await say(app, '@ext 하나');
  await api(app, 'POST', '/api/messages', { author: 'ext', channel: 'general', text: '@ext 자기 글', thread: root.id });
  // 다른 AI가 같은 스레드에 연달아 쓰면 21번째부터 wake:false
  for (let i = 1; i <= AI_STREAK_LIMIT; i += 1) {
    await api(app, 'POST', '/api/messages', { author: 'ext2', channel: 'general', text: `@ext 연속 ${i}`, thread: root.id });
  }
  assert.equal(app.store.messages.at(-1).wake, false);
  await waitFor(() => listener.lines.some((l) => l.includes(`연속 ${AI_STREAK_LIMIT - 1}`)), { what: '연속 멘션' });
  await new Promise((resolve) => setTimeout(resolve, 300));
  const mentions = listener.lines.filter((l) => l.startsWith('MENTION ')).map((l) => parse(l)[1]);
  assert.deepEqual(mentions[0], { id: root.id, channel: 'general', thread: root.id, from: 'me', from_kind: 'human', text: '@ext 하나', files: [] });
  assert.equal(mentions.length, AI_STREAK_LIMIT);
  assert.deepEqual(mentions.at(-1), { id: root.id + AI_STREAK_LIMIT, channel: 'general', thread: root.id, from: 'ext2', from_kind: 'ai', text: `@ext 연속 ${AI_STREAK_LIMIT - 1}`, files: [] });

  // 서버를 내렸다가 같은 포트로 다시 띄운다. 리스너가 붙기 전에 쓴 글도 after로 받는다.
  await app.close();
  await waitFor(() => listener.lines.some((l) => l.startsWith('LISTENER-ERROR ')), { what: 'ERROR 줄' });
  const error = parse(listener.lines.find((l) => l.startsWith('LISTENER-ERROR ')))[1];
  assert.equal(error.retry_in_s, 1);
  assert.equal(typeof error.error, 'string');
  const config = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8'));
  writeJson(join(dir, 'config.json'), { ...config, port });
  app = await start(dir);
  t.after(() => app.close());
  const missed = await say(app, '@ext 끊긴 동안');
  await waitFor(() => listener.lines.some((l) => l.includes('끊긴 동안')), { what: '재연결 뒤 멘션', timeout: 15000 });
  const live = await say(app, '@외부 다시 붙은 뒤');
  await waitFor(() => listener.lines.some((l) => l.includes('다시 붙은 뒤')), { what: '실시간 멘션' });
  assert.equal(listener.lines.filter((l) => l.startsWith('LISTENER-READY ')).length, 1);
  const after = listener.lines.filter((l) => l.startsWith('MENTION ')).map((l) => parse(l)[1].id).slice(-2);
  assert.deepEqual(after, [missed.id, live.id]);
});

test('listen: external 계정이 아니면 LISTENER-FATAL로 끝난다', async (t) => {
  const { dir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  const result = await runCli(['listen', '--server', app.base, '--as', 'pm']).exited;
  assert.equal(result.code, 1);
  assert.deepEqual(parse(result.out.trim()), ['LISTENER-FATAL', { reason: 'external AI 계정이 아니다: pm' }]);
});

test('첨부: post --file(여러 번)은 올린 뒤 글에 붙이고, read는 files 줄, wait MENTION은 files(path·url)', async (t) => {
  const { dir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  const a = join(dir, '메모.txt');
  const b = join(dir, 'pic.png');
  writeFileSync(a, '메모 내용');
  writeFileSync(b, 'png');

  const posted = await runCli(['post', '--server', app.base, '--as', 'ext', '--channel', 'general', '--file', a, '--file', b, '본문']).exited;
  assert.equal(posted.code, 0, posted.err);
  const m = app.store.get(Number(posted.out.trim()));
  assert.deepEqual([m.text, m.files.map((f) => [f.name, f.size])], ['본문', [['메모.txt', Buffer.byteLength('메모 내용')], ['pic.png', 3]]]);
  assert.equal(readFileSync(join(dir, 'files', m.files[0].id, '메모.txt'), 'utf8'), '메모 내용');

  const onlyFile = await runCli(['post', '--server', app.base, '--as', 'ext', '--channel', 'general', '--file', a], { stdin: '' }).exited;
  assert.equal(onlyFile.code, 0, onlyFile.err);
  assert.equal(app.store.get(Number(onlyFile.out.trim())).text, '');
  const count = app.store.messages.length;
  const missing = await runCli(['post', '--server', app.base, '--as', 'ext', '--channel', 'general', '--file', join(dir, 'none.txt'), 'x']).exited;
  assert.equal(missing.code, 1);
  assert.equal(app.store.messages.length, count);

  const expected = (f) => ({ ...f, path: join(dir, 'files', f.id, f.name), url: `${app.base}/api/files/${f.id}` });
  const read = await runCli(['read', '--server', app.base, '--as', 'ext', '--channel', 'general']).exited;
  assert.ok(read.out.includes(`: 본문\n  files: ${JSON.stringify(m.files.map(expected))}\n`), read.out);

  const waiting = runCli(['wait', '--server', app.base, '--as', 'ext', '--timeout', '10']);
  await new Promise((resolve) => setTimeout(resolve, 500));
  const root = (await api(app, 'POST', '/api/human/messages', { author: 'me', channel: 'general', text: '@ext 봐', files: [m.files[1].id] }, { key: app.key })).json;
  const got = await waiting.exited;
  assert.equal(got.code, 0, got.err);
  assert.deepEqual(parse(got.out.trim())[1].files, [expected(app.store.get(root.id).files[0])]);
});
