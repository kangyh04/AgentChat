// Windows 폴더 선택 창(IFileOpenDialog + FOS_PICKFOLDERS)을 Windows PowerShell 5.1에서 띄우는 명령.
// 시작 폴더는 환경 변수 AGENTCHAT_PICK_INITIAL로 받는다(비면 쓰지 않음).
// 고른 경로는 stdout에 UTF-8로, 오류는 stderr에 UTF-8로 쓴다. 취소하면 아무것도 쓰지 않고 0으로 끝난다.
// 콘솔 코드 페이지에 기대지 않으려고 [Console]::OutputEncoding 대신 바이트를 직접 쓴다.
// 서버는 콘솔 창이 뜨지 않게 windowsHide로 띄운다. 그러면 STARTUPINFO에 SW_HIDE가 들어가 이 프로세스의 첫 ShowWindow가
// 숨김으로 바뀐다(learn.microsoft.com ShowWindow·STARTUPINFOW). 대화 상자보다 먼저 보이지 않는 임시 창에 ShowWindow를 불러 그 규칙을 써 버린다.
// 인터페이스 메서드 순서는 Windows SDK shobjidl_core.h·oleidl.h의 vtable 순서이고, IFileOpenDialog는 쓰는 GetResult까지만 선언한다.
// 창을 앞으로: 사용자가 브라우저를 누른 뒤에는 다른 프로세스가 전경을 가져갈 수 없어서(전경 잠금), 창이 열릴 때
// (OnFolderChange) 대화 상자 창을 직접 topmost로 올리고, 전경 창 스레드에 입력을 붙여 전경과 키보드 초점을 시도한다.
const SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
# 모듈 자동 로드 진행 표시가 stderr에 CLIXML로 섞이지 않게 한다.
$ProgressPreference = 'SilentlyContinue'
Add-Type -TypeDefinition @'
using System;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class AgentChatFolderPicker {
  [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")]
  class FileOpenDialog {}

  [ComImport, Guid("d57c7288-d4ad-4768-be02-9d969532d960"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IFileOpenDialog {
    [PreserveSig] int Show(IntPtr hwndOwner);
    void SetFileTypes(uint cFileTypes, IntPtr rgFilterSpec);
    void SetFileTypeIndex(uint iFileType);
    void GetFileTypeIndex(out uint piFileType);
    void Advise(IFileDialogEvents pfde, out uint pdwCookie);
    void Unadvise(uint dwCookie);
    void SetOptions(uint fos);
    void GetOptions(out uint pfos);
    void SetDefaultFolder(IShellItem psi);
    void SetFolder(IShellItem psi);
    void GetFolder(out IShellItem ppsi);
    void GetCurrentSelection(out IShellItem ppsi);
    void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string pszName);
    void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string pszName);
    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string pszTitle);
    void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string pszText);
    void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string pszLabel);
    void GetResult(out IShellItem ppsi);
  }

  [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IShellItem {
    void BindToHandler(IntPtr pbc, ref Guid bhid, ref Guid riid, out IntPtr ppv);
    void GetParent(out IShellItem ppsi);
    void GetDisplayName(uint sigdnName, [MarshalAs(UnmanagedType.LPWStr)] out string ppszName);
  }

  [ComImport, Guid("973510db-7d7f-452b-8975-74a85828d354"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IFileDialogEvents {
    [PreserveSig] int OnFileOk(IntPtr pfd);
    [PreserveSig] int OnFolderChanging(IntPtr pfd, IntPtr psiFolder);
    [PreserveSig] int OnFolderChange(IntPtr pfd);
    [PreserveSig] int OnSelectionChange(IntPtr pfd);
    [PreserveSig] int OnShareViolation(IntPtr pfd, IntPtr psi, out int pResponse);
    [PreserveSig] int OnTypeChange(IntPtr pfd);
    [PreserveSig] int OnOverwrite(IntPtr pfd, IntPtr psi, out int pResponse);
  }

  [ComImport, Guid("00000114-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  interface IOleWindow {
    void GetWindow(out IntPtr phwnd);
  }

  // 창이 열릴 때와 폴더를 옮길 때마다 대화 상자 창을 앞으로 가져온다. 나머지 이벤트는 기본 동작(S_OK).
  class Events : IFileDialogEvents {
    readonly IFileOpenDialog dialog;
    public Events(IFileOpenDialog dialog) { this.dialog = dialog; }
    public int OnFileOk(IntPtr pfd) { return 0; }
    public int OnFolderChanging(IntPtr pfd, IntPtr psiFolder) { return 0; }
    public int OnFolderChange(IntPtr pfd) {
      IntPtr hwnd;
      ((IOleWindow)dialog).GetWindow(out hwnd);
      BringToFront(hwnd);
      return 0;
    }
    public int OnSelectionChange(IntPtr pfd) { return 0; }
    public int OnShareViolation(IntPtr pfd, IntPtr psi, out int pResponse) { pResponse = 0; return 0; }
    public int OnTypeChange(IntPtr pfd) { return 0; }
    public int OnOverwrite(IntPtr pfd, IntPtr psi, out int pResponse) { pResponse = 0; return 0; }
  }

  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, IntPtr lpdwProcessId);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint idAttach, uint idAttachTo, bool fAttach);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr hWnd);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr CreateWindowEx(uint dwExStyle, string lpClassName, string lpWindowName, uint dwStyle, int X, int Y, int nWidth, int nHeight, IntPtr hWndParent, IntPtr hMenu, IntPtr hInstance, IntPtr lpParam);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int nCmdShow);
  [DllImport("user32.dll")] static extern bool DestroyWindow(IntPtr hWnd);

  // 첫 ShowWindow 호출만 STARTUPINFO의 표시 값(SW_HIDE)을 따른다. 보이지 않는 창으로 그 한 번을 써 버린다.
  // SetWindowPos(SWP_SHOWWINDOW)는 그 창만 보이게 할 뿐 이 규칙을 써 버리지 않는다(측정).
  static void UseUpStartupShow() {
    const int SW_HIDE = 0;
    IntPtr dummy = CreateWindowEx(0, "STATIC", "", 0, 0, 0, 0, 0, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
    ShowWindow(dummy, SW_HIDE);
    DestroyWindow(dummy);
  }

  static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
  const uint SWP_NOSIZE = 0x0001;
  const uint SWP_NOMOVE = 0x0002;
  const uint SWP_SHOWWINDOW = 0x0040;

  // 결과 값은 보지 않는다. 브라우저 입력 직후(전경 잠금)에도 이 순서로 창이 전경이 됐다. 다 열린 뒤에는 topmost가 남아 있지 않았다.
  static void BringToFront(IntPtr hwnd) {
    SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_SHOWWINDOW);
    IntPtr foreground = GetForegroundWindow();
    uint foregroundThread = foreground == IntPtr.Zero ? 0 : GetWindowThreadProcessId(foreground, IntPtr.Zero);
    uint self = GetCurrentThreadId();
    bool attached = foregroundThread != 0 && foregroundThread != self && AttachThreadInput(self, foregroundThread, true);
    SetForegroundWindow(hwnd);
    BringWindowToTop(hwnd);
    if (attached) AttachThreadInput(self, foregroundThread, false);
  }

  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
  static extern void SHCreateItemFromParsingName(string pszPath, IntPtr pbc, [MarshalAs(UnmanagedType.LPStruct)] Guid riid, out IShellItem ppv);

  const uint FOS_PICKFOLDERS = 0x20;
  const uint FOS_FORCEFILESYSTEM = 0x40;
  const uint SIGDN_FILESYSPATH = 0x80058000;
  const int HRESULT_ERROR_CANCELLED = unchecked((int)0x800704C7);

  static void Write(Stream stream, string text) {
    byte[] bytes = new UTF8Encoding(false).GetBytes(text);
    stream.Write(bytes, 0, bytes.Length);
    stream.Flush();
  }

  public static int Run(string initial) {
    try {
      UseUpStartupShow();
      IFileOpenDialog dialog = (IFileOpenDialog)new FileOpenDialog();
      uint options;
      dialog.GetOptions(out options);
      dialog.SetOptions(options | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM);
      if (!string.IsNullOrEmpty(initial)) {
        IShellItem folder;
        SHCreateItemFromParsingName(initial, IntPtr.Zero, typeof(IShellItem).GUID, out folder);
        dialog.SetFolder(folder);
      }
      uint cookie;
      dialog.Advise(new Events(dialog), out cookie);
      int hr = dialog.Show(IntPtr.Zero);
      if (hr == HRESULT_ERROR_CANCELLED) return 0;
      Marshal.ThrowExceptionForHR(hr);
      IShellItem result;
      dialog.GetResult(out result);
      string path;
      result.GetDisplayName(SIGDN_FILESYSPATH, out path);
      Write(Console.OpenStandardOutput(), path);
      return 0;
    } catch (Exception e) {
      Write(Console.OpenStandardError(), e.Message);
      return 1;
    }
  }
}
'@
exit [AgentChatFolderPicker]::Run($env:AGENTCHAT_PICK_INITIAL)
`;

// 인자 따옴표 처리를 피하려고 스크립트를 -EncodedCommand(UTF-16LE base64)로 넘긴다.
export const PICK_FOLDER_COMMAND = [
  'powershell.exe',
  '-NoProfile',
  '-NonInteractive',
  '-Sta',
  '-ExecutionPolicy',
  'Bypass',
  '-EncodedCommand',
  Buffer.from(SCRIPT, 'utf16le').toString('base64'),
];
