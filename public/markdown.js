// 마크다운 본문을 나무로 바꾼다. 마디는 글자이거나 {tag, children, href?, start?}이고, 화면(app.js)이 textContent로만 그린다.
// HTML은 글자로 두고, 링크는 http·https만 만든다. 글자는 버리지 않으므로 표시가 아닌 것은 친 그대로 보인다.
// 역슬래시로 표시를 막는 문법은 없다(Windows 경로 C:\_a가 깨지지 않게).
const MAX_DEPTH = 8; // 인용·목록·강조를 이보다 깊이 겹치면 안쪽은 글자로 둔다
const FENCE = /^\s*(`{3,}|~{3,})([^`]*)$/;
const HEADING = /^(#{1,6})\s+(\S.*)$/;
const RULE = /^(?:-{3,}|\*{3,}|_{3,})$/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])(\s+)(\S.*)$/;
const QUOTE = /^\s*> ?/;
const INLINE = new RegExp([
  '(?<!`)(?<tick>`+)(?!`)(?<code>.+?)(?<!`)\\k<tick>(?!`)',
  '!?\\[(?<label>[^\\[\\]\\n]+)\\]\\((?<href>https?:\\/\\/(?:[^\\s()]|\\([^\\s()]*\\))+)\\)',
  '(?<url>https?:\\/\\/[!#-;=?-~]+(?<![.,;:!?\'*~)\\]}|]))',
  '\\*\\*(?=\\S)(?<strong>.+?)(?<=\\S)\\*\\*(?!\\*)',
  '~~(?=\\S)(?<del>.+?)(?<=\\S)~~',
  // 앞이 공백·괄호·따옴표일 때만 기울임이다(src/*.mjs, 2*3, snake_case는 글자).
  '(?<![^\\s("\'\\[])\\*(?=[^\\s*])(?<em>[^*\\n]*[^\\s*])\\*(?![\\w*])',
  '(?<![^\\s("\'\\[])_(?=[^\\s_])(?<em2>[^_\\n]*[^\\s_])_(?![\\p{L}\\p{N}_])',
].join('|'), 'gu');

export function parseInline(text, depth = 0) {
  if (depth > MAX_DEPTH) return [text];
  const out = [];
  let last = 0;
  for (const m of text.matchAll(INLINE)) {
    const g = m.groups;
    if (m.index > last) out.push(text.slice(last, m.index));
    last = m.index + m[0].length;
    if (g.code !== undefined) out.push({ tag: 'code', children: [g.code] });
    else if (g.href !== undefined) out.push({ tag: 'a', href: g.href, children: [g.label] });
    else if (g.url !== undefined) out.push({ tag: 'a', href: g.url, children: [g.url] });
    else {
      const tag = g.strong !== undefined ? 'strong' : g.del !== undefined ? 'del' : 'em';
      out.push({ tag, children: parseInline(g.strong ?? g.del ?? g.em ?? g.em2, depth + 1) });
    }
  }
  if (last < text.length) out.push(text.slice(last));
  return out;
}

// 표의 한 줄을 칸으로 나눈다. 칸 안의 |는 \|로 적는다.
function cells(line) {
  const parts = line.trim().split(/(?<!\\)\|/).map((c) => c.trim().replaceAll('\\|', '|'));
  if (parts[0] === '') parts.shift();
  if (parts.at(-1) === '') parts.pop();
  return parts;
}
const isTable = (head, rule) => head.includes('|') && rule !== undefined && rule.includes('-')
  && cells(rule).every((c) => /^:?-+:?$/.test(c)) && cells(head).length === cells(rule).length;
const isRule = (line) => RULE.test(line.trim().replaceAll(' ', ''));

export function parseMarkdown(text) {
  return blocks(text.replaceAll('\r\n', '\n').split('\n'), 0);
}

function blocks(lines, depth) {
  if (depth > MAX_DEPTH) return [{ tag: 'p', children: [lines.join('\n')] }];
  const out = [];
  let para = [];
  const flush = () => {
    if (para.length) out.push({ tag: 'p', children: parseInline(para.join('\n')) });
    para = [];
  };
  const add = (node) => {
    flush();
    out.push(node);
  };
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      flush();
      i += 1;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const indent = line.length - line.trimStart().length;
      const closes = (l) => l.trim().length >= fence[1].length && l.trim() === fence[1][0].repeat(l.trim().length);
      const body = [];
      for (i += 1; i < lines.length && !closes(lines[i]); i += 1) body.push(lines[i].slice(Math.min(indent, lines[i].length - lines[i].trimStart().length)));
      i += 1;
      add({ tag: 'pre', children: [{ tag: 'code', children: [body.join('\n')] }] });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      add({ tag: `h${heading[1].length}`, children: parseInline(heading[2]) });
      i += 1;
      continue;
    }
    if (isRule(line)) {
      add({ tag: 'hr', children: [] });
      i += 1;
      continue;
    }
    if (QUOTE.test(line)) {
      const body = [];
      for (; i < lines.length && QUOTE.test(lines[i]); i += 1) body.push(lines[i].replace(QUOTE, ''));
      add({ tag: 'blockquote', children: blocks(body, depth + 1) });
      continue;
    }
    if (ITEM.test(line)) {
      flush();
      const [node, next] = list(lines, i, depth);
      out.push(node);
      i = next;
      continue;
    }
    if (isTable(line, lines[i + 1])) {
      const head = cells(line);
      const row = (tag, values) => ({ tag: 'tr', children: head.map((_, n) => ({ tag, children: parseInline(values[n] ?? '') })) });
      const body = [];
      for (i += 2; i < lines.length && lines[i].includes('|'); i += 1) body.push(row('td', cells(lines[i])));
      add({ tag: 'table', children: [{ tag: 'thead', children: [row('th', head)] }, { tag: 'tbody', children: body }] });
      continue;
    }
    para.push(line);
    i += 1;
  }
  flush();
  return out;
}

// lines[i]에서 시작하는 목록 하나와 그 다음 줄 번호. 더 들여 쓴 줄은 그 항목에 든다(안쪽 목록·코드).
function list(lines, i, depth) {
  const [, indent, first] = ITEM.exec(lines[i]);
  const kind = (marker) => (/\d/.test(marker) ? marker.at(-1) : marker);
  const deeper = (l) => l.length - l.trimStart().length > indent.length;
  const items = [];
  while (i < lines.length) {
    const m = ITEM.exec(lines[i]);
    if (!m || m[1].length > indent.length || kind(m[2]) !== kind(first) || isRule(lines[i])) break;
    const width = m[1].length + m[2].length + m[3].length;
    const body = [m[4]];
    i += 1;
    for (;;) {
      // 빈 줄은 뒤에 이 항목에 드는 줄이 이어질 때만 항목 안이다. 항목 사이의 빈 줄은 건너뛴다.
      let next = i;
      while (next < lines.length && !lines[next].trim()) next += 1;
      if (next === lines.length || !deeper(lines[next])) {
        if (next < lines.length && ITEM.test(lines[next])) i = next;
        break;
      }
      for (; i < next; i += 1) body.push('');
      body.push(lines[i].slice(Math.min(width, lines[i].length - lines[i].trimStart().length)));
      i += 1;
    }
    const [head, ...rest] = blocks(body, depth + 1);
    items.push({ tag: 'li', children: head.tag === 'p' ? [...head.children, ...rest] : [head, ...rest] });
  }
  return [/\d/.test(first) ? { tag: 'ol', start: parseInt(first, 10), children: items } : { tag: 'ul', children: items }, i];
}
