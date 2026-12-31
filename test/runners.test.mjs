import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { FAKE_CLAUDE, api, claudeCalls, joinChannel, makeDataDir, say, start, waitFor, withoutChannels } from '../testkit/helpers.mjs';
import { writeJson } from '../src/store.mjs';
import { contextUsage, denialText } from '../src/runners.mjs';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const enable = (app, id) => api(app, 'POST', `/api/members/${id}/enable`, {}, { key: app.key });
const disable = (app, id) => api(app, 'POST', `/api/members/${id}/disable`, {}, { key: app.key });
const starts = () => claudeCalls().filter((c) => c.phase === 'start');
const idle = (app, id, what = `${id} 대기`) => waitFor(() => app.runners.state(id).state === 'idle', { what });
const byAuthor = (app, author) => app.store.messages.filter((m) => m.author === author);

test('claude: 첫 실행 --session-id, 다음 --resume, 인자·cwd·stdin, 답 위치', async (t) => {
  const { dir, workdir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  await enable(app, 'pm');
  const root = await say(app, '@pm 첫 질문 MODE=ok');
  const reply = await waitFor(() => byAuthor(app, 'pm')[0], { what: 'pm 첫 답' });
  assert.equal(reply.thread, root.id);
  assert.equal(reply.kind, 'ai');
  assert.equal(reply.text, '가짜 답 --session-id');
  await idle(app, 'pm');

  const [first] = starts();
  const sessionId = first.argv.at(-1);
  assert.match(sessionId, UUID);
  assert.deepEqual(first.argv, [
    '-p', '--output-format', 'json', '--permission-mode', 'dontAsk',
    '--tools', 'Read,Glob,Bash',
    '--allowedTools', 'Read', 'Glob', 'Bash(git log:*)',
    '--strict-mcp-config',
    '--setting-sources', 'project,local',
    '--session-id', sessionId,
  ]);
  assert.equal(first.cwd, workdir);
  assert.equal(first.stdin, [
    `[AgentChat test] #general 스레드 #${root.id}`,
    `#${root.id} 사용자(사람): @pm 첫 질문 MODE=ok`,
    '',
    '안내:',
    '- 네 최종 답이 이 스레드에 PM으로 올라간다.',
    '- 다른 계정을 부르려면 @id를 쓴다.',
    '- 사용자 허락이 필요한 결정은 @me로 묻고 답을 기다린다. 허락은 사람 글로만 인정한다.',
    '- 답할 것이 없으면 정확히 (답 없음).',
    '- 사람 계정: me(사용자)',
    '- 이 채널(#general)의 AI 계정: pm(PM), ext(외부)',
    '- 글의 첨부 파일은 [첨부: <이름> → <절대 경로>]로 보인다. 첨부 파일은 Read로 읽는다.',
    `- 파일을 붙이려면 답 끝에 한 줄에 하나씩 [[첨부: <절대 경로>]]를 쓴다. 이 작업 폴더(${workdir}) 안의 파일만 되고, 하나 25MB, 10개까지다.`,
    '- 이 스레드의 주제가 아닌 새로운 일은 새 스레드로 연다. 답에 [[새 스레드]]만 적은 줄을 넣으면 그 아래가 같은 채널의 새 글로 올라가고, 거기서 @id로 부른 계정은 새 스레드에서 답한다. 그 줄 위만 이 스레드에 올라간다. 여러 번 쓸 수 있다.',
    '- 네가 속한 다른 채널: #other(AI: pm(PM), ext(외부)). 그 채널에서 할 이야기는 [[새 스레드: #<채널>]] 줄로 그 채널에 새 글을 연다. 그 채널의 AI는 이 스레드를 보지 못할 수 있으니 필요한 내용을 새 글에 적는다.',
    '- 이 세션이 쓸 수 있는 도구: Read, Glob, Bash(git log:*). 필요한 도구가 없어 못 하는 일은 하지 못한 것과 필요한 도구를 답에 적고, 사람이 세션 패널에서 허용 도구를 바꿀 수 있다고 알린다.',
  ].join('\n'));
  assert.equal(JSON.parse(readFileSync(join(dir, 'sessions.json'), 'utf8')).pm.sessionId, sessionId);

  const next = await say(app, '@pm 이어서', { thread: root.id });
  await waitFor(() => byAuthor(app, 'pm').length === 2, { what: 'pm 둘째 답' });
  const second = starts()[1];
  assert.deepEqual(second.argv.slice(-2), ['--resume', sessionId]);
  assert.ok(!second.argv.includes('--session-id'));
  // 맥락은 루트와 지난 실행 뒤(자기 답 다음)의 글
  assert.match(second.stdin, new RegExp(`^#${root.id} 사용자\\(사람\\): @pm 첫 질문`, 'm'));
  assert.match(second.stdin, new RegExp(`^#${next.id} 사용자\\(사람\\): @pm 이어서$`, 'm'));
  assert.doesNotMatch(second.stdin, new RegExp(`^#${reply.id} `, 'm'));
  assert.equal(byAuthor(app, 'pm')[1].thread, root.id);
  assert.match(readFileSync(join(dir, 'logs', 'pm.log'), 'utf8'), /--resume [\s\S]*가짜 답 --resume/);
});

test('claude: --tools는 내장 도구 이름만(괄호 제거·중복 제거·mcp 제외), .mcp.json이 있을 때만 --mcp-config, useUserSettings대로 --setting-sources', async (t) => {
  const { dir, workdir, config } = makeDataDir();
  const artDir = join(dir, 'art');
  mkdirSync(artDir);
  writeFileSync(join(artDir, '.mcp.json'), '{"mcpServers":{}}');
  const app = await start(dir);
  t.after(() => app.close());
  const put = (id, body) => api(app, 'PUT', `/api/members/${id}`, { ...withoutChannels(config.members.pm), ...body }, { key: app.key });
  const art = ['Read', 'Bash(git status)', 'Bash(git log:*)', 'Read', 'mcp__comfy-mcp', 'mcp__comfy-mcp__run_workflow'];
  assert.equal((await put('art', { name: 'ART', cwd: artDir, allowedTools: art, model: 'sonnet', useUserSettings: true })).status, 200);
  assert.equal((await put('mcp', { name: 'MCP', cwd: workdir, allowedTools: ['mcp__comfy-mcp'], useUserSettings: 'yes' })).json.code, 'memberUseUserSettings');
  assert.equal((await put('mcp', { name: 'MCP', cwd: workdir, allowedTools: ['mcp__comfy-mcp'] })).status, 200);
  for (const id of ['art', 'mcp']) {
    await joinChannel(app, 'general', id);
    await enable(app, id);
  }
  await say(app, '@art @mcp 도구');
  await waitFor(() => byAuthor(app, 'art').length === 1 && byAuthor(app, 'mcp').length === 1, { what: '두 답' });
  const argvOf = (name) => starts().find((c) => c.stdin.includes(`${name}으로 올라간다`)).argv;

  const artArgv = argvOf('ART');
  assert.deepEqual(artArgv.slice(0, -2), [
    '-p', '--output-format', 'json', '--permission-mode', 'dontAsk',
    '--tools', 'Read,Bash',
    '--allowedTools', ...art,
    '--mcp-config', join(artDir, '.mcp.json'),
    '--strict-mcp-config',
    '--setting-sources', 'user,project,local',
    '--model', 'sonnet',
  ]);
  const mcpArgv = argvOf('MCP');
  assert.deepEqual(mcpArgv.slice(0, -2), [
    '-p', '--output-format', 'json', '--permission-mode', 'dontAsk',
    '--tools', '',
    '--allowedTools', 'mcp__comfy-mcp',
    '--strict-mcp-config',
    '--setting-sources', 'project,local',
  ]);
});

test('claude: (답 없음)은 올리지 않고, is_error·잘못된 JSON·종료 코드는 system 글, 첫 실행 실패는 세션을 저장하지 않는다', async (t) => {
  const { dir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  await enable(app, 'pm');
  const roots = [];
  for (const mode of ['error', 'badjson', 'exit', 'noreply']) roots.push(await say(app, `@pm MODE=${mode}`));
  await waitFor(() => claudeCalls().filter((c) => c.phase === 'end').length === 4, { what: '네 번 실행' });
  await idle(app, 'pm');

  const notice = (root) => app.store.messages.filter((m) => m.thread === root.id);
  const [error, badjson, exit, noreply] = roots.map(notice);
  assert.deepEqual(error.map((m) => [m.author, m.kind, m.text, m.mentions]), [['system', 'system', 'PM 실행 실패: 오류 결과: 가짜 오류', []]]);
  assert.match(badjson[0].text, /^PM 실행 실패: 출력이 JSON이 아니다: JSON 아님$/);
  assert.match(exit[0].text, /^PM 실행 실패: 종료 코드 3: 가짜 stderr$/);
  assert.deepEqual(noreply, []);
  assert.deepEqual(byAuthor(app, 'pm'), []);
  // 실패한 세 번은 세션을 저장하지 않아 매번 --session-id, (답 없음)은 성공이라 저장한다
  assert.ok(starts().every((c) => c.argv.includes('--session-id')));
  assert.equal(app.runners.state('pm').sessionId, starts()[3].argv.at(-1));
  assert.equal(app.runners.state('pm').lastError, null);
});

test('claude: permission_denials가 있으면 답 뒤 같은 스레드에 막힌 도구 알림, (답 없음)이어도 알린다', async (t) => {
  const { dir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  await enable(app, 'pm');
  const denied = await say(app, '@pm MODE=denied');
  const silent = await say(app, '@pm MODE=deniednoreply');
  const plain = await say(app, '@pm MODE=ok');
  await waitFor(() => claudeCalls().filter((c) => c.phase === 'end').length === 3, { what: '세 번 실행' });
  await idle(app, 'pm');

  const inThread = (root) => app.store.messages.filter((m) => m.thread === root.id).map((m) => [m.author, m.text]);
  const text = 'PM: 허용되지 않아 막힌 도구 — Bash `touch probe2.txt`, Write `C:\\work\\out.md`';
  assert.deepEqual(inThread(denied), [['pm', '못 했다'], ['system', text]]);
  assert.deepEqual(inThread(silent), [['system', text]]);
  assert.deepEqual(inThread(plain), [['pm', '가짜 답 --resume']]);
  assert.deepEqual(app.store.messages.find((m) => m.kind === 'system').notice, {
    code: 'toolsDenied', params: { name: 'PM', tools: 'Bash `touch probe2.txt`, Write `C:\\work\\out.md`' },
  });
});

test('claude: [[새 스레드]] 아래는 같은 채널의 새 최상위 글로 먼저 올라가고, 거기서 부른 계정은 새 스레드에서 답한다', async (t) => {
  const { dir, config } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  assert.equal((await api(app, 'PUT', '/api/members/art', { ...withoutChannels(config.members.pm), name: 'ART' }, { key: app.key })).status, 200);
  await joinChannel(app, 'other', 'art');
  for (const id of ['pm', 'art']) await enable(app, id);

  // art의 맥락에는 새 글의 MODE=ok만 있어, 같은 답으로 다시 부르지 않는다
  process.env.FAKE_CLAUDE_REPLY = '여기 답\n  [[새 스레드]]  \n@art 새 일 MODE=ok\n둘째 줄';
  const root = await say(app, '@pm MODE=reply', { channel: 'other' });
  const artReply = await waitFor(() => byAuthor(app, 'art')[0], { what: 'art 답' });
  await idle(app, 'pm');

  const [opened, reply] = byAuthor(app, 'pm');
  assert.equal(byAuthor(app, 'pm').length, 2);
  assert.deepEqual([opened.thread, opened.channel, opened.text, opened.mentions], [null, 'other', '@art 새 일 MODE=ok\n둘째 줄', ['art']]);
  assert.deepEqual([reply.thread, reply.channel, reply.text], [root.id, 'other', `여기 답\n새 스레드: #${opened.id}`]);
  assert.deepEqual([artReply.thread, artReply.text], [opened.id, '가짜 답 --session-id']);
  assert.equal(app.runners.sessions.pm.lastSeen[root.id], reply.id);
});

test('claude: [[새 스레드]] 여러 개, (답 없음)과 함께, 빈 부분, 부분마다 첨부, 줄 중간의 마커', async (t) => {
  const { dir, workdir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  await enable(app, 'pm');
  // 그 실행에서 pm이 올린 글을 [thread, text, 첨부 이름]으로, 부른 글 id와 함께 돌려준다
  const ask = async (reply) => {
    process.env.FAKE_CLAUDE_REPLY = reply;
    const root = await say(app, '@pm MODE=reply');
    await idle(app, 'pm');
    const posts = byAuthor(app, 'pm').filter((m) => m.id > root.id);
    return { root: root.id, ids: posts.map((m) => m.id), posts: posts.map((m) => [m.thread, m.text, (m.files ?? []).map((f) => f.name)]) };
  };

  const two = await ask('(답 없음)\n[[새 스레드]]\n하나\n[[새 스레드]]\n둘');
  assert.deepEqual(two.posts, [
    [null, '하나', []],
    [null, '둘', []],
    [two.root, `새 스레드: #${two.ids[0]}\n새 스레드: #${two.ids[1]}`, []],
  ]);

  const empty = await ask('답만\n[[새 스레드]]\n\n[[새 스레드]]');
  assert.deepEqual(empty.posts, [[empty.root, '답만', []]]);
  assert.deepEqual((await ask('(답 없음)\n[[새 스레드]]')).posts, []);

  const [a, b] = ['a.txt', 'b.txt'].map((name) => join(workdir, name));
  for (const path of [a, b]) writeFileSync(path, path);
  const attached = await ask(`답\n[[첨부: ${a}]]\n[[새 스레드]]\n[[첨부: ${b}]]`);
  assert.deepEqual(attached.posts, [
    [null, '', ['b.txt']],
    [attached.root, `답\n새 스레드: #${attached.ids[0]}`, ['a.txt']],
  ]);

  const inline = await ask('본문 속 [[새 스레드]] 언급');
  assert.deepEqual(inline.posts, [[inline.root, '본문 속 [[새 스레드]] 언급', []]]);
  assert.deepEqual(byAuthor(app, 'system'), []);
});

test('claude: [[새 스레드: #채널]]은 속한 다른 채널에 열리고, 속하지 않은 채널이면 부른 채널에 연다. 안내문은 속한 다른 채널만 알린다', async (t) => {
  const { dir, config } = makeDataDir({}, { channels: ['general', 'other', 'secret'] });
  const app = await start(dir);
  t.after(() => app.close());
  assert.equal((await api(app, 'PUT', '/api/members/art', { ...withoutChannels(config.members.pm), name: 'ART' }, { key: app.key })).status, 200);
  await joinChannel(app, 'general', 'art');
  for (const id of ['pm', 'art']) await enable(app, id);

  process.env.FAKE_CLAUDE_REPLY = '여기 답\n[[새 스레드: #general]]\n@art 넘긴 일 MODE=ok\n[[새 스레드: secret]]\n못 여는 글';
  const root = await say(app, '@pm MODE=reply', { channel: 'other' });
  const artReply = await waitFor(() => byAuthor(app, 'art')[0], { what: 'art 답' });
  await idle(app, 'pm');

  const [moved, fallback, reply] = byAuthor(app, 'pm');
  assert.deepEqual([moved.channel, moved.thread, moved.text, moved.mentions], ['general', null, '@art 넘긴 일 MODE=ok', ['art']]);
  assert.deepEqual([fallback.channel, fallback.thread, fallback.text], ['other', null, '#secret에 열지 못해 여기에 연다(이 세션이 속한 채널이 아니다).\n못 여는 글']);
  assert.deepEqual([reply.channel, reply.thread, reply.text], ['other', root.id, `여기 답\n새 스레드: #${moved.id} (#general)\n새 스레드: #${fallback.id}`]);
  assert.deepEqual([artReply.channel, artReply.thread], ['general', moved.id]);

  const stdinOf = (name) => starts().find((c) => c.stdin.includes(`${name}으로 올라간다`)).stdin;
  assert.match(stdinOf('PM'), /^- 네가 속한 다른 채널: #general\(AI: pm\(PM\), ext\(외부\), art\(ART\)\)\. /m);
  assert.doesNotMatch(stdinOf('PM'), /secret/);
  assert.doesNotMatch(stdinOf('ART'), /네가 속한 다른 채널/);
});

test('denialText: command·file_path·url·pattern 중 처음 것, 공백은 한 칸, 하나 120자, 5개까지', () => {
  const d = (tool_name, tool_input) => ({ tool_name, tool_use_id: 'x', tool_input });
  assert.equal(denialText([d('WebFetch', { url: 'https://a.example', prompt: 'p' }), d('Grep', { pattern: 'a  b\nc' }), d('Agent', { prompt: 'p' })]),
    'WebFetch `https://a.example`, Grep `a b c`, Agent');
  const long = denialText([d('Bash', { command: 'x'.repeat(200) })]);
  assert.equal(long, `Bash \`${'x'.repeat(119)}…\``);
  const many = denialText(Array.from({ length: 7 }, (_, i) => d('Bash', { command: `c${i}` })));
  assert.equal(many, 'Bash `c0`, Bash `c1`, Bash `c2`, Bash `c3`, Bash `c4`, …');
});

test('claude: 컨텍스트 사용량을 sessions.json·상태에 남기고, 사용량 없는 실행은 그대로, 실패한 실행도 값이 있으면 남긴다', async (t) => {
  const { dir, workdir, config } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  const saved = () => JSON.parse(readFileSync(join(dir, 'sessions.json'), 'utf8')).pm.context;
  const runners = async () => (await api(app, 'GET', '/api/runners')).json.find((r) => r.id === 'pm').context;
  assert.equal(app.runners.state('pm').context, null);
  assert.equal(await runners(), null);
  await enable(app, 'pm');

  await say(app, '@pm MODE=usage');
  await waitFor(() => byAuthor(app, 'pm').length === 1, { what: '사용량 답' });
  await idle(app, 'pm');
  const first = saved();
  // 마지막 호출 2 + 37375 + 342 + 165, 한도는 입력이 가장 큰 opus의 1M(haiku의 200k가 아니다)
  assert.deepEqual({ used: first.used, window: first.window }, { used: 37884, window: 1000000 });
  assert.ok(!Number.isNaN(Date.parse(first.at)), first.at);
  assert.deepEqual(app.runners.state('pm').context, first);
  assert.deepEqual(await runners(), first);

  await say(app, '@pm MODE=ok');
  await waitFor(() => byAuthor(app, 'pm').length === 2, { what: '사용량 없는 답' });
  await idle(app, 'pm');
  assert.deepEqual(saved(), first);

  await say(app, '@pm MODE=usageerror');
  await waitFor(() => app.store.messages.some((m) => m.notice?.code === 'runFailed'), { what: '실패 알림' });
  await idle(app, 'pm');
  assert.deepEqual({ used: saved().used, window: saved().window }, { used: 50102, window: 1000000 });

  // 작업 폴더를 바꾸면 세션과 함께 컨텍스트도 비운다
  await disable(app, 'pm');
  const other = join(dir, 'other-work');
  mkdirSync(other);
  assert.equal((await api(app, 'PUT', '/api/members/pm', { ...withoutChannels(config.members.pm), cwd: other }, { key: app.key })).status, 200);
  assert.equal(app.runners.state('pm').context, null);
  assert.equal(saved(), null);
  assert.ok(workdir);
});

test('contextUsage: 마지막 호출의 네 토큰 합, 입력이 가장 큰 모델의 contextWindow, 하나라도 없으면 null', () => {
  const call = (input_tokens, cache_read_input_tokens, cache_creation_input_tokens, output_tokens) => ({ input_tokens, cache_read_input_tokens, cache_creation_input_tokens, output_tokens });
  const model = (inputTokens, cacheReadInputTokens, cacheCreationInputTokens, contextWindow) => ({ inputTokens, cacheReadInputTokens, cacheCreationInputTokens, outputTokens: 1, contextWindow });
  const r = { usage: { input_tokens: 999, iterations: [call(1, 2, 3, 4), call(10, 20, 30, 40)] }, modelUsage: { a: model(100, 0, 0, 200000), b: model(1, 40, 50, 1000000) } };
  assert.deepEqual(contextUsage(r), { used: 100, window: 200000 });
  assert.deepEqual(contextUsage({ ...r, modelUsage: { a: model(100, 0, 0, 200000), b: model(1, 100, 60, 1000000) } }), { used: 100, window: 1000000 });
  assert.equal(contextUsage({ ...r, usage: { input_tokens: 5 } }), null);
  assert.equal(contextUsage({ ...r, usage: { iterations: [] } }), null);
  assert.equal(contextUsage({ ...r, usage: { iterations: [{ input_tokens: 1, output_tokens: 2 }] } }), null);
  assert.equal(contextUsage({ usage: r.usage }), null);
  assert.equal(contextUsage({ usage: r.usage, modelUsage: null }), null);
  // 입력이 가장 큰 모델에 contextWindow가 없으면 다른 모델 값으로 대신하지 않는다
  assert.equal(contextUsage({ ...r, modelUsage: { a: { ...model(100, 0, 0, 0), contextWindow: undefined }, b: model(1, 0, 0, 1000000) } }), null);
  assert.equal(contextUsage({}), null);
  assert.equal(contextUsage(null), null);
});

test('claude: 시간 초과면 그 프로세스를 끝내고 system 글, 실행 중 계정 편집은 409', async (t) => {
  const { dir, config } = makeDataDir();
  const app = await start(dir, { runTimeoutMs: 1500 });
  t.after(() => app.close());
  await enable(app, 'pm');
  const root = await say(app, '@pm MODE=hang');
  await waitFor(() => app.runners.state('pm').state === 'running' && starts().length === 1, { what: '실행 시작' });
  assert.equal(app.runners.state('pm').runningThread, root.id);
  assert.equal((await api(app, 'PUT', '/api/members/pm', withoutChannels(config.members.pm), { key: app.key })).status, 409);

  const notice = await waitFor(() => app.store.messages.find((m) => m.author === 'system' && m.thread === root.id), { what: '시간 초과 알림' });
  assert.equal(notice.text, 'PM 실행 실패: 시간 초과(1.5초)');
  const { pid } = starts()[0];
  await waitFor(() => {
    try {
      process.kill(pid, 0);
      return false;
    } catch {
      return true;
    }
  }, { what: '가짜 claude 종료' });
  assert.equal(claudeCalls().filter((c) => c.phase === 'end').length, 0);
  assert.equal(app.runners.state('pm').lastError, '시간 초과(1.5초)');
});

test('claude: 꺼진 동안 쌓인 멘션을 켜면 처리하고, 같은 스레드의 멘션은 한 번으로 묶는다', async (t) => {
  const { dir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  const root = await say(app, '@pm 하나');
  await say(app, '@pm 둘', { thread: root.id });
  await say(app, '@PM 셋', { thread: root.id });
  const other = await say(app, '@pm 다른 스레드');
  await say(app, '멘션 없음', { thread: root.id });
  assert.deepEqual(app.runners.state('pm'), { id: 'pm', enabled: false, state: 'off', queue: 4, sessionId: null, lastError: null, runningThread: null, context: null });
  assert.equal(claudeCalls().length, 0);

  await enable(app, 'pm');
  await waitFor(() => byAuthor(app, 'pm').length === 2, { what: '두 답' });
  await idle(app, 'pm');
  const [a, b] = starts();
  assert.equal(starts().length, 2);
  assert.match(a.stdin, new RegExp(`스레드 #${root.id}\\n#1 사용자\\(사람\\): @pm 하나\\n#2 [^\\n]*둘\\n#3 [^\\n]*셋\\n#5 [^\\n]*멘션 없음\\n`));
  assert.match(b.stdin, new RegExp(`스레드 #${other.id}\\n#${other.id} `));
  assert.deepEqual(byAuthor(app, 'pm').map((m) => m.thread), [root.id, other.id]);
  assert.equal(app.runners.state('pm').queue, 0);
});

test('claude: 전체 동시 실행은 2개까지, 계정 안에서는 하나씩', async (t) => {
  const { dir, config } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  for (const id of ['a1', 'a2']) {
    assert.equal((await api(app, 'PUT', `/api/members/${id}`, { ...withoutChannels(config.members.pm), name: id.toUpperCase() }, { key: app.key })).status, 200);
    await joinChannel(app, 'general', id);
  }
  for (const id of ['pm', 'a1', 'a2']) await enable(app, id);
  await say(app, '@pm @a1 @a2 MODE=slow');
  await say(app, '@pm 따로 MODE=slow');
  await waitFor(() => claudeCalls().filter((c) => c.phase === 'end').length === 4, { what: '네 번 실행', timeout: 15000 });

  let running = 0;
  let peak = 0;
  for (const c of claudeCalls().sort((x, y) => x.t - y.t || (x.phase === 'end' ? -1 : 1))) {
    running += c.phase === 'start' ? 1 : -1;
    peak = Math.max(peak, running);
  }
  assert.equal(peak, 2);
  // pm의 두 실행은 겹치지 않는다
  const pm = claudeCalls().filter((c) => c.stdin.includes('정확히 (답 없음)') && c.stdin.includes('PM으로 올라간다'));
  assert.equal(pm.length, 4);
  assert.ok(pm[2].t >= pm[1].t, 'pm 둘째 실행은 첫 실행이 끝난 뒤');
  assert.equal(pm[1].phase, 'end');
});

test('ollama: 요청 본문, <think> 제거, 실행 중 끼어든 글을 건너뛰지 않음, 500이면 system 글', async (t) => {
  const requests = [];
  const responses = [
    { delay: 300, status: 200, body: { message: { role: 'assistant', content: '<think>생각</think>\n안녕하세요' }, done: true } },
    { status: 200, body: { message: { role: 'assistant', content: '두 번째 답' }, done: true } },
    { status: 500, body: { error: 'boom' } },
  ];
  const fake = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push({ url: req.url, type: req.headers['content-type'], body: JSON.parse(body) });
    const r = responses[requests.length - 1];
    await new Promise((resolve) => setTimeout(resolve, r.delay ?? 0));
    res.writeHead(r.status, { 'Content-Type': 'application/json' }).end(JSON.stringify(r.body));
  });
  fake.listen(0, '127.0.0.1');
  await once(fake, 'listening');
  t.after(() => fake.close());
  const bot = { name: '봇', kind: 'ai', runner: 'ollama', model: 'qwen3:1.7b', ollamaUrl: `http://127.0.0.1:${fake.address().port}/`, channels: ['general'] };
  const { dir } = makeDataDir({ bot });
  const app = await start(dir);
  t.after(() => app.close());
  await enable(app, 'bot');

  const root = await say(app, '@봇 안녕');
  await waitFor(() => requests.length === 1, { what: '첫 요청' });
  await say(app, '@bot 하나 더', { thread: root.id });
  await waitFor(() => byAuthor(app, 'bot').length === 2, { what: '봇 두 답' });
  assert.deepEqual(byAuthor(app, 'bot').map((m) => [m.thread, m.text]), [[root.id, '안녕하세요'], [root.id, '두 번째 답']]);

  const [first, second] = requests;
  assert.equal(first.url, '/api/chat');
  assert.equal(first.type, 'application/json');
  assert.deepEqual(Object.keys(first.body), ['model', 'messages', 'stream', 'think']);
  assert.equal(first.body.model, 'qwen3:1.7b');
  assert.equal(first.body.stream, false);
  assert.equal(first.body.think, false);
  assert.equal(first.body.messages[0].role, 'system');
  assert.ok(first.body.messages[0].content.startsWith('너는 봇이다. 채팅방에서 너를 부른 글에 한국어로 짧게 답한다.\n\n[AgentChat test] #general 스레드 #1\n안내:\n'));
  assert.deepEqual(first.body.messages.slice(1), [{ role: 'user', content: '사용자: @봇 안녕' }]);
  assert.deepEqual(second.body.messages.slice(1), [
    { role: 'user', content: '사용자: @봇 안녕' },
    { role: 'user', content: '사용자: @bot 하나 더' },
    { role: 'assistant', content: '안녕하세요' },
  ]);

  await say(app, '@봇 실패해 봐');
  const notice = await waitFor(() => app.store.messages.find((m) => m.author === 'system'), { what: '실패 알림' });
  assert.equal(notice.text, '봇 실행 실패: HTTP 500: {"error":"boom"}');
  assert.match(readFileSync(join(dir, 'logs', 'bot.log'), 'utf8'), /"think":false[\s\S]*500 \{"error":"boom"\}/);
});

test('open-terminal: 세션 없는 계정·claude 아닌 계정·cwd에 ;가 든 계정은 409, 켜진 claude는 복사본을, 꺼진 claude는 그 세션을 wt로 연다', async (t) => {
  const bot = { name: '봇', kind: 'ai', runner: 'ollama', model: 'm', ollamaUrl: 'http://127.0.0.1:9' };
  const { dir, workdir, config } = makeDataDir({ bot });
  let app = await start(dir);
  t.after(() => app.close());
  const open = (id, key = app.key) => api(app, 'POST', `/api/members/${id}/open-terminal`, {}, { key });

  assert.equal((await open('pm', null)).status, 403);
  assert.equal((await open('ghost')).status, 404);
  assert.equal((await open('pm')).status, 409);
  assert.equal((await open('bot')).status, 409);
  assert.equal((await open('ext')).status, 409);
  assert.equal((await open('me')).status, 409);

  await enable(app, 'pm');
  await say(app, '@pm 세션 만들기');
  await waitFor(() => byAuthor(app, 'pm').length === 1, { what: 'pm 답' });
  await idle(app, 'pm');
  const { sessionId } = app.runners.state('pm');
  assert.equal(existsSync(process.env.FAKE_WT_OUT), false);
  const wtArgs = async () => JSON.parse(await waitFor(() => existsSync(process.env.FAKE_WT_OUT) && readFileSync(process.env.FAKE_WT_OUT, 'utf8'), { what: '가짜 wt 인자' }));
  assert.equal((await open('pm')).status, 200);
  assert.deepEqual(await wtArgs(), ['-d', workdir, process.execPath, FAKE_CLAUDE, '--resume', sessionId, '--fork-session']);
  rmSync(process.env.FAKE_WT_OUT);

  await disable(app, 'pm');
  assert.equal((await open('pm')).status, 200);
  assert.deepEqual(await wtArgs(), ['-d', workdir, process.execPath, FAKE_CLAUDE, '--resume', sessionId]);

  // wt.exe는 ;를 명령 구분자로 읽으므로 ;가 든 작업 폴더는 거부한다
  const semi = join(dir, 'a;b');
  mkdirSync(semi);
  assert.equal((await api(app, 'PUT', '/api/members/semi', { ...withoutChannels(config.members.pm), name: 'SEMI', cwd: semi }, { key: app.key })).status, 200);
  await app.close();
  const sessions = JSON.parse(readFileSync(join(dir, 'sessions.json'), 'utf8'));
  sessions.semi.sessionId = sessionId;
  writeJson(join(dir, 'sessions.json'), sessions);
  app = await start(dir);
  const refused = await open('semi');
  assert.equal(refused.status, 409);
  assert.match(refused.json.error, /세미콜론/);

  // 작업 폴더가 바뀌면 그 세션은 이어 쓸 수 없어 버린다
  assert.equal((await api(app, 'PUT', '/api/members/pm', { ...withoutChannels(config.members.pm), cwd: dir }, { key: app.key })).status, 200);
  assert.equal(app.runners.state('pm').sessionId, null);
});
