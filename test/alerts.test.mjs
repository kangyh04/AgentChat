// AI가 모두 멈춘 때를 가려내는 계산(public/alerts.js). 소리는 브라우저에서만 난다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { QUIET_MS, stopWatcher } from '../public/alerts.js';

function setup(ctx) {
  ctx.mock.timers.enable({ apis: ['setTimeout'] });
  const onStop = ctx.mock.fn();
  return { watch: stopWatcher(onStop), tick: (ms) => ctx.mock.timers.tick(ms), count: () => onStop.mock.callCount() };
}

test('stopWatcher: 모두 멈추고 5초 뒤 한 번만 부른다(4.9초에는 아니다)', (ctx) => {
  const { watch, tick, count } = setup(ctx);
  assert.equal(QUIET_MS, 5000);
  watch(['running', 'idle']);
  tick(QUIET_MS);
  assert.equal(count(), 0); // 도는 동안에는 부르지 않는다
  watch(['idle', 'idle']);
  tick(4900);
  assert.equal(count(), 0);
  tick(100);
  assert.equal(count(), 1);
  watch(['idle', 'off']);
  tick(QUIET_MS * 2);
  assert.equal(count(), 1);
});

test('stopWatcher: 5초 안에 다시 돌면 취소하고, 그 뒤 멈추면 5초 뒤 한 번 부른다', (ctx) => {
  const { watch, tick, count } = setup(ctx);
  watch(['running']);
  watch(['idle']);
  tick(4900);
  watch(['running']);
  tick(QUIET_MS * 2);
  assert.equal(count(), 0);
  watch(['idle']);
  tick(4900);
  assert.equal(count(), 0);
  tick(100);
  assert.equal(count(), 1);
});

test('stopWatcher: 하나라도 돌거나 대기열에 있으면 멈춘 것이 아니다', (ctx) => {
  const { watch, tick, count } = setup(ctx);
  watch(['running', 'queued']);
  watch(['idle', 'queued']);
  tick(QUIET_MS * 2);
  assert.equal(count(), 0);
  watch(['idle', 'idle']);
  tick(QUIET_MS);
  assert.equal(count(), 1);
});

test('stopWatcher: 도는 것을 한 번도 못 봤으면 부르지 않는다', (ctx) => {
  const { watch, tick, count } = setup(ctx);
  watch([]);
  watch(['idle', 'off']);
  tick(QUIET_MS * 2);
  assert.equal(count(), 0);
});

test('stopWatcher: 기다리는 동안 off·idle 갱신이 더 와도 처음 멈춘 때부터 센다', (ctx) => {
  const { watch, tick, count } = setup(ctx);
  watch(['running', 'idle']);
  watch(['idle', 'idle']);
  tick(3000);
  watch(['off', 'idle']);
  tick(1900);
  watch(['idle', 'idle']);
  assert.equal(count(), 0);
  tick(100);
  assert.equal(count(), 1);
  tick(QUIET_MS * 2);
  assert.equal(count(), 1);
});
