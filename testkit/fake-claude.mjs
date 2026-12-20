// 시험용 가짜 claude. 받은 argv·cwd·stdin을 $FAKE_CLAUDE_LOG(jsonl)에 적고, stdin의 마지막 MODE=<값>대로 행동한다.
import { appendFileSync } from 'node:fs';

// `-p /usage`는 실제처럼 모델 없이 사용량 글을 답한다. $FAKE_CLAUDE_USAGE=model이면 명령을 모르는 CLI처럼 모델의 답을 낸다.
if (process.argv.includes('/usage')) {
  appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify({ phase: 'usage', argv: process.argv.slice(2) })}\n`);
  const local = process.env.FAKE_CLAUDE_USAGE !== 'model';
  process.stdout.write(JSON.stringify({
    type: 'result',
    is_error: false,
    ...(local ? { local_command: 'usage' } : {}),
    result: 'You are currently using your subscription to power your Claude Code usage\n\nCurrent session: 41% used · 1h 10m of 5h · resets Mar 4, 9:30am (UTC)\nCurrent week (all models): 12% used · day 2 of 7 · resets Mar 9, 5pm (UTC)\nCurrent week (Fable): 0% used · resets Mar 9, 5pm (UTC)\n\nLast 24h · 10 requests · 2 sessions\n  50%  Start fresh when you switch tasks · run /clear',
  }));
  process.exit();
}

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
// 컨텍스트 사용량: usage.iterations(마지막이 마지막 API 호출)와 modelUsage(모델별 합과 contextWindow). 최상위 usage는 합이다.
const call = (input, read, create, output) => ({ input_tokens: input, cache_read_input_tokens: read, cache_creation_input_tokens: create, output_tokens: output, type: 'message' });
const model = (input, read, create, output, contextWindow) => ({ inputTokens: input, outputTokens: output, cacheReadInputTokens: read, cacheCreationInputTokens: create, costUSD: 0.01, contextWindow });
if (mode === 'usage') {
  result({
    result: '사용량 답',
    usage: { input_tokens: 7, cache_read_input_tokens: 38375, cache_creation_input_tokens: 352, output_tokens: 185, iterations: [call(5, 1000, 10, 20), call(2, 37375, 342, 165)] },
    modelUsage: { 'claude-haiku-fake': model(500, 0, 0, 50, 200000), 'claude-opus-fake': model(7, 38375, 352, 185, 1000000) },
  });
}
if (mode === 'usageerror') {
  result({
    is_error: true,
    result: '가짜 오류',
    usage: { input_tokens: 2, cache_read_input_tokens: 50000, cache_creation_input_tokens: 0, output_tokens: 100, iterations: [call(2, 50000, 0, 100)] },
    modelUsage: { 'claude-opus-fake': model(2, 50000, 0, 100, 1000000) },
  });
}
if (mode === 'error') result({ is_error: true, result: '가짜 오류' });
if (mode === 'badjson') process.stdout.write('JSON 아님');
if (mode === 'exit') {
  process.stderr.write('가짜 stderr');
  process.exitCode = 3;
}
if (mode === 'hang') await sleep(60000);
record('end');
