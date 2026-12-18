// 허용 도구: 화면의 나누기·프리셋·체크박스 왕복·요약 표시(public/tools.js), 서버 검사 문구, Ollama 모델 목록.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { MESSAGES } from '../public/i18n.js';
import { PRESETS, TOOL_BOXES, capability, formToTools, presetOf, splitTools, toolsToForm } from '../public/tools.js';
import { api, makeDataDir, raw, start } from '../testkit/helpers.mjs';

const sorted = (a) => [...a].sort();
const roundTrip = (tools) => {
  const { boxes, advanced } = toolsToForm(tools);
  return formToTools(boxes, advanced);
};

test('splitTools: 공백·쉼표·줄바꿈으로 나누고 괄호 안은 나누지 않는다', () => {
  assert.deepEqual(splitTools('Read Glob Grep Skill'), ['Read', 'Glob', 'Grep', 'Skill']);
  assert.deepEqual(splitTools(' Read,Glob ,\n\tGrep\r\n'), ['Read', 'Glob', 'Grep']);
  assert.deepEqual(splitTools('Bash(git status:*) Read'), ['Bash(git status:*)', 'Read']);
  assert.deepEqual(splitTools('Bash(a, b)\nBash(echo (x) y),mcp__comfy-mcp'), ['Bash(a, b)', 'Bash(echo (x) y)', 'mcp__comfy-mcp']);
  assert.deepEqual(splitTools('  \n, '), []);
  // 닫히지 않은 괄호는 끝까지 한 항목이 되어 서버가 그 항목을 틀렸다고 보인다.
  assert.deepEqual(splitTools('Read Bash(git status Grep'), ['Read', 'Bash(git status Grep']);
});

