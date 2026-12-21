// AgentChat 앱의 시작 로직: 데이터 폴더 준비 → 포트 확인 → 서버 시작. 창·트레이는 src/electron.mjs가 맡고,
// 이 파일은 Electron 없이 시험하려고 따로 둔다.
//   AgentChat [--data <데이터 폴더>] [--claude-bin <claude 실행 파일>]
// 로그는 <data>/logs/server.log, 시작 실패는 오류 창(alert)으로 보인다.
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { format, parseArgs } from 'node:util';
import { loadConfig, startServer } from './server.mjs';
import { RUN_TIMEOUT_MS } from './runners.mjs';
import { CodedError, pickLang, t } from '../public/i18n.js';

const PROBE_MS = 3000;

// Electron·Chromium 플래그(--inspect 등)도 같은 argv로 오므로 모르는 옵션은 무시한다.
export function exeOptions(args, defaultDataDir) {
  const { values } = parseArgs({ args, strict: false, options: { data: { type: 'string' }, 'claude-bin': { type: 'string' } } });
  for (const name of ['data', 'claude-bin']) if (values[name] === true) throw new Error(`--${name}에 값이 없다`);
  return {
    dataDir: resolve(values.data ?? defaultDataDir),
    claudeBin: values['claude-bin'] ?? 'claude', // PATH에서 찾는다
  };
}

// config.json이 없으면 예시를 복사하고 그 경로를 돌려준다. 있으면 건드리지 않고 null.
export function ensureConfig(dataDir, exampleConfig) {
  const path = join(dataDir, 'config.json');
  if (existsSync(path)) return null;
  mkdirSync(dataDir, { recursive: true });
  writeFileSync(path, exampleConfig, { flag: 'wx' });
  return path;
}

// <data>/logs/server.log에 시각을 붙여 한 줄씩 덧붙이는 함수.
export function fileLog(dataDir) {
  mkdirSync(join(dataDir, 'logs'), { recursive: true });
  const path = join(dataDir, 'logs', 'server.log');
  return (...args) => appendFileSync(path, `${new Date().toISOString()} ${format(...args)}\n`);
}

// 오류 창·트레이 언어: OS 로캘이 ko·ja면 그 언어, 그 밖에는 en.
export const alertLang = (locale) => pickLang([locale]);

// 포트를 이미 무언가(다른 AgentChat 포함)가 쓰는지. 서버를 열기 전에 확인해 데이터 파일을 건드리지 않는다.
async function portTaken(port) {
  try {
    await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(PROBE_MS) });
    return true;
  } catch (err) {
    return err.cause?.code !== 'ECONNREFUSED';
  }
}

// 서버 앱을 돌려준다. 시작에 실패하면 로그(logTo(dataDir)가 돌려준 함수)에 한국어로 쓰고,
// alert(lang 문구)가 닫힌 뒤 그 오류를 던진다.
export async function runExe({ args, defaultDataDir, exampleConfig, pickFolder, alert, lang, logTo }) {
  let log = () => {}; // 옵션을 읽기 전에는 데이터 폴더를 몰라 로그를 쓸 곳이 없다
  try {
    const options = exeOptions(args, defaultDataDir);
    log = logTo(options.dataDir);
    const created = ensureConfig(options.dataDir, exampleConfig);
    if (created) log(`설정 파일을 만들었다: ${created} (config.example.json 복사본, 계정·작업 폴더를 고쳐 쓴다)`);
    const config = loadConfig(options.dataDir);
    if (config.port !== 0 && (await portTaken(config.port))) throw new CodedError('portInUse', { port: config.port, path: join(options.dataDir, 'config.json') });
    const app = await startServer({
      dataDir: options.dataDir,
      claudeCommand: [options.claudeBin],
      wtCommand: ['wt.exe'],
      pickFolder,
      runTimeoutMs: RUN_TIMEOUT_MS,
    });
    log(`AgentChat 접속 주소: ${app.url}`);
    return app;
  } catch (err) {
    log(`시작하지 못했다: ${err.message}`);
    const reason = err instanceof CodedError ? t(lang, `err.${err.code}`, err.params) : err.message;
    await alert(`${t(lang, 'exe.startFailed')}\n\n${reason}`);
    throw err;
  }
}
