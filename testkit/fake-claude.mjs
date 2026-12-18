// 시험용 가짜 claude. 받은 argv·cwd·stdin을 $FAKE_CLAUDE_LOG(jsonl)에 적고, stdin의 마지막 MODE=<값>대로 행동한다.
import { appendFileSync } from 'node:fs';

let stdin = '';
for await (const chunk of process.stdin) stdin += chunk;
const argv = process.argv.slice(2);
const mode = [...stdin.matchAll(/MODE=(\w+)/g)].at(-1)?.[1] ?? 'ok';
const flag = argv.includes('--resume') ? '--resume' : '--session-id';
const sessionId = argv[argv.indexOf(flag) + 1];
const record = (phase) => appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify({ phase, pid: process.pid, t: Date.now(), argv, cwd: process.cwd(), stdin, mode })}\n`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const result = (fields) => process.stdout.write(JSON.stringify({ type: 'result', is_error: false, session_id: sessionId, ...fields }));

record('start');
if (mode === 'ok') result({ result: `가짜 답 ${flag}` });
if (mode === 'slow') {
  await sleep(400);
  result({ result: '느린 답' });
}
if (mode === 'noreply') result({ result: '(답 없음)' });
// 막힌 도구: 실제 claude -p 결과의 permission_denials 형식(tool_name·tool_use_id·tool_input)
const DENIALS = [
  { tool_name: 'Bash', tool_use_id: 'toolu_1', tool_input: { command: 'touch probe2.txt', description: '파일 만들기' } },
  { tool_name: 'Write', tool_use_id: 'toolu_2', tool_input: { file_path: 'C:\\work\\out.md', content: '내용' } },
];
if (mode === 'denied') result({ result: '못 했다', permission_denials: DENIALS });
if (mode === 'deniednoreply') result({ result: '(답 없음)', permission_denials: DENIALS });
if (mode === 'reply') result({ result: process.env.FAKE_CLAUDE_REPLY });
if (mode === 'error') result({ is_error: true, result: '가짜 오류' });
if (mode === 'badjson') process.stdout.write('JSON 아님');
if (mode === 'exit') {
  process.stderr.write('가짜 stderr');
  process.exitCode = 3;
}
if (mode === 'hang') await sleep(60000);
record('end');
