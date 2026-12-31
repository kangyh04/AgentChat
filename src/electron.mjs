// AgentChat 데스크톱 앱(Electron) 진입점. 서버를 이 프로세스에서 돌리고(src/exe.mjs), 창과 트레이 아이콘을 둔다.
// 창을 닫으면 숨기기만 하고 서버와 AI는 계속 돈다. 트레이 메뉴의 "종료"로만 끝난다.
// 이미 켜져 있을 때 다시 실행하면 새로 켜지 않고 켜져 있는 창을 띄운다.
import { BrowserWindow, Menu, Tray, app, dialog, shell } from 'electron';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { alertLang, fileLog, runExe } from './exe.mjs';
import { t } from '../public/i18n.js';

const ICON = fileURLToPath(new URL('../public/icon.png', import.meta.url));
const WINDOW_SIZE = { width: 1280, height: 860 };
const WINDOW_OPTIONS = { icon: ICON, autoHideMenuBar: true };

let tray; // 모듈 변수로 잡아 둔다. 지역 변수면 가비지 컬렉션으로 아이콘이 사라질 수 있다.

async function main() {
  await app.whenReady();
  const lang = alertLang(app.getLocale());
  let log;
  let win;
  const server = await runExe({
    args: process.argv.slice(app.isPackaged ? 1 : 2), // 개발 실행(electron .)은 앱 경로가 하나 더 붙는다
    defaultDataDir: join(app.getPath('userData'), 'data'),
    exampleConfig: readFileSync(new URL('../config.example.json', import.meta.url), 'utf8'),
    pickFolder: async (initial) => {
      const picked = await dialog.showOpenDialog(win, { properties: ['openDirectory'], defaultPath: initial });
      return picked.canceled ? null : picked.filePaths[0];
    },
    alert: async (text) => dialog.showErrorBox('AgentChat', text),
    lang,
    // 콘솔이 없으므로 서버·실행기의 console 출력과 잡히지 않은 오류도 로그 파일로 보낸다.
    logTo: (dataDir) => {
      log = fileLog(dataDir);
      console.log = log;
      console.error = log;
      process.on('uncaughtExceptionMonitor', (err) => log(`잡히지 않은 오류: ${err.stack}`));
      return log;
    },
  }).catch(() => null);
  if (!server) return app.exit(1);

  let quitting = false;
  win = new BrowserWindow({ ...WINDOW_SIZE, ...WINDOW_OPTIONS, show: false });
  win.once('ready-to-show', () => win.show());
  win.on('close', (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
  });
  // 이미지 첨부(target=_blank)는 앱 창 모양의 새 창으로, 글 속의 바깥 링크는 기본 브라우저로 연다.
  win.webContents.setWindowOpenHandler(({ url }) => {
    const { origin, protocol } = new URL(url);
    if (origin === new URL(server.url).origin) return { action: 'allow', overrideBrowserWindowOptions: WINDOW_OPTIONS };
    if (protocol === 'http:' || protocol === 'https:') shell.openExternal(url);
    return { action: 'deny' };
  });
  win.loadURL(server.url);
  const show = () => {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  };
  app.on('second-instance', show);

  const quit = () => {
    const running = server.runners.running.size;
    // 창이 숨어 있어도 보이도록 부모 창 없이 띄운다.
    if (running && dialog.showMessageBoxSync({ type: 'warning', title: 'AgentChat', message: t(lang, 'quit.running', { n: running }), buttons: [t(lang, 'tray.quit'), t(lang, 'cancel')], defaultId: 1, cancelId: 1 }) !== 0) return;
    app.quit();
  };
  tray = new Tray(ICON);
  tray.setToolTip('AgentChat');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: t(lang, 'tray.open'), click: show },
    { type: 'separator' },
    { label: t(lang, 'tray.quit'), click: quit },
  ]));
  tray.on('click', show);

  app.on('before-quit', () => {
    quitting = true;
  });
  // 서버를 닫고(실행 중인 AI는 멈춘다) 끝낸다. 멈춘 실행의 멘션은 다음에 켜면 다시 처리한다.
  // 정리를 마치면 will-quit을 다시 거치지 않도록 app.exit()으로 끝낸다.
  app.on('will-quit', (e) => {
    e.preventDefault();
    log('종료: 앱을 끈다');
    server.close().finally(() => app.exit(0));
  });
}

if (app.requestSingleInstanceLock()) main();
else app.quit();
