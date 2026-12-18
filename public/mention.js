// @ 멘션 목록의 계산: 커서 앞 @조각, 부를 수 있는 대상, 거르기, 바꿔 넣기(화면과 시험이 같이 쓴다).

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
