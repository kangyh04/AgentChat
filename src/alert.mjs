// Windows 알림 창(user32 MessageBoxW). 실행 파일에는 콘솔이 없어 시작 실패를 보일 곳이 이것뿐이다.
// Windows PowerShell 5.1로 띄운다. 콘솔 창이 뜨지 않게 windowsHide로 띄우면 STARTUPINFO의 SW_HIDE가 이 프로세스의
// 첫 ShowWindow를 숨김으로 바꾸므로(learn.microsoft.com ShowWindow·STARTUPINFOW), 보이지 않는 임시 창으로 그 한 번을 먼저 써 버린다.
// 플래그: MB_ICONERROR 0x10, MB_SETFOREGROUND 0x10000, MB_TOPMOST 0x40000(learn.microsoft.com MessageBoxW).
import { spawn } from 'node:child_process';
import { once } from 'node:events';

const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class AgentChatAlert {
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateWindowEx(uint dwExStyle, string lpClassName, string lpWindowName, uint dwStyle, int X, int Y, int nWidth, int nHeight, IntPtr hWndParent, IntPtr hMenu, IntPtr hInstance, IntPtr lpParam);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int MessageBox(IntPtr hWnd, string lpText, string lpCaption, uint uType);

  public static void Show(string text) {
    IntPtr dummy = CreateWindowEx(0, "STATIC", "", 0, 0, 0, 0, 0, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
    ShowWindow(dummy, 0);
    DestroyWindow(dummy);
    MessageBox(IntPtr.Zero, text, "AgentChat", 0x10 | 0x10000 | 0x40000);
  }
}
'@
[AgentChatAlert]::Show($env:AGENTCHAT_ALERT)
`;

export const ALERT_COMMAND = [
  'powershell.exe', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
  '-EncodedCommand', Buffer.from(SCRIPT, 'utf16le').toString('base64'),
];

// 사용자가 창을 닫을 때까지 기다린다. 문구는 인자 따옴표 처리를 피해 환경 변수로 넘긴다.
export async function showAlert(text) {
  const [file, ...args] = ALERT_COMMAND;
  const child = spawn(file, args, { env: { ...process.env, AGENTCHAT_ALERT: text }, stdio: 'ignore', shell: false, windowsHide: true });
  await once(child, 'close');
}
