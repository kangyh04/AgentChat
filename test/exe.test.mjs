// 실행 파일 진입점 로직(SEA 없이): 기본 데이터 폴더, 첫 실행 설정 복사, 기존 설정 보존, --no-open, 파일 로그,
// 이미 켜져 있을 때, 시작 실패 알림.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { alertLang, childDone, ensureConfig, exeOptions, fileLog, runExe } from '../src/exe.mjs';
import { readPublicFile } from '../src/server.mjs';

const EXAMPLE = `${JSON.stringify({ workspace: 't', port: 0, channels: ['general'], members: { me: { name: '사용자', kind: 'human' } } }, null, 2)}\n`;

test('옵션: 기본 데이터 폴더는 실행 파일 옆 data, --data·--claude-bin·--no-open', () => {
  const execPath = 'C:\\apps\\AgentChat.exe';
  assert.deepEqual(exeOptions([], execPath), { dataDir: 'C:\\apps\\data', claudeBin: 'claude', open: true });
  assert.deepEqual(exeOptions(['--data', 'here', '--claude-bin', 'C:\\bin\\claude.exe', '--no-open'], execPath), {
    dataDir: resolve('here'),
    claudeBin: 'C:\\bin\\claude.exe',
    open: false,
  });
  assert.throws(() => exeOptions(['--port', '1'], execPath), /--port/);
});

test('첫 실행은 config.json을 예시로 만들고, 있으면 건드리지 않는다', () => {
  const dataDir = join(mkdtempSync(join(tmpdir(), 'agentchat-exe-')), 'nested', 'data');
  const path = ensureConfig(dataDir, EXAMPLE);
  assert.equal(path, join(dataDir, 'config.json'));
  assert.equal(readFileSync(path, 'utf8'), EXAMPLE);
  writeFileSync(path, '{"edited":true}\n');
  assert.equal(ensureConfig(dataDir, EXAMPLE), null);
  assert.equal(readFileSync(path, 'utf8'), '{"edited":true}\n');
});

// runExe에 넘기는 함수들을 가짜로 바꿔 부른 내용을 모은다.
function harness(dataDir = join(mkdtempSync(join(tmpdir(), 'agentchat-exe-')), 'data'), lang = 'ko') {
  const h = { dataDir, logs: [], opened: [], alerts: [], exits: [] };
  h.go = (args) => runExe({
    args: ['--data', dataDir, ...args],
    execPath: process.execPath,
    exampleConfig: EXAMPLE,
    readStatic: readPublicFile,
    openUrl: (url) => h.opened.push(url),
    alert: async (text) => h.alerts.push(text),
    lang,
    logTo: () => (line) => h.logs.push(line),
    exit: (reason) => h.exits.push(reason),
  });
  return h;
}

async function run(args) {
  const h = harness();
  return { app: await h.go(args), ...h };
}

test('--no-open이면 브라우저를 열지 않고 접속 주소만 찍는다', async (t) => {
  const { app, logs, opened, dataDir } = await run(['--no-open']);
  t.after(() => app.close());
  assert.deepEqual(opened, []);
  assert.ok(logs[0].includes(join(dataDir, 'config.json')), logs[0]);
  assert.ok(logs.includes(`AgentChat 접속 주소: ${app.url}`), logs.join('\n'));
  assert.match(app.url, /^http:\/\/127\.0\.0\.1:\d+\/#key=[0-9a-f]+$/);
  const res = await fetch(app.url.split('#')[0]);
  assert.equal(res.status, 200);
});

test('기본은 접속 주소(#key= 포함)로 브라우저를 연다', async (t) => {
  const { app, opened } = await run([]);
  t.after(() => app.close());
  assert.deepEqual(opened, [app.url]);
});

test('fileLog: <data>/logs/server.log에 시각을 붙여 한 줄씩 덧붙인다', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agentchat-exe-'));
  const log = fileLog(dir);
  log('첫 줄 %d', 1);
  log('둘째');
  const lines = readFileSync(join(dir, 'logs', 'server.log'), 'utf8').split('\n');
  assert.match(lines[0], /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z 첫 줄 1$/);
  assert.match(lines[1], /Z 둘째$/);
  assert.equal(lines[2], '');
});

test('이미 켜져 있으면(설정 포트에 같은 workspace) 그 키 주소를 열고(--no-open이면 열지 않고) 서버를 새로 열지 않는다', async (t) => {
  const first = await run(['--no-open']);
  t.after(() => first.app.close());
  const configPath = join(first.dataDir, 'config.json');
  writeFileSync(configPath, JSON.stringify({ ...JSON.parse(readFileSync(configPath, 'utf8')), port: first.app.port }));
  const again = harness(first.dataDir);
  assert.equal(await again.go([]), null);
  assert.deepEqual(again.opened, [first.app.url]);
  assert.deepEqual(again.alerts, []);
  assert.equal(again.logs.at(-1), `이미 켜져 있다: ${first.app.url}`);
  const quiet = harness(first.dataDir);
  assert.equal(await quiet.go(['--no-open']), null);
  assert.deepEqual(quiet.opened, []);

  // 브라우저 열기(openUrl의 Promise)가 끝나기 전에는 runExe가 끝나지 않는다(곧 process.exit하므로).
  const slow = harness(first.dataDir);
  let release;
  let finished = false;
  const pending = runExe({
    args: ['--data', first.dataDir],
    execPath: process.execPath,
    exampleConfig: EXAMPLE,
    readStatic: readPublicFile,
    openUrl: (url) => {
      slow.opened.push(url);
      return new Promise((resolve) => {
        release = resolve;
      });
    },
    alert: async (text) => slow.alerts.push(text),
    lang: 'ko',
    logTo: () => (line) => slow.logs.push(line),
    exit: () => {},
  }).then((app) => {
    finished = true;
    return app;
  });
  while (!release) await new Promise((resolve) => setTimeout(resolve, 10));
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(finished, false, '브라우저 열기가 끝나기 전에 끝났다');
  release();
  assert.equal(await pending, null);
  assert.deepEqual(slow.opened, [first.app.url]);
});

