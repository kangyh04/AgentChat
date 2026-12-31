// 켜진 세션을 터미널에서 열기(복사본), 버전 API.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { FAKE_CLAUDE, api, makeDataDir, raw, say, start, waitFor } from '../testkit/helpers.mjs';

test('open-terminal: 켜진 세션은 대기 중이든 실행 중이든 --fork-session으로 복사본을 연다. 세션이 없으면 409', async (t) => {
  const { dir, workdir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  const post = (act) => api(app, 'POST', `/api/members/pm/${act}`, {}, { key: app.key });
  const state = () => app.runners.state('pm');
  await post('enable');
  assert.equal((await post('open-terminal')).json.code, 'terminalNeedsSession');

  await say(app, '@pm 세션 만들기');
  await waitFor(() => state().state === 'idle' && state().sessionId, { what: '첫 실행 끝' });
  const { sessionId } = state();
  assert.equal((await post('open-terminal')).status, 200);
  const out = process.env.FAKE_WT_OUT;
  const args = await waitFor(() => existsSync(out) && readFileSync(out, 'utf8'), { what: '가짜 wt 인자' });
  assert.deepEqual(JSON.parse(args), ['-d', workdir, process.execPath, FAKE_CLAUDE, '--resume', sessionId, '--fork-session']);

  await say(app, '@pm 느리게 MODE=slow');
  await waitFor(() => state().state === 'running', { what: '실행 중' });
  assert.equal((await post('open-terminal')).status, 200);
  await waitFor(() => state().state === 'idle', { what: '끝' });
  assert.deepEqual([state().sessionId, state().lastError], [sessionId, null]);
});

test('GET /api/version은 package.json의 버전을 준다', async (t) => {
  const { dir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  assert.deepEqual((await raw(app, { path: '/api/version' })).json, { version });
});
