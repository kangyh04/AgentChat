// 실행 파일(AgentChat.exe) 진입점: 데이터 폴더 준비 → (이미 켜져 있으면 그 주소를 열고 끝) → 서버 시작 → 기본 브라우저로 접속 주소 열기.
//   AgentChat.exe [--data <데이터 폴더>] [--claude-bin <claude 실행 파일>] [--no-open]
// 빌드는 scripts/build-exe.mjs. 정적 파일과 config.example.json은 실행 파일 안의 자산에서 읽는다.
// 실행 파일은 창이 없는(GUI 서브시스템) 프로그램이다. 로그는 <data>/logs/server.log, 시작 실패는 알림 창으로 보인다.
// 웹 화면 탭을 모두 닫으면 실행 중인 AI가 끝난 뒤 스스로 끝난다(server.mjs autoExit).
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { format, parseArgs } from 'node:util';
import { getAsset, isSea } from 'node:sea';
import { AUTO_EXIT_GRACE_MS, AUTO_EXIT_STARTUP_MS, loadConfig, startServer } from './server.mjs';
import { RUN_TIMEOUT_MS } from './runners.mjs';
import { PICK_FOLDER_COMMAND } from './folder-picker.mjs';
import { showAlert } from './alert.mjs';
import { CodedError, pickLang, t } from '../public/i18n.js';

const PROBE_MS = 3000;
const OPEN_BROWSER_WAIT_MS = 10000;

export function exeOptions(args, execPath) {
  const { values } = parseArgs({
    args,
    options: { data: { type: 'string' }, 'claude-bin': { type: 'string' }, 'no-open': { type: 'boolean' } },
  });
  return {
    dataDir: resolve(values.data ?? join(dirname(execPath), 'data')),
    claudeBin: values['claude-bin'] ?? 'claude', // PATH에서 찾는다
    open: !values['no-open'],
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

// 알림 창 언어: OS 로캘(Intl.DateTimeFormat().resolvedOptions().locale)이 ko·ja면 그 언어, 그 밖에는 en.
export const alertLang = (locale) => pickLang([locale]);

// 자식이 끝나거나(exit) 띄우지 못하면(error) 풀리는 Promise. ms가 지나면 onTimeout을 부르고 푼다.
export function childDone(child, ms, onTimeout) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      onTimeout();
      resolve();
    }, ms);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    child.on('exit', done).on('error', done);
  });
}

// 셸 없이 ShellExecute로 기본 브라우저를 연다. 주소를 인자 하나로 그대로 넘겨 #key= 조각이 남는다.
// rundll32가 일을 마치기 전에 이 프로세스가 끝나면 브라우저가 열리지 않으므로, 끝날 때까지 기다릴 Promise를 돌려준다.
export function openBrowser(url) {
  const child = spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { stdio: 'ignore', shell: false })
    .on('error', (err) => console.error(`브라우저를 열지 못했다(${err.message}). 로그의 접속 주소를 직접 연다.`));
  return childDone(child, OPEN_BROWSER_WAIT_MS, () => console.error(`브라우저 열기가 ${OPEN_BROWSER_WAIT_MS / 1000}초 안에 끝나지 않았다. 기다리지 않고 넘어간다.`));
}

// 포트에서 도는 서버의 /api/config. 아무도 안 쓰면 null, AgentChat이 아닌 것이 쓰면 {}.
async function configOnPort(port) {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/api/config`, { signal: AbortSignal.timeout(PROBE_MS) });
    return res.ok ? await res.json() : {};
  } catch (err) {
    return err.cause?.code === 'ECONNREFUSED' ? null : {};
  }
}

// 서버 앱을 돌려준다. 같은 workspace의 AgentChat이 이미 설정 포트에 떠 있으면 그 주소를 열고 null.
// 시작에 실패하면 로그(logTo(dataDir)가 돌려준 함수)에 한국어로 쓰고, alert(lang 문구)가 닫힌 뒤 그 오류를 던진다.
export async function runExe({ args, execPath, exampleConfig, readStatic, openUrl, alert, lang, logTo, exit }) {
  let log = () => {}; // 옵션을 읽기 전에는 데이터 폴더를 몰라 로그를 쓸 곳이 없다
  try {
    const options = exeOptions(args, execPath);
    log = logTo(options.dataDir);
    const created = ensureConfig(options.dataDir, exampleConfig);
    if (created) log(`설정 파일을 만들었다: ${created} (config.example.json 복사본, 계정·작업 폴더를 고쳐 쓴다)`);
    const config = loadConfig(options.dataDir);
    // 서버를 열기 전에 확인해, 떠 있는 서버의 데이터 파일을 다시 읽거나 쓰지 않는다.
    if (config.port !== 0) {
      const other = await configOnPort(config.port);
      if (other?.workspace === config.workspace) {
        const url = `http://127.0.0.1:${config.port}/#key=${readFileSync(join(options.dataDir, 'human.key'), 'utf8').trim()}`;
        log(`이미 켜져 있다: ${url}`);
        if (options.open) await openUrl(url); // 이 프로세스는 곧 끝나므로 브라우저 열기가 끝날 때까지 기다린다
        return null;
      }
      if (other) throw new CodedError('portInUse', { port: config.port, path: join(options.dataDir, 'config.json') });
    }
    const app = await startServer({
      dataDir: options.dataDir,
      claudeCommand: [options.claudeBin],
      wtCommand: ['wt.exe'],
      pickFolderCommand: PICK_FOLDER_COMMAND,
      runTimeoutMs: RUN_TIMEOUT_MS,
      readStatic,
      autoExit: { graceMs: AUTO_EXIT_GRACE_MS, startupMs: AUTO_EXIT_STARTUP_MS, log, onExit: exit },
    });
    log(`AgentChat 접속 주소: ${app.url}`);
    if (options.open) openUrl(app.url);
    return app;
  } catch (err) {
    log(`시작하지 못했다: ${err.message}`);
    const reason = err instanceof CodedError ? t(lang, `err.${err.code}`, err.params) : err.message;
    await alert(`${t(lang, 'exe.startFailed')}\n\n${reason}`);
    throw err;
  }
}

if (isSea()) {
  runExe({
    args: process.argv.slice(2),
    execPath: process.execPath,
    exampleConfig: getAsset('config.example.json', 'utf8'),
    readStatic: (key) => Buffer.from(getAsset(`public/${key}`)),
    openUrl: openBrowser,
    alert: showAlert,
    lang: alertLang(Intl.DateTimeFormat().resolvedOptions().locale),
    // 콘솔이 없으므로 서버·실행기의 console 출력과 잡히지 않은 오류도 로그 파일로 보낸다.
    logTo: (dataDir) => {
      const log = fileLog(dataDir);
      console.log = log;
      console.error = log;
      process.on('uncaughtExceptionMonitor', (err) => log(`잡히지 않은 오류: ${err.stack}`));
      return log;
    },
    exit: () => process.exit(0),
  }).then(
    (app) => {
      if (!app) process.exit(0);
    },
    () => process.exit(1),
  );
}
