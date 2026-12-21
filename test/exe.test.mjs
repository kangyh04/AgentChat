// 앱 시작 로직(src/exe.mjs, Electron 없이): 옵션·기본 데이터 폴더, 첫 실행 설정 복사, 기존 설정 보존, 파일 로그,
// 포트 사용 중, 시작 실패 알림.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { alertLang, ensureConfig, exeOptions, fileLog, runExe } from '../src/exe.mjs';

const EXAMPLE = `${JSON.stringify({ workspace: 't', port: 0, channels: ['general'], members: { me: { name: '사용자', kind: 'human' } } }, null, 2)}\n`;

test('옵션: 기본 데이터 폴더, --data·--claude-bin, 모르는 옵션(Electron·Chromium 플래그)은 무시, 값 없는 옵션은 오류', () => {
  const defaultDataDir = 'C:\\Users\\u\\AppData\\Roaming\\AgentChat\\data';
  assert.deepEqual(exeOptions([], defaultDataDir), { dataDir: defaultDataDir, claudeBin: 'claude' });
  assert.deepEqual(exeOptions(['--inspect=9229', '--data', 'here', '--claude-bin', 'C:\\bin\\claude.exe'], defaultDataDir), {
    dataDir: resolve('here'),
    claudeBin: 'C:\\bin\\claude.exe',
  });
  assert.throws(() => exeOptions(['--data'], defaultDataDir), /--data에 값이 없다/);
  assert.throws(() => exeOptions(['--claude-bin'], defaultDataDir), /--claude-bin에 값이 없다/);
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
  const h = { dataDir, logs: [], alerts: [] };
  h.go = (args) => runExe({
    args: ['--data', dataDir, ...args],
    defaultDataDir: join(dataDir, '쓰지 않음'),
    exampleConfig: EXAMPLE,
    pickFolder: async () => null,
    alert: async (text) => h.alerts.push(text),
    lang,
    logTo: () => (line) => h.logs.push(line),
  });
  return h;
}

test('설정을 만들고 서버를 연 뒤 접속 주소를 로그에 쓴다', async (t) => {
  const h = harness();
  const app = await h.go([]);
  t.after(() => app.close());
  assert.ok(h.logs[0].includes(join(h.dataDir, 'config.json')), h.logs[0]);
  assert.ok(h.logs.includes(`AgentChat 접속 주소: ${app.url}`), h.logs.join('\n'));
  assert.match(app.url, /^http:\/\/127\.0\.0\.1:\d+\/#key=[0-9a-f]+$/);
  const res = await fetch(app.url.split('#')[0]);
  assert.equal(res.status, 200);
  assert.deepEqual(h.alerts, []);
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

test('설정 포트를 무엇이든(다른 프로그램·다른 workspace·같은 workspace의 AgentChat) 쓰거나 설정이 틀리면 로그에 쓰고 알림 창을 띄운 뒤 실패한다', async (t) => {
  let reply;
  const other = http.createServer((req, res) => reply(res));
  other.listen(0, '127.0.0.1');
  await once(other, 'listening');
  t.after(() => other.close());
  const port = other.address().port;
  const json = (body) => (res) => res.writeHead(200, { 'Content-Type': 'application/json' }).end(body);
  for (const answer of [(res) => res.writeHead(404).end('not agentchat'), json('{"workspace":"다른 곳"}'), json('{"workspace":"t"}')]) {
    reply = answer;
    const h = harness();
    mkdirSync(h.dataDir, { recursive: true });
    writeFileSync(join(h.dataDir, 'config.json'), EXAMPLE.replace('"port": 0', `"port": ${port}`));
    await assert.rejects(h.go([]), /다른 프로그램이 쓰고 있다/);
    assert.deepEqual(h.alerts, [`AgentChat을 시작하지 못했다.\n\n포트 ${port}을 다른 프로그램이 쓰고 있다. ${join(h.dataDir, 'config.json')}의 port를 바꾼다.`]);
    assert.equal(h.logs.at(-1), `시작하지 못했다: 포트 ${port}을 다른 프로그램이 쓰고 있다. ${join(h.dataDir, 'config.json')}의 port를 바꾼다.`);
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

  // 코드가 없는 오류(값 없는 옵션)는 원문 그대로 붙인다.
  const ja = harness(undefined, 'ja');
  const err = await ja.go(['--claude-bin']).catch((e) => e);
  assert.deepEqual(ja.alerts, [`AgentChat を起動できませんでした。\n\n${err.message}`]);
});
