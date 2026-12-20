// @ 멘션 목록의 계산(public/mention.js)과 컨텍스트 표시 숫자(public/tools.js), 그 문구.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LANGS, MESSAGES, t } from '../public/i18n.js';
import { filterMentions, insertMention, mentionCandidates, mentionQuery, splitRefs, updateUnread } from '../public/mention.js';
import { contextFigures } from '../public/tools.js';

test('mentionQuery: 글 처음이나 공백 바로 뒤의 @부터 커서까지, 공백·메일 주소·커서 뒤는 아니다', () => {
  assert.deepEqual(mentionQuery('@', 1), { start: 0, query: '' });
  assert.deepEqual(mentionQuery('안녕 @p', 5), { start: 3, query: 'p' });
  assert.deepEqual(mentionQuery('줄\n@기획', 5), { start: 2, query: '기획' });
  assert.deepEqual(mentionQuery('@pm 하고 @ar 뒤', 10), { start: 7, query: 'ar' });
  assert.equal(mentionQuery('@pm ', 4), null); // 공백을 치면 닫는다
  assert.equal(mentionQuery('me@pm', 5), null); // 메일 주소
  assert.equal(mentionQuery('안녕', 2), null);
  assert.equal(mentionQuery('@@', 2), null);
  // 커서가 @조각 가운데에 있으면 커서 앞까지만 본다
  assert.deepEqual(mentionQuery('@pmx 끝', 3), { start: 0, query: 'pm' });
  assert.equal(mentionQuery('a @pm', 1), null);
});

const members = {
  me: { name: '사용자', kind: 'human' },
  boss: { name: 'Boss', kind: 'human' },
  pm: { name: 'PM', kind: 'ai', runner: 'claude', channels: ['general'] },
  plan: { name: '기획', kind: 'ai', runner: 'claude', channels: ['general', 'other'] },
  art: { name: '아트', kind: 'ai', runner: 'claude', channels: ['other'] },
  ext: { name: '외부', kind: 'ai', runner: 'external', channels: ['general'] },
};

test('mentionCandidates: 채널 AI, 사람(글쓴이 제외), 채널 AI가 있으면 all. 채널에 없는 AI는 넣지 않는다', () => {
  const ids = (list) => list.map((c) => c.id);
  assert.deepEqual(ids(mentionCandidates(members, 'general', 'me')), ['pm', 'plan', 'ext', 'boss', 'all']);
  assert.deepEqual(ids(mentionCandidates(members, 'other', 'boss')), ['plan', 'art', 'me', 'all']);
  assert.equal(mentionCandidates(members, 'general', 'me')[0].member, members.pm);
  assert.equal(mentionCandidates(members, 'general', 'me').at(-1).member, null);
  assert.deepEqual(ids(mentionCandidates(members, 'empty', 'me')), ['boss']); // 채널 AI가 없으면 all도 없다
});

test('filterMentions: id·이름 앞부분(대소문자 무시), 맞는 것이 없으면 빈 목록', () => {
  const all = mentionCandidates(members, 'general', 'me');
  const ids = (q) => filterMentions(all, q).map((c) => c.id);
  assert.deepEqual(ids(''), ['pm', 'plan', 'ext', 'boss', 'all']);
  assert.deepEqual(ids('p'), ['pm', 'plan']);
  assert.deepEqual(ids('PL'), ['plan']);
  assert.deepEqual(ids('기'), ['plan']);
  assert.deepEqual(ids('bo'), ['boss']);
  assert.deepEqual(ids('외'), ['ext']);
  assert.deepEqual(ids('a'), ['all']);
  assert.deepEqual(ids('mx'), []);
  assert.deepEqual(ids('m'), []); // 이름·id의 가운데는 맞추지 않는다
});

test('insertMention: 친 @조각을 `@<id> `로 바꾸고 커서를 그 뒤에 둔다', () => {
  assert.deepEqual(insertMention('@p', 0, 2, 'pm'), { text: '@pm ', caret: 4 });
  assert.deepEqual(insertMention('안녕 @기 뒤', 3, 5, 'plan'), { text: '안녕 @plan  뒤', caret: 9 });
  assert.deepEqual(insertMention('a @', 2, 3, 'all'), { text: 'a @all ', caret: 7 });
});

test('splitRefs: 앞선 글 번호만 나누고, 자기 번호 이상·색·주소·이어진 글자는 글자로 둔다', () => {
  assert.deepEqual(splitRefs('인수인계 읽기(#132)는 #5와', 200), ['인수인계 읽기(', 132, ')는 ', 5, '와']);
  assert.deepEqual(splitRefs('#1#2', 9), ['', 1, '#2']);
  for (const text of ['없음', '#200', '#201', '#333333', '#0', '#012', '#12ab', 'a#12', '&#12;', 'http://x/#12', '#tech']) assert.deepEqual(splitRefs(text, 200), [text], text);
});

test('updateUnread: 새 멘션을 한 번만 더하고 drop에 걸린 것을 빼며, 위치만 남긴다', () => {
  const a = { id: 1, channel: 'general', thread: null };
  const b = { id: 2, channel: 'other', thread: 1 };
  assert.deepEqual(updateUnread([a], [{ ...a, text: '본문' }, { ...b, text: '본문' }], () => false), [a, b]);
  assert.deepEqual(updateUnread([a, b], [], (m) => m.channel === 'other'), [a]);
  assert.deepEqual(updateUnread([], [b], () => true), []);
});

test('contextFigures: 퍼센트 소수 한 자리, 토큰 수는 k·M으로 줄인다', () => {
  assert.deepEqual(contextFigures({ used: 37884, window: 1000000 }), { percent: '3.8', used: '37.9k', window: '1M' });
  assert.deepEqual(contextFigures({ used: 150000, window: 200000 }), { percent: '75.0', used: '150k', window: '200k' });
  assert.deepEqual(contextFigures({ used: 999, window: 1000 }), { percent: '99.9', used: '999', window: '1k' });
  assert.deepEqual(contextFigures({ used: 1234567, window: 2000000 }), { percent: '61.7', used: '1.2M', window: '2M' });
  assert.equal(t('ko', 'context', contextFigures({ used: 37884, window: 1000000 })), '컨텍스트 3.8% · 37.9k / 1M');
});

test('문구: 멘션 목록·컨텍스트 문구가 세 언어에 있다(화면이 키를 조합해 쓰는 kind.* 포함)', () => {
  for (const lang of LANGS) {
    for (const key of ['mentionList', 'mentionAll', 'context', 'contextNone', 'kind.human', 'kind.ai']) assert.ok(Object.hasOwn(MESSAGES[lang], key), `${lang} ${key}`);
  }
});
