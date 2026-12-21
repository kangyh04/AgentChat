// 폴더 선택 API: 가짜 pickFolder 함수로 경로·취소·실패·동시 요청·시작 폴더 전달을 본다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { api, makeDataDir, start, waitFor } from '../testkit/helpers.mjs';

const pick = (app, body, key = app.key) => api(app, 'POST', '/api/pick-folder', body, { key });

// fake.mode: ok(고른 폴더) / cancel(null) / fail(던진다) / wait(fake.release()가 불릴 때까지 기다린 뒤 ok)
async function setup(t) {
  const { dir, workdir } = makeDataDir();
  const chosen = join(dir, '고른 폴더');
  mkdirSync(chosen);
  const fake = { mode: 'ok', calls: [], release: null };
  const app = await start(dir, {
    pickFolder: async (initial) => {
      fake.calls.push(initial);
      if (fake.mode === 'fail') throw new Error('창을 띄우지 못함');
      if (fake.mode === 'wait') {
        await new Promise((resolve) => {
          fake.release = resolve;
        });
      }
      return fake.mode === 'cancel' ? null : chosen;
    },
  });
  t.after(() => app.close());
  return { app, dir, workdir, chosen, fake };
}

test('pick-folder: 고른 경로(한글)를 돌려주고, 시작 폴더는 있는 폴더일 때만 넘긴다', async (t) => {
  const { app, dir, workdir, chosen, fake } = await setup(t);
  for (const body of [{ initial: workdir }, { initial: join(dir, '없는 폴더') }, { initial: 'relative' }, { initial: '' }, {}]) {
    const res = await pick(app, body);
    assert.equal(res.status, 200, JSON.stringify(body));
    assert.deepEqual(res.json, { path: chosen });
  }
  assert.deepEqual(fake.calls, [workdir, undefined, undefined, undefined, undefined]);
});

test('pick-folder: 취소면 path null', async (t) => {
  const { app, fake } = await setup(t);
  fake.mode = 'cancel';
  const res = await pick(app, {});
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, { path: null });
});

test('pick-folder: 키 없음 403, initial이 문자열이 아니면 400, 창 실패는 오류 응답', async (t) => {
  const { app, fake } = await setup(t);
  assert.equal((await pick(app, {}, null)).status, 403);
  assert.equal((await pick(app, { initial: 3 })).status, 400);
  assert.deepEqual(fake.calls, []);
  fake.mode = 'fail';
  const res = await pick(app, {});
  assert.equal(res.status, 500);
  assert.match(res.json.error, /창을 띄우지 못함/);
  // 실패한 뒤에도 다시 띄울 수 있다.
  fake.mode = 'cancel';
  assert.equal((await pick(app, {})).status, 200);
});

test('pick-folder: 창이 떠 있는 동안 다른 요청은 409, 닫힌 뒤에는 다시 된다', async (t) => {
  const { app, chosen, fake } = await setup(t);
  fake.mode = 'wait';
  const first = pick(app, {});
  await waitFor(() => fake.calls.length === 1, { what: '가짜 창 시작' });
  const second = await pick(app, {});
  assert.equal(second.status, 409);
  fake.release();
  assert.deepEqual((await first).json, { path: chosen });
  fake.mode = 'cancel';
  assert.equal((await pick(app, {})).status, 200);
  assert.equal(fake.calls.length, 2);
});
