// 쓰던 글: 자리마다 따로 두기, 비우기, 채널 이름 바꾸기·삭제.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { draftBox } from '../public/drafts.js';

test('쓰던 글은 그 채널에서만 보이고, 돌아오면 다시 보인다', () => {
  const box = draftBox();
  assert.equal(box.move('a', null), null);
  assert.equal(box.move('b', 'a에서 쓰던 글'), null);
  assert.equal(box.move('a', 'b 글'), 'a에서 쓰던 글');
  assert.equal(box.move('b', null), 'b 글'); // a는 지우고(보냄) 떠났다
  assert.equal(box.move('a', 'b 글'), null);
});

test('채널 이름을 바꾸면 따라가고(두 번 불려도 된다), 지우면 사라진다', () => {
  const box = draftBox();
  box.move('a', null);
  box.move('b', '글');
  for (let i = 0; i < 2; i += 1) box.rename('a', 'a2');
  assert.equal(box.move('a2', 'b 글'), '글');
  box.rename('a2', 'a3'); // 보고 있는 채널
  assert.equal(box.place, 'a3');
  box.move('b', '새 글');
  assert.equal(box.move('a3', null), '새 글');
  box.move('b', '새 글');
  box.drop('a3');
  assert.equal(box.move('a3', null), null);
});
