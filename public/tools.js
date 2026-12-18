// 허용 도구: 입력 나누기, 양식(프리셋·체크박스·고급 칸)과 allowedTools 배열 사이 오가기, 세션 요약 표시(능력·컨텍스트) 계산.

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

const READ = ['Read', 'Glob', 'Grep', 'Skill'];
const GIT_STATUS = ['Bash(git status:*)', 'Bash(git diff:*)', 'Bash(git log:*)'];

// 프리셋 이름은 저장하지 않는다. 배열이 프리셋과 같으면(순서 무관) 그 프리셋으로 보인다.
export const PRESETS = {
  read: READ,
  docs: [...READ, 'Write', 'Edit'],
  code: [...READ, ...GIT_STATUS],
  web: [...READ, 'WebFetch', 'WebSearch'],
};

// 체크박스 하나가 항목 여럿일 수 있다(git 상태 보기). change 묶음은 파일을 바꾸거나 명령을 실행한다.
export const TOOL_BOXES = [
  { key: 'Read', group: 'read', tools: ['Read'] },
  { key: 'Glob', group: 'read', tools: ['Glob'] },
  { key: 'Grep', group: 'read', tools: ['Grep'] },
  { key: 'Skill', group: 'read', tools: ['Skill'] },
  { key: 'WebFetch', group: 'read', tools: ['WebFetch'] },
  { key: 'WebSearch', group: 'read', tools: ['WebSearch'] },
  { key: 'Write', group: 'change', tools: ['Write'] },
  { key: 'Edit', group: 'change', tools: ['Edit'] },
  { key: 'git', group: 'change', tools: GIT_STATUS },
  { key: 'Agent', group: 'change', tools: ['Agent'] },
];

// 배열 → 체크할 상자와 체크박스로 나타낼 수 없는 나머지(고급 칸). 상자의 항목이 모두 있을 때만 체크한다.
export function toolsToForm(tools) {
  const checked = TOOL_BOXES.filter((b) => b.tools.every((t) => tools.includes(t)));
  const covered = new Set(checked.flatMap((b) => b.tools));
  return { boxes: checked.map((b) => b.key), advanced: tools.filter((t) => !covered.has(t)) };
}

// 체크한 상자(상자 순서) 다음에 고급 칸 항목. 겹치는 항목은 하나만 둔다.
export function formToTools(boxes, advanced) {
  return [...new Set([...TOOL_BOXES.filter((b) => boxes.includes(b.key)).flatMap((b) => b.tools), ...advanced])];
}

export const presetOf = (tools) => Object.keys(PRESETS).find((name) => {
  const preset = PRESETS[name];
  return new Set(tools).size === preset.length && tools.every((t) => preset.includes(t));
}) ?? 'custom';

const baseName = (tool) => tool.split('(')[0];
const WRITE_TOOLS = new Set(['Write', 'Edit', 'NotebookEdit']);

// 세션 요약: 가장 강한 능력 하나(run 명령 실행 > write 파일 수정 > read 읽기만, ollama는 none)와 덧붙임(web·global).
// external은 앱이 도구를 정하지 않아 null.
export function capability(m) {
  if (m.runner === 'ollama') return { level: 'none', extras: [] };
  if (m.runner !== 'claude') return null;
  const names = m.allowedTools.map(baseName);
  const level = names.includes('Bash') ? 'run' : names.some((n) => WRITE_TOOLS.has(n)) ? 'write' : 'read';
  const extras = [];
  if (names.includes('WebFetch') || names.includes('WebSearch')) extras.push('web');
  if (m.useUserSettings) extras.push('global');
  return { level, extras };
}

// 컨텍스트 표시 숫자 {percent: '3.8', used: '37.9k', window: '1M'}. 토큰 수는 k·M으로 줄이고 소수 한 자리까지.
const compact = (n) => {
  const [value, unit] = n >= 1e6 ? [n / 1e6, 'M'] : n >= 1e3 ? [n / 1e3, 'k'] : [n, ''];
  return `${Math.round(value * 10) / 10}${unit}`;
};
export const contextFigures = ({ used, window }) => ({ percent: ((used / window) * 100).toFixed(1), used: compact(used), window: compact(window) });
