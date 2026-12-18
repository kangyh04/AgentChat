// 폴더 선택 API: 가짜 명령(testkit/fake-picker.mjs)으로 경로·취소·실패·동시 요청·시작 폴더 전달을 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { api, makeDataDir, start, waitFor } from '../testkit/helpers.mjs';

const pick = (app, body, key = app.key) => api(app, 'POST', '/api/pick-folder', body, { key });
const pickCalls = () => (existsSync(process.env.FAKE_PICK_LOG) ? readFileSync(process.env.FAKE_PICK_LOG, 'utf8').trim().split('\n').map((l) => JSON.parse(l)) : []);

async function setup(t) {
  const { dir, workdir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  const chosen = join(dir, '고른 폴더');
  mkdirSync(chosen);
  process.env.FAKE_PICK_PATH = chosen;
  return { app, dir, workdir, chosen };
}

test('pick-folder: 고른 경로(한글)를 돌려주고, 시작 폴더는 있는 폴더일 때만 넘긴다', async (t) => {
  const { app, dir, workdir, chosen } = await setup(t);
  process.env.FAKE_PICK = 'ok';
  for (const body of [{ initial: workdir }, { initial: join(dir, '없는 폴더') }, { initial: 'relative' }, { initial: '' }, {}]) {
    const res = await pick(app, body);
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.deepEqual(res.json, { path: chosen });
  }
  assert.deepEqual(pickCalls().map((c) => c.initial), [workdir, '', '', '', '']);
});

test('pick-folder: 취소면 path null', async (t) => {
  const { app } = await setup(t);
  process.env.FAKE_PICK = 'cancel';
  const res = await pick(app, {});
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, { path: null });
});

test('pick-folder: 키 없음 403, initial이 문자열이 아니면 400, 명령 실패는 오류 응답', async (t) => {
  const { app } = await setup(t);
  process.env.FAKE_PICK = 'ok';
  assert.equal((await pick(app, {}, null)).status, 403);
  assert.equal((await pick(app, { initial: 3 })).status, 400);
  assert.deepEqual(pickCalls(), []);
  process.env.FAKE_PICK = 'fail';
  const res = await pick(app, {});
  assert.equal(res.status, 500);
  assert.match(res.json.error, /종료 코드 3.*창을 띄우지 못함/);
  // 실패한 뒤에도 다시 띄울 수 있다.
  process.env.FAKE_PICK = 'cancel';
  assert.equal((await pick(app, {})).status, 200);
});

test('pick-folder: 창이 떠 있는 동안 다른 요청은 409, 닫힌 뒤에는 다시 된다', async (t) => {
  const { app, chosen } = await setup(t);
  process.env.FAKE_PICK = 'wait';
  const first = pick(app, {});
  await waitFor(() => pickCalls().length === 1, { what: '가짜 창 시작' });
  const second = await pick(app, {});
  assert.equal(second.status, 409);
  writeFileSync(process.env.FAKE_PICK_RELEASE, '');
  assert.deepEqual((await first).json, { path: chosen });
  process.env.FAKE_PICK = 'cancel';
  assert.equal((await pick(app, {})).status, 200);
  assert.equal(pickCalls().length, 2);
});
