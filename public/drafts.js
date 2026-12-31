// 글쓰기 칸 하나의 쓰던 글을 자리(채널 이름, 스레드 번호)마다 따로 둔다. 메모리에만 둔다.
export function draftBox() {
  const saved = new Map();
  let place = null;
  return {
    get place() {
      return place;
    },
    // 지금 자리의 글(current, 쓰던 것이 없으면 null)을 두고 next로 옮긴다. next에 두었던 글이나 null을 돌려준다.
    move(next, current) {
      if (current === null) saved.delete(place);
      else saved.set(place, current);
      place = next;
      return saved.get(next) ?? null;
    },
    drop(from) {
      saved.delete(from);
    },
    rename(from, to) {
      if (saved.has(from)) saved.set(to, saved.get(from));
      saved.delete(from);
      if (place === from) place = to;
    },
  };
}
