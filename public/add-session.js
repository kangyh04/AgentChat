// 채널 참가자 목록과 세션 추가 대화 상자의 계산(화면과 시험이 같이 쓴다).

// 이 채널의 참가자 [id, 계정] 목록. 사람(모든 채널을 본다)이 먼저, 그다음 이 채널의 AI. 각각 이름순.
export const participants = (members, channel, lang) => Object.entries(members)
  .filter(([, m]) => m.kind === 'human' || m.channels.includes(channel))
  .sort(([, a], [, b]) => (b.kind === 'human') - (a.kind === 'human') || a.name.localeCompare(b.name, lang));

// 이 채널에 아직 없는 AI 계정 [id, 계정] 목록. 설정 순서를 따른다.
export const addCandidates = (members, channel) => Object.entries(members).filter(([, m]) => m.kind === 'ai' && !m.channels.includes(channel));

// 고른 id를 하나씩 차례로 넣는다. 실패해도 나머지는 계속하고, 실패한 것만 {id, error}로 돌려준다.
export async function addInOrder(ids, add) {
  const failed = [];
  for (const id of ids) {
    try {
      await add(id);
    } catch (err) {
      failed.push({ id, error: err.message });
    }
  }
  return failed;
}
