// 실행 파일(AgentChat.exe) 진입점: 데이터 폴더 준비 → 서버 시작 → 기본 브라우저로 접속 주소 열기.
//   AgentChat.exe [--data <데이터 폴더>] [--claude-bin <claude 실행 파일>] [--no-open]
// 빌드는 scripts/build-exe.mjs. 정적 파일과 config.example.json은 실행 파일 안의 자산에서 읽는다.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { getAsset, isSea } from 'node:sea';
import { startServer } from './server.mjs';
import { RUN_TIMEOUT_MS } from './runners.mjs';
import { PICK_FOLDER_COMMAND } from './folder-picker.mjs';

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

// 셸 없이 ShellExecute로 기본 브라우저를 연다. 주소를 인자 하나로 그대로 넘겨 #key= 조각이 남는다.
export function openBrowser(url) {
  spawn('rundll32.exe', ['url.dll,FileProtocolHandler', url], { stdio: 'ignore', shell: false })
    .on('error', (err) => console.error(`브라우저를 열지 못했다(${err.message}). 위 접속 주소를 직접 연다.`));
}

export async function runExe({ args, execPath, exampleConfig, readStatic, openUrl, log }) {
  const options = exeOptions(args, execPath);
  const created = ensureConfig(options.dataDir, exampleConfig);
  if (created) log(`설정 파일을 만들었다: ${created} (config.example.json 복사본, 계정·작업 폴더를 고쳐 쓴다)`);
  const app = await startServer({
    dataDir: options.dataDir,
    claudeCommand: [options.claudeBin],
    wtCommand: ['wt.exe'],
    pickFolderCommand: PICK_FOLDER_COMMAND,
    runTimeoutMs: RUN_TIMEOUT_MS,
    readStatic,
  });
  log(`AgentChat 접속 주소: ${app.url}`);
  log('이 창이 서버 로그 창이다. 창을 닫거나 Ctrl+C를 누르면 끝난다.');
  if (options.open) openUrl(app.url);
  return app;
}

if (isSea()) {
  runExe({
    args: process.argv.slice(2),
    execPath: process.execPath,
    exampleConfig: getAsset('config.example.json', 'utf8'),
    readStatic: (key) => Buffer.from(getAsset(`public/${key}`)),
    openUrl: openBrowser,
    log: console.log,
  }).catch((err) => {
    console.error(`시작하지 못했다: ${err.message}`);
    // 더블클릭으로 연 창이 바로 닫혀 오류를 읽지 못하는 일을 막는다.
    console.error('Enter를 누르면 창을 닫는다.');
    process.exitCode = 1;
    process.stdin.once('data', () => process.exit(1));
  });
}
