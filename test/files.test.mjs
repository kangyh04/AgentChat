// 첨부 파일: 이름 정리, 올리기(415·413·권한), 글에 붙이기, 받기 헤더, 실행기 맥락, claude 답의 첨부.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { once } from 'node:events';
import { closeSync, ftruncateSync, mkdirSync, openSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { api, claudeCalls, makeDataDir, raw, start, waitFor } from '../testkit/helpers.mjs';
import { FILE_LIMIT, cleanFileName } from '../src/files.mjs';

const enable = (app, id) => api(app, 'POST', `/api/members/${id}/enable`, {}, { key: app.key });
const upload = (app, as, name, body, { key = app.key, type = 'application/octet-stream' } = {}) => raw(app, {
  method: 'POST',
  path: `/api/files?as=${as}`,
  headers: { 'Content-Type': type, 'X-File-Name': encodeURIComponent(name), ...(key ? { 'X-Human-Key': key } : {}) },
  body,
});
const humanPost = (app, body) => api(app, 'POST', '/api/human/messages', { author: 'me', channel: 'general', ...body }, { key: app.key });
const filesIn = (dir) => readdirSync(join(dir, 'files'));

test('이름 정리: 금지 문자·제어 문자·앞뒤 점과 공백·예약 이름·120자(확장자 유지)·빈 이름', () => {
  assert.equal(cleanFileName('a/b\\c<>:"|?*.txt'), 'abc.txt');
  assert.equal(cleanFileName('x\u0001y\u007f.md'), 'xy.md');
  assert.equal(cleanFileName(' ..hidden. '), 'hidden');
  assert.equal(cleanFileName('../보고서?.txt'), '보고서.txt');
  for (const empty of ['', '   ', '...', '/\\']) assert.equal(cleanFileName(empty), 'file');
  assert.equal(cleanFileName('CON'), '_CON');
  assert.equal(cleanFileName('nul.txt'), '_nul.txt');
  assert.equal(cleanFileName('com1.tar.gz'), '_com1.tar.gz');
  assert.equal(cleanFileName('console.txt'), 'console.txt');
  assert.equal(cleanFileName('lpt10.txt'), 'lpt10.txt');
  assert.equal(cleanFileName('report.final.docx'), 'report.final.docx');
  const long = cleanFileName(`${'a'.repeat(200)}.png`);
  assert.equal(long.length, 120);
  assert.ok(long.endsWith('.png'));
  const korean = cleanFileName(`${'가'.repeat(130)}.txt`);
  assert.deepEqual([[...korean].length, korean.slice(-4)], [120, '.txt']);
  // 서로게이트 쌍은 반으로 자르지 않는다.
  const emoji = cleanFileName('😀'.repeat(130));
  assert.deepEqual([[...emoji].length, emoji.length], [120, 240]);
});

test('올리기: 415, 계정 검사(없음·claude 400, 사람 키 403), external은 키 없이, 이름 헤더, 저장 위치', async (t) => {
  const { dir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());

  assert.equal((await upload(app, 'me', 'a.txt', 'x', { type: 'text/plain' })).status, 415);
  assert.equal((await upload(app, 'me', 'a.txt', 'x', { type: 'application/json' })).status, 415);
  assert.equal((await raw(app, { method: 'POST', path: '/api/files', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'a', 'X-Human-Key': app.key }, body: 'x' })).status, 400);
  assert.equal((await upload(app, 'ghost', 'a.txt', 'x')).status, 400);
  assert.equal((await upload(app, 'pm', 'a.txt', 'x')).status, 400);
  assert.equal((await upload(app, 'me', 'a.txt', 'x', { key: null })).status, 403);
  assert.equal((await raw(app, { method: 'POST', path: '/api/files?as=me', headers: { 'Content-Type': 'application/octet-stream', 'X-Human-Key': app.key }, body: 'x' })).status, 400);
  assert.equal((await raw(app, { method: 'POST', path: '/api/files?as=me', headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': '%E0%A4%A', 'X-Human-Key': app.key }, body: 'x' })).status, 400);
  assert.deepEqual(filesIn(dir), []);

  const human = await upload(app, 'me', '../보고서?.txt', '사람 파일');
  assert.equal(human.status, 201);
  assert.match(human.json.id, /^[0-9a-f]{24}$/);
  assert.deepEqual(human.json, { id: human.json.id, name: '보고서.txt', size: Buffer.byteLength('사람 파일') });
  assert.equal(readFileSync(join(dir, 'files', human.json.id, '보고서.txt'), 'utf8'), '사람 파일');
  const ext = await upload(app, 'ext', 'b.bin', Buffer.from([0, 1, 2]), { key: null });
  assert.equal(ext.status, 201);
  assert.deepEqual(filesIn(dir).sort(), [human.json.id, ext.json.id].sort());
});

test('올리기 413: Content-Length가 넘으면 바로, 길이 없이 흘려보내다 넘어도 413이고 임시 파일이 남지 않는다', async (t) => {
  const { dir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  const big = Buffer.alloc(FILE_LIMIT + 1);

  const declared = await upload(app, 'me', 'big.bin', big);
  assert.equal(declared.status, 413);
  assert.equal(declared.json.error, '파일은 25MB까지다');

  const streamed = await new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1',
      port: app.port,
      method: 'POST',
      path: '/api/files?as=me',
      headers: { Host: `127.0.0.1:${app.port}`, 'Content-Type': 'application/octet-stream', 'X-File-Name': 'big.bin', 'X-Human-Key': app.key, 'Transfer-Encoding': 'chunked' },
    }, (res) => {
      res.resume();
      res.on('end', () => resolve(res.statusCode));
    });
    req.on('error', reject);
    const chunk = 1024 * 1024;
    for (let i = 0; i < big.length; i += chunk) req.write(big.subarray(i, i + chunk));
    req.end();
  });
  assert.equal(streamed, 413);
  assert.deepEqual(filesIn(dir), []);
  assert.equal((await upload(app, 'me', 'ok.bin', big.subarray(0, FILE_LIMIT))).status, 201);
});

test('글에 붙이기: 빈 본문+파일, 검사(없는 id·형식·겹침·11개·배열 아님), 저장 형식, 나가는 글의 path, 멘션은 본문에서만', async (t) => {
  const { dir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  const a = (await upload(app, 'me', '@ext.txt', 'A')).json;
  const b = (await upload(app, 'ext', 'b.png', 'B', { key: null })).json;

  for (const files of [['0'.repeat(24)], ['x'], [a.id, a.id], Array.from({ length: 11 }, (_, i) => i.toString(16).padStart(24, '0')), a.id, [3]]) {
    assert.equal((await humanPost(app, { text: '본문', files })).status, 400, JSON.stringify(files));
  }
  assert.equal((await humanPost(app, { text: '' })).status, 400);
  assert.equal((await humanPost(app, { text: '  ', files: [] })).status, 400);
  assert.equal((await humanPost(app, { files: [a.id] })).status, 400);

  const posted = await humanPost(app, { text: '', files: [a.id] });
  assert.equal(posted.status, 201);
  assert.deepEqual(posted.json.files, [{ ...a, path: join(dir, 'files', a.id, '@ext.txt') }]);
  assert.deepEqual(posted.json.mentions, []);
  assert.deepEqual(app.store.get(posted.json.id).files, [a]);
  const line = readFileSync(join(dir, 'messages.jsonl'), 'utf8').trim().split('\n').at(-1);
  assert.deepEqual(JSON.parse(line).files, [a]);

  const byExt = await api(app, 'POST', '/api/messages', { author: 'ext', channel: 'general', text: '', files: [b.id, a.id] });
  assert.equal(byExt.status, 201);
  assert.deepEqual(byExt.json.files.map((f) => f.name), ['b.png', '@ext.txt']);
  const plain = await humanPost(app, { text: '첨부 없음' });
  assert.equal(Object.hasOwn(plain.json, 'files'), false);

  const list = (await api(app, 'GET', '/api/messages?channel=general')).json;
  assert.deepEqual(list.map((m) => (m.files ?? []).map((f) => f.path)), [[join(dir, 'files', a.id, '@ext.txt')], [join(dir, 'files', b.id, 'b.png'), join(dir, 'files', a.id, '@ext.txt')], []]);
});

test('받기: 이미지는 inline·맞는 형식, svg·그 밖은 attachment·octet-stream·UTF-8 이름, 모든 응답에 nosniff, 잘못된 id', async (t) => {
  const { dir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0, 1, 2, 255]);
  const ids = {};
  for (const [name, body] of [['pic.PNG', png], ['p.jpeg', 'j'], ['x.svg', '<svg onload="alert(1)"/>'], ["한글 (1)'.txt", '텍스트'], ['noext', 'n']]) {
    ids[name] = (await upload(app, 'me', name, body)).json.id;
  }
  const get = (id) => fetch(`${app.base}/api/files/${id}`);

  let res = await get(ids['pic.PNG']);
  assert.equal(res.status, 200);
  assert.deepEqual([res.headers.get('content-type'), res.headers.get('content-disposition'), res.headers.get('x-content-type-options')], ['image/png', "inline; filename*=UTF-8''pic.PNG", 'nosniff']);
  assert.ok(Buffer.from(await res.arrayBuffer()).equals(png));
  res = await get(ids['p.jpeg']);
  assert.equal(res.headers.get('content-type'), 'image/jpeg');
  for (const name of ['x.svg', 'noext']) {
    res = await get(ids[name]);
    assert.deepEqual([res.headers.get('content-type'), res.headers.get('content-disposition'), res.headers.get('x-content-type-options')], ['application/octet-stream', `attachment; filename*=UTF-8''${name}`, 'nosniff']);
  }
  res = await get(ids["한글 (1)'.txt"]);
  assert.equal(res.headers.get('content-disposition'), "attachment; filename*=UTF-8''%ED%95%9C%EA%B8%80%20%281%29%27.txt");
  assert.equal(await res.text(), '텍스트');

  for (const [id, status] of [['zz', 400], ['..%2f..%2fconfig.json', 400], [ids['noext'].toUpperCase(), 400], ['0'.repeat(24), 404]]) {
    res = await get(id);
    assert.equal(res.status, status, id);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  }
  assert.equal((await fetch(`${app.base}/`)).headers.get('x-content-type-options'), 'nosniff');
});

test('claude 맥락: 첨부가 있는 글 줄 아래에 [첨부: 이름 → 절대 경로]', async (t) => {
  const { dir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  await enable(app, 'pm');
  const f = (await upload(app, 'me', '설계.md', '# 설계')).json;
  const root = (await humanPost(app, { text: '@pm 읽어 봐 MODE=ok', files: [f.id] })).json;
  await waitFor(() => claudeCalls().some((c) => c.phase === 'end'), { what: 'pm 실행' });
  assert.ok(claudeCalls()[0].stdin.includes(`\n#${root.id} 사용자(사람): @pm 읽어 봐 MODE=ok\n[첨부: 설계.md → ${join(dir, 'files', f.id, '설계.md')}]\n`));
});

test('ollama 맥락: 32KB 이하 텍스트 확장자는 내용을, 큰 텍스트와 그 밖의 형식은 이름만 붙인다', async (t) => {
  const requests = [];
  const fake = http.createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    requests.push(JSON.parse(body));
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ message: { role: 'assistant', content: '봤다' }, done: true }));
  });
  fake.listen(0, '127.0.0.1');
  await once(fake, 'listening');
  t.after(() => fake.close());
  const bot = { name: '봇', kind: 'ai', runner: 'ollama', model: 'm', ollamaUrl: `http://127.0.0.1:${fake.address().port}`, channels: ['general'] };
  const { dir } = makeDataDir({ bot });
  const app = await start(dir);
  t.after(() => app.close());
  await enable(app, 'bot');
  const small = (await upload(app, 'me', 'small.MD', '# 제목\n내용')).json;
  const edge = (await upload(app, 'me', 'edge.json', 'x'.repeat(32 * 1024))).json;
  const big = (await upload(app, 'me', 'big.txt', 'y'.repeat(32 * 1024 + 1))).json;
  const pic = (await upload(app, 'me', 'pic.png', 'z')).json;
  await humanPost(app, { text: '@bot 봐', files: [small.id, edge.id, big.id, pic.id] });
  await waitFor(() => requests.length === 1, { what: 'ollama 요청' });
  assert.deepEqual(requests[0].messages.slice(1), [{
    role: 'user',
    content: ['사용자: @bot 봐', '[첨부: small.MD]', '# 제목\n내용', '[첨부: edge.json]', 'x'.repeat(32 * 1024), '[첨부: big.txt]', '[첨부: pic.png]'].join('\n'),
  }]);
});

