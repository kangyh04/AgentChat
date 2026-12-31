// 마크다운 나누기: 블록·인라인, 표시가 아닌 글자는 그대로, 위험한 입력(HTML·javascript:·깊은 겹침·긴 반복).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseInline, parseMarkdown } from '../public/markdown.js';

const n = (tag, ...children) => ({ tag, children });
const link = (href, label = href) => ({ tag: 'a', href, children: [label] });

test('블록: 제목·문단·구분선·인용·코드', () => {
  assert.deepEqual(parseMarkdown('## 제목\n첫 줄\n둘째 줄\n\n---\n> 인용\n> - 항목\n끝'), [
    n('h2', '제목'), n('p', '첫 줄\n둘째 줄'), n('hr'), n('blockquote', n('p', '인용'), n('ul', n('li', '항목'))), n('p', '끝'),
  ]);
  assert.deepEqual(parseMarkdown('앞\n```js\nconst a = `**b**`;\n\n  # 그대로\n```\n뒤'), [
    n('p', '앞'), n('pre', n('code', 'const a = `**b**`;\n\n  # 그대로')), n('p', '뒤'),
  ]);
  assert.deepEqual(parseMarkdown('```\n닫지 않은 코드'), [n('pre', n('code', '닫지 않은 코드'))]);
});

test('목록: 겹친 목록, 빈 줄을 사이에 둔 번호, 시작 번호, 항목 안 코드', () => {
  assert.deepEqual(parseMarkdown('- 하나\n  - 안쪽\n- 둘\n  이어서\n\n문단'), [
    n('ul', n('li', '하나', n('ul', n('li', '안쪽'))), n('li', '둘\n이어서')), n('p', '문단'),
  ]);
  assert.deepEqual(parseMarkdown('3. 셋\n\n4. 넷\n   ```\n   x\n   ```'), [
    { tag: 'ol', start: 3, children: [n('li', '셋'), n('li', '넷', n('pre', n('code', 'x')))] },
  ]);
});

test('표: 칸 수를 머리에 맞추고 \\|는 글자다. 구분 줄이 없으면 표가 아니다', () => {
  assert.deepEqual(parseMarkdown('| a | b |\n|---|:-:|\n| `x \\| y` | **2** | 3 |\n| 1 |'), [
    n('table', n('thead', n('tr', n('th', 'a'), n('th', 'b'))), n('tbody',
      n('tr', n('td', n('code', 'x | y')), n('td', n('strong', '2'))),
      n('tr', n('td', '1'), n('td')))),
  ]);
  assert.deepEqual(parseMarkdown('a | b\nc | d'), [n('p', 'a | b\nc | d')]);
});

test('인라인: 굵게·기울임·취소선·코드·링크·주소', () => {
  assert.deepEqual(parseInline('**굵게 *안***는 *기울임*은 ~~취소~~ `a*b*`'), [
    n('strong', '굵게 ', n('em', '안')), '는 ', n('em', '기울임'), '은 ', n('del', '취소'), ' ', n('code', 'a*b*'),
  ]);
  assert.deepEqual(parseInline('[문서](https://a.com/b_(c))와 https://a.com/x?y=1에서, (https://b.com).'), [
    link('https://a.com/b_(c)', '문서'), '와 ', link('https://a.com/x?y=1'), '에서, (', link('https://b.com'), ').',
  ]);
});

test('표시가 아닌 것은 친 그대로 둔다', () => {
  for (const text of ['src/*.mjs, test/*.mjs', '2*3*4', 'snake_case_name __init__.py', 'C:\\_a\\*b', '#132 글', '#태그', '@pm @all', '<b>x</b><script>', '[x](javascript:alert(1))', '별표 * 하나 * 둘', '`닫지 않음']) {
    assert.deepEqual(parseMarkdown(text), [n('p', text)], text);
  }
});

test('깊은 겹침과 긴 반복도 멈추지 않고 끝난다', () => {
  const size = 20000; // 글 하나의 최대 길이
  for (const unit of ['>', '- ', '*', '**a ', '`', '``a`', '[', '~~', '_a', '|', ' ', '\n', '- a\n', '- a\n\n', 'http://', '**a** ']) {
    for (const head of ['', '- a\n']) {
      const at = performance.now();
      parseMarkdown(`${head}${unit.repeat(size / unit.length)}x`);
      assert.ok(performance.now() - at < 2000, `${JSON.stringify(head + unit)}: ${Math.round(performance.now() - at)}ms`);
    }
  }
});