test('allowedTools 오류: 비면 배열 문구, 틀리면 틀린 첫 항목을 따옴표로 보인다', async (t) => {
  const { dir, workdir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  const put = (allowedTools) => api(app, 'PUT', '/api/members/art', { name: '아트', kind: 'ai', runner: 'claude', cwd: workdir, allowedTools }, { key: app.key });

  let res = await put([]);
  assert.equal(res.status, 400);
  assert.equal(res.json.error, 'members.art.allowedTools: 비지 않은 배열이어야 한다');
  res = await put(['Read', 'Read Glob Grep Skill', 'bad tool']);
  assert.equal(res.status, 400);
  assert.match(res.json.error, /^members\.art\.allowedTools: 형식이 틀린 항목 "Read Glob Grep Skill"\. /);
  res = await put(['Read', 3]);
  assert.match(res.json.error, /형식이 틀린 항목 3\. /);
  assert.equal((await put(splitTools('Read Glob Grep Skill Bash(git status:*)'))).status, 200);
});

test('프리셋: 배열이 프리셋과 같으면(순서 무관) 그 이름, 하나라도 다르면 custom, 왕복하면 그대로', () => {
  assert.deepEqual(PRESETS.read, ['Read', 'Glob', 'Grep', 'Skill']);
  assert.deepEqual(PRESETS.docs, ['Read', 'Glob', 'Grep', 'Skill', 'Write', 'Edit']);
  assert.deepEqual(PRESETS.code, ['Read', 'Glob', 'Grep', 'Skill', 'Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)']);
  assert.deepEqual(PRESETS.web, ['Read', 'Glob', 'Grep', 'Skill', 'WebFetch', 'WebSearch']);
  for (const [name, tools] of Object.entries(PRESETS)) {
    assert.equal(presetOf(tools), name);
    assert.equal(presetOf([...tools].reverse()), name);
    assert.deepEqual(toolsToForm(tools).advanced, [], name); // 프리셋은 체크박스만으로 나타난다
    assert.deepEqual(roundTrip(tools), tools, name);
  }
  assert.equal(presetOf([...PRESETS.read, 'Write']), 'custom');
  assert.equal(presetOf(['Read', 'Glob', 'Grep']), 'custom');
  assert.equal(presetOf(['Read', 'Read', 'Glob', 'Grep']), 'custom');
  assert.equal(presetOf([]), 'custom');
});

test('체크박스 왕복: git 상태 보기는 세 항목이 다 있을 때만 체크, 나머지는 고급 칸으로 잃지 않는다', () => {
  assert.deepEqual(toolsToForm(['Read', 'Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)']), { boxes: ['Read', 'git'], advanced: [] });
  const old = ['Bash(git status:*)', 'Read', 'Bash(git log:*)', 'mcp__comfy-mcp', 'Bash', 'Bash(npm test:*)', 'Agent', 'NotebookEdit'];
  const form = toolsToForm(old);
  assert.deepEqual(form, { boxes: ['Read', 'Agent'], advanced: ['Bash(git status:*)', 'Bash(git log:*)', 'mcp__comfy-mcp', 'Bash', 'Bash(npm test:*)', 'NotebookEdit'] });
  assert.deepEqual(sorted(roundTrip(old)), sorted(old));
  // 고급 칸에 체크박스 항목을 적어도 한 번만 들어간다
  assert.deepEqual(formToTools(['Read'], ['Read', 'Glob']), ['Read', 'Glob']);
  // 같은 항목이 두 번 있던 배열은 한 번으로 줄어든다(뜻은 같다)
  assert.deepEqual(roundTrip(['Read', 'Read', 'Glob']), ['Read', 'Glob']);
  // 아무것도 고르지 않으면 빈 배열 → 화면이 저장 전에 막고, 서버도 400(위 시험)
  assert.deepEqual(formToTools([], splitTools('  ')), []);
});

test('요약 표시: 명령 실행 > 파일 수정 > 읽기만, 웹·전역 설정 덧붙임, ollama는 도구 없음, external은 없음', () => {
  const claude = (allowedTools, extra = {}) => capability({ runner: 'claude', allowedTools, ...extra });
  assert.deepEqual(claude(PRESETS.read), { level: 'read', extras: [] });
  assert.deepEqual(claude(PRESETS.docs), { level: 'write', extras: [] });
  assert.deepEqual(claude([...PRESETS.docs, 'Bash(git log:*)']), { level: 'run', extras: [] });
  assert.deepEqual(claude(['Bash']), { level: 'run', extras: [] });
  assert.deepEqual(claude(['Read', 'NotebookEdit']), { level: 'write', extras: [] });
  assert.deepEqual(claude(['mcp__comfy-mcp']), { level: 'read', extras: [] });
  assert.deepEqual(claude(['Read', 'WebSearch'], { useUserSettings: true }), { level: 'read', extras: ['web', 'global'] });
  assert.deepEqual(claude(['Read', 'WebFetch'], { useUserSettings: false }), { level: 'read', extras: ['web'] });
  assert.deepEqual(capability({ runner: 'ollama', model: 'm' }), { level: 'none', extras: [] });
  assert.equal(capability({ runner: 'external' }), null);
});

test('문구: 체크박스·프리셋·요약 표시가 쓰는 키가 사전에 있다', () => {
  const keys = [
    ...TOOL_BOXES.flatMap((b) => [`tool.${b.key}`, `tool.${b.key}.desc`, `toolGroup.${b.group}`]),
    ...[...Object.keys(PRESETS), 'custom'].map((p) => `preset.${p}`),
    ...['run', 'write', 'read', 'none', 'web', 'global'].map((c) => `cap.${c}`),
  ];
  for (const key of keys) assert.ok(Object.hasOwn(MESSAGES.ko, key), key);
});

test('GET /api/ollama-models: 가짜 /api/tags의 모델 이름, 사람 키 없음 403, 잘못된 URL 400, 연결 실패·잘못된 응답·3초 무응답 502', { timeout: 20000 }, async (t) => {
  let body = { models: [{ name: 'qwen3:8b', model: 'qwen3:8b', size: 1 }, { name: 'gemma3:4b', model: 'gemma3:4b', size: 2 }] };
  const paths = [];
  const fake = http.createServer((req, res) => {
    paths.push(req.url);
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(typeof body === 'string' ? body : JSON.stringify(body));
  });
  fake.listen(0, '127.0.0.1');
  await once(fake, 'listening');
  const { dir } = makeDataDir();
  const app = await start(dir);
  t.after(() => {
    app.close();
    fake.close();
  });
  const base = `http://127.0.0.1:${fake.address().port}`;
  const get = (url, key = app.key) => api(app, 'GET', `/api/ollama-models${url === undefined ? '' : `?url=${encodeURIComponent(url)}`}`, undefined, { key });

  let res = await get(`${base}/`);
  assert.equal(res.status, 200);
  assert.deepEqual(res.json, { models: ['qwen3:8b', 'gemma3:4b'] });
  assert.deepEqual(paths, ['/api/tags']);

  assert.equal((await get(base, null)).status, 403);
  assert.equal((await get(base, null)).json.code, 'humanKey');
  for (const bad of [undefined, '', 'not a url', 'ftp://127.0.0.1/', 'file:///C:/x']) {
    res = await get(bad);
    assert.equal(res.status, 400, String(bad));
    assert.equal(res.json.code, 'ollamaUrlBad');
  }
  for (const wrong of ['JSON 아님', { models: 'x' }, { models: [{ model: 'no name' }] }, {}]) {
    body = wrong;
    res = await get(base);
    assert.equal(res.status, 502, JSON.stringify(wrong));
    assert.equal(res.json.code, 'ollamaBadResponse');
  }
  const closed = http.createServer();
  closed.listen(0, '127.0.0.1');
  await once(closed, 'listening');
  const port = closed.address().port;
  closed.close();
  await once(closed, 'close');
  res = await get(`http://127.0.0.1:${port}`);
  assert.equal(res.status, 502);
  assert.equal(res.json.code, 'ollamaUnreachable');
  assert.equal(res.json.params.url, `http://127.0.0.1:${port}`);
  assert.match(res.json.error, /^Ollama에 연결하지 못했다\(http:\/\/127\.0\.0\.1:\d+\): ECONNREFUSED$/);

  const hang = http.createServer(() => {});
  hang.listen(0, '127.0.0.1');
  await once(hang, 'listening');
  t.after(() => hang.close());
  const began = Date.now();
  res = await get(`http://127.0.0.1:${hang.address().port}`);
  const took = Date.now() - began;
  assert.equal(res.status, 502);
  assert.equal(res.json.code, 'ollamaUnreachable');
  assert.ok(took >= 2900 && took < 6000, `${took}ms`);
  hang.closeAllConnections();
});
