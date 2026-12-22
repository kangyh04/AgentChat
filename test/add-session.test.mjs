// 채널 참가자 목록과 세션 추가 대화 상자의 계산(public/add-session.js)과 그 문구.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LANGS, MESSAGES } from '../public/i18n.js';
import { addCandidates, addInOrder, participants } from '../public/add-session.js';

test('addCandidates: 이 채널에 없는 AI 계정만(external 포함, 사람 제외), 설정 순서', () => {
  const members = {
    me: { name: '사용자', kind: 'human' },
    pm: { name: 'PM', kind: 'ai', runner: 'claude', channels: ['general', 'other'] },
    art: { name: '아트', kind: 'ai', runner: 'claude', channels: ['other'] },
    ext: { name: '외부', kind: 'ai', runner: 'external', channels: [] },
    bot: { name: '봇', kind: 'ai', runner: 'ollama', channels: ['general'] },
  };
  assert.deepEqual(addCandidates(members, 'general').map(([id]) => id), ['art', 'ext']);
  assert.deepEqual(addCandidates(members, 'other').map(([id]) => id), ['ext', 'bot']);
  assert.equal(addCandidates(members, 'general')[0][1], members.art);
  assert.deepEqual(addCandidates({ me: members.me, pm: members.pm }, 'general'), []);
});

test('participants: 사람이 먼저, 그다음 이 채널의 AI만, 각각 이름순', () => {
  const members = {
    z: { name: 'story', kind: 'ai', runner: 'external', channels: ['general'] },
    a: { name: 'PM', kind: 'ai', runner: 'external', channels: ['general'] },
    out: { name: 'aaa', kind: 'ai', runner: 'external', channels: ['other'] },
    b: { name: 'art', kind: 'ai', runner: 'external', channels: ['general'] },
    me: { name: '사용자', kind: 'human' },
    boss: { name: '관리자', kind: 'human' },
  };
  for (const lang of LANGS) assert.deepEqual(participants(members, 'general', lang).map(([id]) => id), ['boss', 'me', 'b', 'a', 'z'], lang);
});

test('addInOrder: 하나씩 차례로 넣고, 실패해도 나머지를 넣고, 실패한 것만 돌려준다', async () => {
  const log = [];
  let running = 0;
  const add = async (id) => {
    running += 1;
    assert.equal(running, 1, '동시에 둘을 보내지 않는다');
    log.push(id);
    await new Promise((resolve) => setTimeout(resolve, 5));
    running -= 1;
    if (id === 'b' || id === 'd') throw new Error(`${id} 실패`);
  };
  assert.deepEqual(await addInOrder(['a', 'b', 'c', 'd'], add), [{ id: 'b', error: 'b 실패' }, { id: 'd', error: 'd 실패' }]);
  assert.deepEqual(log, ['a', 'b', 'c', 'd']);
  assert.deepEqual(await addInOrder([], add), []);
});

test('문구: 대화 상자의 추가 버튼(수 세기)과 제목이 세 언어에 있다', () => {
  for (const lang of LANGS) {
    for (const key of ['addCount.one', 'addCount.other', 'addSessionTitle', 'cancel', 'addSession', 'noSessionToAdd']) assert.ok(Object.hasOwn(MESSAGES[lang], key), `${lang} ${key}`);
  }
});
