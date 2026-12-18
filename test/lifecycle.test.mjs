// 자동 종료(실행 파일의 autoExit): 웹 화면 SSE만 세고, 유예·종료 대기·취소·시작 대기를 줄인 시간으로 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { api, claudeCalls, makeDataDir, openStream, say, start, waitFor } from '../testkit/helpers.mjs';

const GRACE_MS = 200;
const enable = (app, id) => api(app, 'POST', `/api/members/${id}/enable`, {}, { key: app.key });
const web = (app) => openStream(app, '?client=web');
const byAuthor = (app, author) => app.store.messages.filter((m) => m.author === author);

async function startAuto({ graceMs = GRACE_MS, startupMs = 60000 } = {}) {
  const { dir } = makeDataDir();
  const logs = [];
  const exits = [];
  const app = await start(dir, { autoExit: { graceMs, startupMs, log: (line) => logs.push(line), onExit: (reason) => exits.push(reason) } });
  return { app, logs, exits };
}

test('화면이 끊긴 뒤 유예 안에 다시 붙으면 유지, 유예가 지나면 끈다', async (t) => {
  const { app, logs, exits } = await startAuto();
  t.after(() => app.close());
  let s = web(app);
  await s.ready;
  s.close();
  await sleep(GRACE_MS / 2);
  s = web(app);
  await s.ready;
  await sleep(GRACE_MS * 2);
  assert.deepEqual(exits, []);

  s.close();
  await waitFor(() => exits.length === 1, { what: '종료' });
  assert.equal(exits[0], `화면 연결이 모두 끊기고 ${GRACE_MS / 1000}초가 지났다`);
  assert.ok(logs.includes(`종료: ${exits[0]}`), logs.join('\n'));
  await assert.rejects(fetch(`${app.base}/api/config`));
});

test('유예가 지나면 새 실행은 멈추고(대기열은 남김), 실행 중인 AI가 답을 올린 뒤 끈다', async (t) => {
  const { app, logs, exits } = await startAuto();
  t.after(() => app.close());
  await enable(app, 'pm');
  const s = web(app);
  await s.ready;
  await say(app, '@pm 느리게 MODE=slow');
  await waitFor(() => app.runners.state('pm').state === 'running', { what: 'pm 실행' });
  s.close();
  await waitFor(() => logs.some((l) => l.startsWith('종료 대기:')), { what: '종료 대기' });
  assert.match(logs.find((l) => l.startsWith('종료 대기:')), /실행 중인 AI 1개/);
  await say(app, '@pm 대기 중에 온 멘션 MODE=ok');
  assert.deepEqual(exits, []);

  await waitFor(() => exits.length === 1, { what: '종료' });
  assert.deepEqual(byAuthor(app, 'pm').map((m) => m.text), ['느린 답']);
  assert.equal(claudeCalls().filter((c) => c.phase === 'start').length, 1);
  assert.equal(app.runners.state('pm').queue, 1);
});

test('종료 대기 중 화면이 다시 붙으면 취소하고 멈췄던 실행을 이어 간다', async (t) => {
  const { app, logs, exits } = await startAuto();
  t.after(() => app.close());
  await enable(app, 'pm');
  const s = web(app);
  await s.ready;
  await say(app, '@pm 느리게 MODE=slow');
  await waitFor(() => app.runners.state('pm').state === 'running', { what: 'pm 실행' });
  s.close();
  await waitFor(() => logs.some((l) => l.startsWith('종료 대기:')), { what: '종료 대기' });
  await say(app, '@pm 대기 중에 온 멘션 MODE=ok');

  const again = web(app);
  t.after(() => again.close());
  await again.ready;
  await waitFor(() => logs.includes('화면이 다시 붙어 종료 대기를 취소했다'), { what: '취소' });
  await waitFor(() => byAuthor(app, 'pm').length === 2, { what: '멈췄던 실행' });
  await sleep(GRACE_MS * 2);
  assert.deepEqual(exits, []);
});

test('켜고 화면이 한 번도 붙지 않으면 끈다. CLI listen 같은 client=web 없는 연결은 세지 않는다', async (t) => {
  const { app, exits } = await startAuto({ startupMs: 300 });
  t.after(() => app.close());
  const cli = openStream(app);
  t.after(() => cli.close());
  await cli.ready;
  await waitFor(() => exits.length === 1, { what: '종료' });
  assert.equal(exits[0], '켜고 0.3초 안에 화면이 붙지 않았다');
});

test('autoExit가 없으면(node src/server.mjs) 화면이 없어도 끄지 않는다', async (t) => {
  const { dir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  const s = web(app);
  await s.ready;
  s.close();
  await sleep(GRACE_MS);
  assert.equal((await api(app, 'GET', '/api/config')).status, 200);
});
