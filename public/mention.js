// @ 멘션 목록의 계산: 커서 앞 @조각, 부를 수 있는 대상, 거르기, 바꿔 넣기. 글 번호(#132) 나누기와 안 읽은 멘션 계산도 있다(화면과 시험이 같이 쓴다).

// 커서 앞이 (글 처음이나 공백 바로 뒤의) @와 공백 없는 글자들이면 {start: @ 위치, query: @ 뒤 글자}, 아니면 null.
export function mentionQuery(text, caret) {
  const m = /(?:^|\s)@([^\s@]*)$/.exec(text.slice(0, caret));
  return m ? { start: caret - m[1].length - 1, query: m[1] } : null;
}

// 부를 수 있는 대상 {id, member}: 그 채널의 AI, 사람(지금 글쓴이 제외), 채널 AI가 있으면 all(member null).
export function mentionCandidates(members, channel, author) {
  const entries = Object.entries(members);
  const ais = entries.filter(([, m]) => m.kind === 'ai' && m.channels.includes(channel));
  const humans = entries.filter(([id, m]) => m.kind === 'human' && id !== author);
  return [...ais, ...humans].map(([id, member]) => ({ id, member })).concat(ais.length ? [{ id: 'all', member: null }] : []);
}

// id나 이름이 query로 시작하는 대상(대소문자 무시).
export function filterMentions(candidates, query) {
  const q = query.toLowerCase();
  return candidates.filter((c) => c.id.toLowerCase().startsWith(q) || Boolean(c.member?.name.toLowerCase().startsWith(q)));
}

// start~caret(친 @조각)을 `@<id> `로 바꾼 글과 그 뒤 커서 위치.
export function insertMention(text, start, caret, id) {
  const inserted = `@${id} `;
  return { text: text.slice(0, start) + inserted + text.slice(caret), caret: start + inserted.length };
}

// 글 id의 본문을 글자와 글 번호로 나눈다: '앞 #132 뒤' → ['앞 ', 132, ' 뒤'].
// 글은 앞서 쓴 글만 가리킬 수 있어, 자기 번호 이상은(#333333 같은 색도) 글자로 둔다.
export function splitRefs(text, id) {
  const parts = [];
  let last = 0;
  for (const m of text.matchAll(/(?<![\w&#/])#([1-9]\d*)(?!\w)/g)) {
    const ref = Number(m[1]);
    if (ref >= id) continue;
    parts.push(text.slice(last, m.index), ref);
    last = m.index + m[0].length;
  }
  return [...parts, text.slice(last)];
}

// 안 읽은 멘션에 새 멘션을 더하고(같은 글은 하나), drop이 참인 것(읽은 글·없어진 채널)을 뺀다.
export function updateUnread(unread, added, drop) {
  const ids = new Set(unread.map((m) => m.id));
  return [...unread, ...added.filter((m) => !ids.has(m.id))].filter((m) => !drop(m)).map(({ id, channel, thread }) => ({ id, channel, thread }));
}