test('childDone: 자식이 끝나거나 띄우지 못하면 풀리고, 제한 시간이 지나면 onTimeout을 부르고 푼다', async () => {
  let timeouts = 0;
  const onTimeout = () => {
    timeouts += 1;
  };
  await childDone(spawn(process.execPath, ['-e', ''], { stdio: 'ignore' }), 5000, onTimeout);
  await childDone(spawn('agentchat-no-such-program', [], { stdio: 'ignore' }), 5000, onTimeout);
  assert.equal(timeouts, 0);
  const hang = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10000)'], { stdio: 'ignore' });
  const began = Date.now();
  await childDone(hang, 200, onTimeout);
  hang.kill();
  assert.equal(timeouts, 1);
  const took = Date.now() - began;
  assert.ok(took >= 190 && took < 5000, `${took}ms`);
});

test('설정 포트를 다른 프로그램(다른 workspace 포함)이 쓰거나 설정이 틀리면 로그에 쓰고 알림 창을 띄운 뒤 실패한다', async (t) => {
  let reply = (res) => res.writeHead(404).end('not agentchat');
  const other = http.createServer((req, res) => reply(res));
  other.listen(0, '127.0.0.1');
  await once(other, 'listening');
  t.after(() => other.close());
  const port = other.address().port;
  for (const answer of [reply, (res) => res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"workspace":"다른 곳"}')]) {
    reply = answer;
    const h = harness();
    mkdirSync(h.dataDir, { recursive: true });
    writeFileSync(join(h.dataDir, 'config.json'), EXAMPLE.replace('"port": 0', `"port": ${port}`));
    await assert.rejects(h.go([]), /다른 프로그램이 쓰고 있다/);
    assert.deepEqual(h.alerts, [`AgentChat을 시작하지 못했다.\n\n포트 ${port}을 다른 프로그램이 쓰고 있다. ${join(h.dataDir, 'config.json')}의 port를 바꾼다.`]);
    assert.equal(h.logs.at(-1), `시작하지 못했다: 포트 ${port}을 다른 프로그램이 쓰고 있다. ${join(h.dataDir, 'config.json')}의 port를 바꾼다.`);
    assert.deepEqual(h.opened, []);
  }

  const bad = harness();
  mkdirSync(bad.dataDir, { recursive: true });
  writeFileSync(join(bad.dataDir, 'config.json'), '{"workspace": ""}\n');
  await assert.rejects(bad.go([]));
  assert.equal(bad.alerts.length, 1);
  assert.match(bad.logs.at(-1), /^시작하지 못했다: /);
});

test('알림 창 언어: OS 로캘이 ko·ja면 그 언어, 그 밖에는 en', () => {
  for (const [locale, lang] of [['ko-KR', 'ko'], ['ko', 'ko'], ['ja-JP', 'ja'], ['en-US', 'en'], ['en-GB', 'en'], ['fr-FR', 'en'], ['zh-CN', 'en'], ['kok-IN', 'en']]) {
    assert.equal(alertLang(locale), lang, locale);
  }
});

test('시작 실패 알림은 그 언어로, 코드가 있는 오류도 그 언어로 쓰고 로그는 한국어로 둔다', async (t) => {
  const other = http.createServer((req, res) => res.writeHead(404).end('not agentchat'));
  other.listen(0, '127.0.0.1');
  await once(other, 'listening');
  t.after(() => other.close());
  const port = other.address().port;
  const h = harness(undefined, 'en');
  mkdirSync(h.dataDir, { recursive: true });
  const path = join(h.dataDir, 'config.json');
  writeFileSync(path, EXAMPLE.replace('"port": 0', `"port": ${port}`));
  await assert.rejects(h.go([]), { code: 'portInUse' });
  assert.deepEqual(h.alerts, [`AgentChat couldn’t start.\n\nAnother program is using port ${port}. Change port in ${path}.`]);
  assert.equal(h.logs.at(-1), `시작하지 못했다: 포트 ${port}을 다른 프로그램이 쓰고 있다. ${path}의 port를 바꾼다.`);

  // 코드가 없는 오류(알 수 없는 옵션)는 원문 그대로 붙인다.
  const ja = harness(undefined, 'ja');
  const err = await ja.go(['--port', '1']).catch((e) => e);
  assert.deepEqual(ja.alerts, [`AgentChat を起動できませんでした。\n\n${err.message}`]);
});