test('claude 답의 첨부: 작업 폴더 안 일반 파일만 붙고, 마커 줄은 빠지고, 안 되는 것은 실패 줄, 10개 한도, 첨부만 있는 답', async (t) => {
  const { dir, workdir } = makeDataDir();
  const app = await start(dir);
  t.after(() => app.close());
  await enable(app, 'pm');
  const inside = join(workdir, '결과.txt');
  writeFileSync(inside, '결과 내용');
  const outside = join(dir, 'outside.txt');
  writeFileSync(outside, '밖');
  const sub = join(workdir, 'sub');
  mkdirSync(sub);
  const big = join(workdir, 'big.bin');
  const fd = openSync(big, 'w');
  ftruncateSync(fd, FILE_LIMIT + 1);
  closeSync(fd);
  const traversal = `${workdir}${sep}..${sep}outside.txt`; // 경로 문자열은 작업 폴더로 시작하지만 실제로는 밖
  const missing = join(workdir, 'none.txt');

  const replies = () => app.store.messages.filter((m) => m.author === 'pm');
  const ask = async (reply) => {
    process.env.FAKE_CLAUDE_REPLY = reply;
    const before = replies().length;
    await humanPost(app, { text: '@pm 붙여 MODE=reply' });
    return waitFor(() => replies()[before], { what: 'pm 답' });
  };

  const first = await ask([
    '본문 첫 줄',
    `[[첨부: ${inside}]]`,
    '본문 둘째 줄',
    `  [[첨부: ${outside}]]  `,
    `[[첨부: ${missing}]]`,
    `[[첨부: ${traversal}]]`,
    `[[첨부: ${big}]]`,
    '[[첨부: rel.txt]]',
    `[[첨부: ${sub}]]`,
  ].join('\n'));
  assert.equal(first.text, [
    '본문 첫 줄',
    '본문 둘째 줄',
    `첨부 실패: ${outside} (작업 폴더 밖이다)`,
    `첨부 실패: ${missing} (없는 파일이다)`,
    `첨부 실패: ${traversal} (작업 폴더 밖이다)`,
    `첨부 실패: ${big} (25MB를 넘는다)`,
    '첨부 실패: rel.txt (절대 경로가 아니다)',
    `첨부 실패: ${sub} (일반 파일이 아니다)`,
  ].join('\n'));
  assert.equal(first.files.length, 1);
  assert.deepEqual({ name: first.files[0].name, size: first.files[0].size }, { name: '결과.txt', size: Buffer.byteLength('결과 내용') });
  assert.equal(readFileSync(join(dir, 'files', first.files[0].id, '결과.txt'), 'utf8'), '결과 내용');

  const many = Array.from({ length: 11 }, (_, i) => join(workdir, `f${i}.txt`));
  for (const p of many) writeFileSync(p, p);
  const limited = await ask(many.map((p) => `[[첨부: ${p}]]`).join('\n'));
  assert.equal(limited.files.length, 10);
  assert.equal(limited.text, `첨부 실패: ${many[10]} (10개를 넘는다)`);

  const only = await ask(`[[첨부: ${inside}]]`);
  assert.deepEqual([only.text, only.files.length], ['', 1]);
  assert.notEqual(only.files[0].id, first.files[0].id);
});
