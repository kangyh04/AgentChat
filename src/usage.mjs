// Claude 구독 사용량(5시간 세션·주간). `claude -p /usage`는 모델을 부르지 않고 CLI가 사람이 읽는 글로 답한다.
import { execFile } from 'node:child_process';
import { CodedError } from '../public/i18n.js';

const TIMEOUT_MS = 30 * 1000;
const SESSION_RE = /^Current session: (\d+(?:\.\d+)?)% used(?:.*? resets (.+?)(?: \([^()]*\))?)?$/m;
const WEEK_RE = /^Current week \(all models\): (\d+(?:\.\d+)?)% used(?:.*? resets (.+?)(?: \([^()]*\))?)?$/m;

// {session, week}, 각 {percent, resets}. resets는 CLI가 쓴 초기화 시각 글자 그대로(없으면 null). 둘 중 하나라도 없으면 null.
export function parseUsage(text) {
  const [session, week] = [SESSION_RE, WEEK_RE].map((re) => {
    const m = re.exec(text);
    return m && { percent: Number(m[1]), resets: m[2] ?? null };
  });
  return session && week ? { session, week } : null;
}

export function readUsage([file, ...pre], cwd) {
  const args = [...pre, '-p', '/usage', '--output-format', 'json', '--tools', '', '--strict-mcp-config', '--setting-sources', 'project', '--no-session-persistence'];
  return new Promise((resolve, reject) => {
    const failed = (detail) => reject(new CodedError('usageFailed', { detail }));
    const child = execFile(file, args, { cwd, timeout: TIMEOUT_MS, windowsHide: true }, (err, stdout) => {
      if (err) return failed(err.message);
      let r;
      try {
        r = JSON.parse(stdout);
      } catch {
        return failed('JSON');
      }
      // CLI가 명령으로 처리하지 않았다면 /usage를 모델에게 보낸 것이다.
      if (r.local_command !== 'usage') return reject(new CodedError('usageUnsupported'));
      const usage = parseUsage(String(r.result));
      return usage ? resolve(usage) : failed(String(r.result).slice(0, 200));
    });
    child.stdin.end();
  });
}
