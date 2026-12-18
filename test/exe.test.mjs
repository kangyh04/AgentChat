// 실행 파일 진입점 로직(SEA 없이): 기본 데이터 폴더, 첫 실행 설정 복사, 기존 설정 보존, --no-open.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { ensureConfig, exeOptions, runExe } from '../src/exe.mjs';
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

async function run(args) {
  const dataDir = join(mkdtempSync(join(tmpdir(), 'agentchat-exe-')), 'data');
  const logs = [];
  const opened = [];
  const app = await runExe({
    args: ['--data', dataDir, ...args],
    execPath: process.execPath,
    exampleConfig: EXAMPLE,
    readStatic: readPublicFile,
    openUrl: (url) => opened.push(url),
    log: (line) => logs.push(line),
  });
  return { app, logs, opened, dataDir };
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
