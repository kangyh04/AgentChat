// 허용 도구 입력을 항목으로 나눈다. 공백·쉼표·줄바꿈으로 나누되 괄호 안은 나누지 않는다(Bash(git status:*)는 한 항목).
export function splitTools(text) {
  const tools = [];
  let current = '';
  let depth = 0;
  for (const ch of text) {
    if (ch === '(') depth += 1;
    if (ch === ')' && depth > 0) depth -= 1;
    if (depth === 0 && /[\s,]/.test(ch)) {
      if (current) tools.push(current);
      current = '';
    } else {
      current += ch;
    }
  }
  if (current) tools.push(current);
  return tools;
}
