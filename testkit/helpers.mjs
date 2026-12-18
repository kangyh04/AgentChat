// 시험 공용: 임시 데이터 폴더, 서버 시작, 원시 HTTP 요청, SSE 수집, 조건 기다리기.
import http from 'node:http';
import { mkdirSync, mkdtempSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPublicFile, startServer } from '../src/server.mjs';
import { writeJson } from '../src/store.mjs';

export const FAKE_CLAUDE = fileURLToPath(new URL('./fake-claude.mjs', import.meta.url));
export const FAKE_WT = fileURLToPath(new URL('./fake-wt.mjs', import.meta.url));
export const FAKE_PICKER = fileURLToPath(new URL('./fake-picker.mjs', import.meta.url));
export const CLI = fileURLToPath(new URL('../src/cli.mjs', import.meta.url));

// pm·ext는 두 채널에 모두 속한다. 소속이 없는 계정은 깨지 않으므로, 멘션을 받을 계정은 channels를 준다.
export function makeDataDir(members = {}, extra = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'agentchat-'));
  const workdir = join(dir, 'work');
  mkdirSync(workdir);
  const config = {
    workspace: 'test',
    port: 0,
    channels: ['general', 'other'],
    members: {
      me: { name: '사용자', kind: 'human' },
      pm: { name: 'PM', kind: 'ai', runner: 'claude', cwd: workdir, allowedTools: ['Read', 'Glob', 'Bash(git log:*)'], channels: ['general', 'other'] },
      ext: { name: '외부', kind: 'ai', runner: 'external', channels: ['general', 'other'] },
      ...members,
    },
    ...extra,
  };
  writeJson(join(dir, 'config.json'), config);
  process.env.FAKE_CLAUDE_LOG = join(dir, 'claude-calls.jsonl');
  process.env.FAKE_WT_OUT = join(dir, 'wt-args.json');
  process.env.FAKE_PICK_LOG = join(dir, 'pick-calls.jsonl');
  process.env.FAKE_PICK_RELEASE = join(dir, 'pick-release');
  return { dir, workdir, config };
}

export async function start(dir, { runTimeoutMs = 60000, autoExit } = {}) {
  const app = await startServer({
    dataDir: dir,
    claudeCommand: [process.execPath, FAKE_CLAUDE],
    wtCommand: [process.execPath, FAKE_WT],
    pickFolderCommand: [process.execPath, FAKE_PICKER],
    runTimeoutMs,
    readStatic: readPublicFile,
    autoExit,
  });
  return Object.assign(app, { base: `http://127.0.0.1:${app.port}` });
}

// fetch는 Host를 바꿀 수 없어 http.request로 보낸다.
export function raw(app, { method = 'GET', path, headers = {}, body }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: app.port, method, path, headers: { Host: `127.0.0.1:${app.port}`, ...headers } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (d) => {
        text += d;
      });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text, json: text && res.headers['content-type']?.startsWith('application/json') ? JSON.parse(text) : null }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

export function api(app, method, path, body, { key } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (key) headers['X-Human-Key'] = key;
  return raw(app, { method, path, headers, body: body === undefined ? undefined : JSON.stringify(body) });
}

// 계정을 채널에 넣는다(PUT으로 만든 계정은 소속이 없어 멘션을 받지 않는다).
export async function joinChannel(app, channel, id) {
  const res = await api(app, 'POST', `/api/channels/${channel}/members`, { id }, { key: app.key });
  if (res.status !== 200) throw new Error(`채널 추가 실패 ${res.status} ${res.text}`);
}

// PUT 본문에는 channels를 넣지 못한다.
export const withoutChannels = ({ channels, ...m }) => m;

export async function say(app, text, { thread, channel = 'general', author = 'me' } = {}) {
  const res = await api(app, 'POST', '/api/human/messages', { author, channel, text, ...(thread ? { thread } : {}) }, { key: app.key });
  if (res.status !== 201) throw new Error(`글쓰기 실패 ${res.status} ${res.text}`);
  return res.json;
}

export async function waitFor(fn, { timeout = 8000, what = '조건' } = {}) {
  const until = Date.now() + timeout;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > until) throw new Error(`${what}을 ${timeout}ms 안에 만족하지 못했다`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

// SSE를 열어 받은 이벤트를 모은다.
export function openStream(app, query = '') {
  const events = [];
  let req;
  const ready = new Promise((resolve, reject) => {
    req = http.get({ host: '127.0.0.1', port: app.port, path: `/api/stream${query}` }, (res) => {
      let buf = '';
      res.setEncoding('utf8');
      res.on('data', (d) => {
        buf += d;
        for (let i = buf.indexOf('\n\n'); i !== -1; i = buf.indexOf('\n\n')) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const event = /^event: (.*)$/m.exec(block)?.[1] ?? 'message';
          const data = /^data: (.*)$/m.exec(block)?.[1];
          events.push({ event, data: data === undefined ? null : JSON.parse(data), raw: block });
        }
      });
      resolve(res);
    });
    req.on('error', reject);
  });
  return { events, ready, close: () => req.destroy() };
}

export function claudeCalls() {
  const path = process.env.FAKE_CLAUDE_LOG;
  if (!existsSync(path)) return [];
  return readFileSync(path, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
}
