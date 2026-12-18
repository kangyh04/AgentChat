// 문구 사전(public/i18n.js), 오류 응답의 code·X-Lang, 앱 알림 글의 notice.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { LANGS, MESSAGES, pickLang, t } from '../public/i18n.js';
import { api, makeDataDir, raw, say, start, waitFor } from '../testkit/helpers.mjs';

const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');
const placeholders = (text) => [...new Set([...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]))].sort();

test('사전: 세 언어의 키 집합이 같고, 문구마다 자리 표시 이름이 같다', () => {
  const keys = Object.keys(MESSAGES.ko).sort();
  assert.deepEqual(LANGS, ['ko', 'ja', 'en']);
  for (const lang of LANGS) {
    assert.deepEqual(Object.keys(MESSAGES[lang]).sort(), keys, lang);
    for (const key of keys) assert.deepEqual(placeholders(MESSAGES[lang][key]), placeholders(MESSAGES.ko[key]), `${lang} ${key}`);
  }
});

test('사전: 코드·화면이 글자 그대로 쓰는 키는 모두 있다, t는 없는 키·값을 던진다', () => {
  const used = new Set();
  for (const file of ['../src/server.mjs', '../src/store.mjs', '../src/exe.mjs']) {
    for (const [, code] of read(file).matchAll(/(?:fail\(\d+, |CodedError\()'(\w+)'/g)) used.add(`err.${code}`);
  }
  for (const file of ['../src/server.mjs', '../src/runners.mjs']) for (const [, code] of read(file).matchAll(/notice: \{ code: '(\w+)'/g)) used.add(`notice.${code}`);
  for (const [, key] of read('../public/index.html').matchAll(/data-i18n(?:-[\w-]+)?="([\w.]+)"/g)) used.add(key);
  for (const [, key] of read('../public/app.js').matchAll(/\btr\('([\w.]+)'/g)) used.add(key);
  assert.ok(used.size > 100, `${used.size}개`);
  for (const key of used) assert.ok(Object.hasOwn(MESSAGES.ko, key), key);

  assert.equal(t('en', 'threadTitle', { id: 3 }), 'Thread #3');
  assert.throws(() => t('en', 'nope'), /없는 문구/);
  assert.throws(() => t('ko', 'threadTitle'), /id 값이 없다/);
  assert.throws(() => t('fr', 'threadTitle', { id: 3 }), /없는 문구/);
});

test('화면 언어: 로캘 목록에서 처음 나오는 ko·ja·en, 없으면 en', () => {
  assert.equal(pickLang(['fr-FR', 'ja-JP', 'ko-KR']), 'ja');
  assert.equal(pickLang(['ko', 'en']), 'ko');
  assert.equal(pickLang(['JA-JP']), 'ja');
  assert.equal(pickLang(['fr', 'de']), 'en');
  assert.equal(pickLang([]), 'en');
});

test('오류 응답: {error, code, params}, error는 X-Lang 언어이고 헤더가 없거나 모르는 값이면 ko', async (ctx) => {
  const { dir } = makeDataDir();
  const app = await start(dir);
  ctx.after(() => app.close());
  const params = { re: '/^[a-z0-9-]{1,40}$/' };
  const expected = {
    ko: '채널 이름은 /^[a-z0-9-]{1,40}$/ 형식이어야 한다',
    ja: 'チャンネル名は /^[a-z0-9-]{1,40}$/ の形式にしてください',
    en: 'Channel names must match /^[a-z0-9-]{1,40}$/',
  };
  for (const [header, lang] of [[undefined, 'ko'], ['ko', 'ko'], ['ja', 'ja'], ['en', 'en'], ['fr', 'ko'], ['EN', 'ko']]) {
    const res = await raw(app, {
      method: 'POST',
      path: '/api/channels',
      headers: { 'Content-Type': 'application/json', 'X-Human-Key': app.key, ...(header ? { 'X-Lang': header } : {}) },
      body: JSON.stringify({ name: 'Bad Name' }),
    });
    assert.equal(res.status, 400);
    assert.deepEqual(res.json, { error: expected[lang], code: 'channelName', params }, String(header));
  }

  // 계정·설정 검증 오류(PUT /api/members 400)와 키 오류(403)도 코드가 붙는다.
  const put = await raw(app, {
    method: 'PUT',
    path: '/api/members/bot',
    headers: { 'Content-Type': 'application/json', 'X-Human-Key': app.key, 'X-Lang': 'en' },
    body: JSON.stringify({ name: '봇', kind: 'ai', runner: 'ollama', ollamaUrl: 'http://127.0.0.1:9' }),
  });
  assert.equal(put.status, 400);
  assert.deepEqual(put.json, { error: 'members.bot.model: Required', code: 'memberModelMissing', params: { at: 'members.bot' } });
  const denied = await raw(app, { method: 'POST', path: '/api/channels', headers: { 'Content-Type': 'application/json', 'X-Lang': 'ja' }, body: '{}' });
  assert.deepEqual([denied.status, denied.json], [403, { error: 'ユーザーキーが正しくありません', code: 'humanKey', params: {} }]);
  const missing = await raw(app, { path: '/api/nope' });
  assert.deepEqual([missing.status, missing.json], [404, { error: '없는 경로다', code: 'notFound', params: {} }]);
});

test('앱 알림 글: notice {code, params}와 한국어 text를 함께 저장하고, notice가 없는 옛 글은 그대로 나간다', async (ctx) => {
  const { dir } = makeDataDir({ ext2: { name: '외부2', kind: 'ai', runner: 'external', channels: [] } });
  const old = { id: 1, ts: '2026-01-01T00:00:00.000Z', channel: 'general', thread: null, author: 'system', kind: 'system', text: '옛 알림', mentions: [], wake: true };
  writeFileSync(join(dir, 'messages.jsonl'), `${JSON.stringify(old)}\n`);
  const app = await start(dir);
  ctx.after(() => app.close());

  // 채널 밖 멘션
  const root = await say(app, '@ext2 봐');
  const outside = app.store.messages.at(-1);
  assert.deepEqual(outside.notice, { code: 'outsideMention', params: { names: '외부2', channel: 'general' } });
  assert.equal(outside.text, '외부2은(는) #general에 없어 부르지 않았다. 채널 화면에서 세션을 추가한다.');
  assert.equal(t('en', `notice.${outside.notice.code}`, outside.notice.params), 'Didn’t call 외부2: not in #general. Add the session from the channel header.');

  // 실행 실패(가짜 claude가 오류 결과를 낸다)
  await api(app, 'POST', '/api/members/pm/enable', {}, { key: app.key });
  const failRoot = await say(app, '@pm MODE=error');
  const failed = await waitFor(() => app.store.messages.find((m) => m.thread === failRoot.id && m.author === 'system'), { what: '실행 실패 알림' });
  assert.deepEqual(failed.notice, { code: 'runFailed', params: { name: 'PM', error: '오류 결과: 가짜 오류' } });
  assert.equal(failed.text, 'PM 실행 실패: 오류 결과: 가짜 오류');

  // 저장 파일·API에 그대로 남고, 옛 글에는 notice가 생기지 않는다.
  const saved = readFileSync(join(dir, 'messages.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(saved.filter((m) => m.notice).map((m) => m.notice.code), ['outsideMention', 'runFailed']);
  const thread = (await raw(app, { path: `/api/messages?channel=general&thread=${root.id}` })).json;
  assert.deepEqual(thread.at(-1).notice, outside.notice);
  const top = (await raw(app, { path: '/api/messages?channel=general' })).json;
  assert.deepEqual(top[0], { ...old, replies: 0 });

  // 사람·AI 글에는 notice가 없다. external AI가 본문에 notice를 넣어도 저장하지 않는다.
  assert.equal(Object.hasOwn(root, 'notice'), false);
  const ext = await api(app, 'POST', '/api/messages', { author: 'ext', channel: 'general', text: '안녕', notice: { code: 'runFailed', params: { name: 'x', error: 'y' } } });
  assert.equal(ext.status, 201);
  assert.equal(Object.hasOwn(ext.json, 'notice'), false);
});
