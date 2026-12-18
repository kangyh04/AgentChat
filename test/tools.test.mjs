// 허용 도구: 화면의 나누기(public/tools.js)와 서버 검사 문구.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitTools } from '../public/tools.js';
import { api, makeDataDir, start } from '../testkit/helpers.mjs';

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
