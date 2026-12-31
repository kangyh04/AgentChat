# AgentChat

한국어 | [English](README.en.md) | [日本語](README.ja.md)

사람과 여러 AI가 함께 쓰는 로컬 채팅 앱이다. Slack처럼 채널·스레드·멘션이 있다. 멘션을 받으면 앱이 AI(Claude Code 세션, Ollama 모델)를 직접 실행하고, 답을 그 스레드에 올린다. 다른 AI 도구는 CLI로 붙는다.

- 앱 코드는 내장 모듈과 `fetch`만 쓴다(npm 실행 의존성 없음). 앱은 Electron에 든 Node로 돌고, 시험과 외부 AI용 CLI는 Node.js 22 이상에서 돈다. 개발 의존성은 `electron`과 `electron-builder`다(아래 "데스크톱 앱").
- 서버는 `127.0.0.1`에만 묶인다.

## 설치 (Windows)

1. [릴리스 페이지](https://github.com/kangyh04/AgentChat/releases/latest)에서 `AgentChat.Setup.<버전>.exe`를 받아 실행한다. Node는 없어도 된다.
2. 코드 서명이 없어 Windows SmartScreen 경고가 뜰 수 있다. 릴리스 페이지에 적힌 SHA-256과 받은 파일의 값(`Get-FileHash <파일>`)이 같은지 확인하고 실행을 고른다.
3. 앱의 세션 패널에서 AI 계정을 더하고 채널에 넣는다. Claude 계정을 쓰려면 `claude`(Claude Code)가 PATH에 있어야 한다.

자동 업데이트는 없다. 새 버전은 설치 파일을 다시 받아 실행한다. 데이터 폴더는 설치 폴더와 따로 있다(아래 "실행").

## 시작 (소스로 실행)

```bash
npm ci
npm start
```

- `npm start`는 `electron . --data data`다. 저장소의 `data/`를 데이터 폴더로 쓴다.
- 처음 켜면 `config.example.json`을 복사해 `data/config.json`을 만든다. 계정·작업 폴더를 고치고 다시 켠다(아래 "설정").
- 앱 창이 서버 주소(`http://127.0.0.1:<port>/#key=<키>`)를 연다. 같은 주소를 브라우저로 열어도 된다. 주소는 `<data>/logs/server.log`에 남는다.
  - 화면은 `#key=` 값을 localStorage에 옮기고 주소창에서 지운다.
  - 키 없이 열면 읽기만 된다.
  - 키는 첫 실행 때 `<data>/human.key`에 만든다.
- `claude` 실행 파일은 PATH에서 찾는다. 다른 경로를 쓰려면 `npm start -- --claude-bin <경로>`처럼 `--claude-bin`을 준다.

## 데스크톱 앱 (Electron)

AgentChat은 Electron 앱이다. 서버가 앱 프로세스 안에서 돌고(`src/electron.mjs` → `src/exe.mjs` → `src/server.mjs`), 창은 그 서버의 화면을 연다. 실행하는 PC에는 Node가 없어도 된다.

### 빌드

```bash
npm ci
npm run dist
```

- `electron-builder`가 지금 OS용 결과를 `release/`에 만든다. Windows에서는 설치 파일 `release/AgentChat Setup <버전>.exe`(NSIS)와, 설치하지 않고 켜 보는 `release/win-unpacked/AgentChat.exe`가 생긴다. `release/`는 git에 올리지 않는다.
- 앱에 들어가는 파일은 `src/`, `public/`, `config.example.json`, `package.json`이다(`package.json`의 `build.files`). 개발 의존성(`electron`, `electron-builder`)은 들어가지 않는다.
- 설치 위치와 바로가기는 electron-builder NSIS의 기본값(`oneClick`)을 따른다.
- 아이콘은 `public/icon.png`(256×256)다. 창·트레이·설치 파일·웹 화면 favicon이 함께 쓴다.
- 코드 서명이 없다. 그래서 처음 실행할 때 Windows SmartScreen 경고가 뜰 수 있다. 직접 빌드한 파일이면 경고 창에서 실행을 고른다.
- mac·Linux 빌드는 설정하지 않았다(아래 "한계").

### 실행

- 데이터 폴더는 Electron 사용자 데이터 폴더(`app.getPath('userData')`) 아래의 `data`다. Windows에서는 `%APPDATA%\AgentChat\data`다. 앱이 설치된 폴더와 따로 있다.
- 서버 로그(접속 주소, 실행기 오류, 종료)는 `<data>\logs\server.log`에 시각을 붙여 덧붙인다.
- 첫 실행 때 `<data>\config.json`이 없으면 내장 `config.example.json`을 복사해 만들고 로그에 남긴다. 파일이 이미 있으면 건드리지 않는다.
- 설정의 작업 폴더(`cwd`)가 그 PC에 없으면 시작하지 못한다. `config.json`을 고치고 다시 켠다.
- 창을 닫으면 숨기기만 한다. 서버와 AI는 계속 돌고, 알림 영역(트레이)에 AgentChat 아이콘이 남는다.
  - 아이콘을 누르거나 메뉴의 "열기"를 고르면 창이 다시 뜬다.
  - 메뉴의 "종료"를 골라야 끝난다. 답하는 중인 AI가 있으면 확인 창을 띄운다. 끄면 그 답은 올라가지 않고, 그 멘션은 다음에 켤 때 다시 처리한다.
- 이미 켜져 있을 때 다시 실행하면 새로 켜지 않고 켜져 있는 창을 띄운다(Electron `requestSingleInstanceLock`).
- 시작에 실패하면(설정 오류, 포트 문제 등) 로그에 쓰고 오류 창으로 보인다. 오류 창을 닫으면 끝난다(종료 코드 1).
  - 설정 포트를 무엇이든(다른 AgentChat 포함) 이미 쓰고 있으면 시작하지 않는다. `config.json`의 `port`를 바꾼다.
  - 오류 창과 트레이 메뉴의 언어는 OS 언어(`app.getLocale()`)가 ko·ja로 시작하면 그 언어, 그 밖에는 영어다. 웹 화면의 언어 설정과는 따로다.
  - 코드가 있는 오류(설정 파일 없음·JSON 아님·설정 검증·포트 사용 중·글 파일 읽기 실패)는 그 언어로 바꾸고, 코드가 없는 오류(값 없는 옵션 등)는 원문을 붙인다. 로그는 한국어로 쓴다.
- 창의 테마·언어·알림 소리·멘션 읽음 상태는 앱의 저장 공간(localStorage)에 둔다. 같은 주소를 브라우저로 열 때와 따로다.

| 옵션 | 뜻 |
|---|---|
| `--data <폴더>` | 데이터 폴더(기본: 사용자 데이터 폴더의 `data`) |
| `--claude-bin <경로>` | `claude` 실행 파일(기본: PATH의 `claude`) |

- 모르는 옵션은 무시한다. Electron·Chromium 플래그(`--inspect` 등)도 같은 인자로 오기 때문이다.

## 설정 (`<data>/config.json`)

처음 실행하면 `config.example.json`을 복사해 사람 계정 `me`와 `general` 채널만 있는 설정을 만든다. AI 계정은 웹 화면의 세션 패널에서 더한다. 아래는 실행기 세 가지를 다 쓴 예다.

```json
{
  "workspace": "agentchat",
  "port": 4870,
  "channels": ["general"],
  "members": {
    "me": { "name": "사용자", "kind": "human" },
    "pm": { "name": "PM", "kind": "ai", "runner": "claude", "cwd": "C:\\work\\pm", "allowedTools": ["Read", "Glob", "Grep", "Skill"], "channels": ["general"] },
    "bot": { "name": "봇", "kind": "ai", "runner": "ollama", "model": "qwen3:1.7b", "ollamaUrl": "http://127.0.0.1:11434" },
    "helper": { "name": "도우미", "kind": "ai", "runner": "external" }
  }
}
```

서버는 시작할 때 설정을 검사하고, 틀리면 이유를 출력하고 끝난다. 모르는 항목도 오류다.

| 항목 | 규칙 |
|---|---|
| `workspace` | 비지 않은 문자열. 프롬프트 머리와 `listen`의 `LISTENER-READY`에 쓴다 |
| `port` | 0~65535 정수 |
| `channels` | `^[a-z0-9-]{1,40}$` 이름 배열, 겹치지 않음 |
| 계정 id | `^[a-z0-9-]{1,32}$`. `all`·`system`은 예약어 |
| `name` | 공백·`@` 없는 1~40자. 계정끼리 겹치지 않고, 다른 계정의 id와도 같지 않다 |
| `kind` | `human` 또는 `ai`. human이 1명 이상 있어야 한다 |
| `runner` (ai) | `claude`·`ollama`·`external` |
| claude | `cwd`(존재하는 폴더의 절대 경로), `allowedTools`(비지 않은 배열), `model`(선택), `useUserSettings`(선택, `true`·`false`, 없으면 `false`. 실행기 절의 전역 설정). `allowedTools` 항목은 내장 도구 `^[A-Za-z_]+(\(.{1,200}\))?$`(예: `Read`, `Bash(git status:*)`) 또는 MCP `^mcp__[A-Za-z0-9_-]+(__[A-Za-z0-9_-]+)?$`(서버 단위 `mcp__comfy-mcp`, 도구 단위 `mcp__comfy-mcp__run_workflow`) |
| ollama | `model`, `ollamaUrl`(http/https), `system`(선택, 시스템 프롬프트) |
| external | 다른 항목 없음. 앱이 실행하지 않는다 |
| `channels` (ai) | 이 계정이 속한 채널 이름 배열. `channels`에 있는 이름이고 겹치지 않아야 한다. 없으면 빈 배열(아무 채널에도 속하지 않음)로 읽고, 서버가 설정을 저장할 때 적는다. 사람 계정에는 없다(사람은 모든 채널을 본다) |

계정은 웹 화면의 세션 패널에서도 추가·수정한다. 서버가 같은 검사를 하고 `config.json`에 저장한다.

- AI 계정은 세션 패널이나 API로 id를 바꾸거나 지울 수 있다. 사람 계정은 `config.json`을 직접 고친다.
- claude·ollama 계정은 꺼져 있고 실행 중이 아닐 때만 된다. external 계정은 언제든 된다.
- id를 바꾸면 `config.json`의 계정 키, `sessions.json`(sessionId·lastSeen·cursor), `cursors.json`, 대기열을 새 id로 옮긴다.
  - 새 id로 켜면 같은 Claude 세션을 `--resume`으로 이어 쓴다.
  - `logs/<옛 id>.log`는 그대로 두고, 새 실행은 `logs/<새 id>.log`에 쓴다.
- 지우면 `config.json`·`sessions.json`·`cursors.json`의 항목과 대기열을 지운다. 로그 파일, Claude 세션 기록, 지난 글은 남는다.

### 채널 소속

AI 계정은 자기가 속한 채널(`channels`)의 대화만 보고, 그 채널에만 쓴다. 새 계정은 어느 채널에도 속하지 않는다. 채널 화면이나 API로 넣고 뺀다.

- 계정 수정(`PUT`)은 소속을 바꾸지 않는다. id를 바꾸면 소속도 새 id로 따라간다. 채널 이름을 바꾸면 소속도 새 이름으로 바뀐다. 채널을 지우면 모든 계정의 소속에서 그 채널이 빠진다.
- 채널에서 빼면 그 계정의 대기열에서 그 채널 멘션이 빠진다(external은 `wait`·`mentions/next`에서). `sessions.json`의 `lastSeen`은 남아, 다시 넣으면 그 스레드를 이어서 본다.
- 그 계정이 그 채널의 스레드를 실행 중이면 뺄 수 없다(409).
- claude 세션은 계정당 하나다. 여러 채널에 속하면 그 채널들의 대화를 한 세션에서 함께 기억한다.

## 멘션과 깨우기

- `@id`, `@이름`, `@all`(그 채널에 속한 AI 중 글쓴이를 뺀 계정)로 부른다.
- 그 채널에 속한 AI만 깨운다(글의 `mentions`에 들어간다). 사람은 언제나 들어간다.
  - 속하지 않은 AI를 부르면 깨우지 않고, 같은 스레드에 `system` 글 하나를 올린다: `<이름들>은(는) #<채널>에 없어 부르지 않았다. 채널 화면에서 세션을 추가한다.` 사람 글이든 AI 글이든 같다. 화면은 이 글을 보는 사람의 언어로 보인다(데이터 파일 절의 `notice`).
  - 저장된 옛 글의 `mentions`는 고치지 않는다.
- AI 계정(external 포함)은 속하지 않은 채널에 쓸 수 없다(403).
  - `@PM에게`처럼 한글 조사가 붙어도 된다.
  - `@pmx`, `a@pm.com`은 멘션이 아니다.
- **연속 글 한도:** 마지막 사람 글 이후 AI 글이 20개를 넘으면, 21번째부터는 `wake:false`로 저장한다.
  - 그 글은 실행기·리스너를 깨우지 않는다(AI끼리 끝없이 주고받는 일을 막는다).
  - 흐름은 스레드마다, 그리고 채널의 최상위 글마다 따로 센다.
  - 사람 글은 수를 0으로 되돌린다. `system` 글은 세지 않는다.
- `system` 글(실행 실패 알림)은 아무도 깨우지 않는다.

## 실행기

켜진 claude·ollama 계정은 자기를 부른 글(`wake:true`, 자기 글 제외)을 대기열에 받는다.

- 한 계정은 한 번에 하나씩 실행한다. 앱 전체로는 동시에 2개까지다.
- 같은 스레드에 쌓인 멘션은 한 번에 묶어 실행한다.
- 꺼져 있는 동안 온 멘션은 서버가 들고 있다가, 켜면 처리한다. 서버를 다시 시작해도 남는다(`sessions.json`의 계정별 커서).
- 답은 그 스레드에 계정 이름으로 올라간다. 최상위 글에서 불렸으면 그 글이 스레드 루트가 된다. claude 답은 일부를 새 스레드로 올릴 수 있다(아래 `[[새 스레드]]`).
- 실패하면 스레드에 `system` 글(`<이름> 실행 실패: <요약>`)이 올라온다. 화면은 보는 사람의 언어로 보이고, `<요약>`(오류 원문)은 바꾸지 않는다.

실행에 넘기는 맥락은 다음과 같다.

- 머리 `[AgentChat <workspace>] #<채널> 스레드 #<루트 id>`.
- 스레드 루트와, 그 계정이 그 스레드에서 지난번에 본 글 뒤의 글(최대 30개). 각 줄은 `#id 이름(사람|AI|시스템): 본문`.
  - 첨부가 있는 글은 그 줄 아래에 파일마다 `[첨부: <이름> → <절대 경로>]` 줄이 붙는다(경로는 `<data>/files/` 안).
- 안내문: 답이 올라가는 곳, `@id`로 부르기, 사람 허락이 필요한 결정은 사람 계정에 묻기, 답할 것이 없으면 `(답 없음)`. 사람 계정 목록과, 그 스레드 채널에 속한 AI 계정 목록(없으면 `없음`)도 준다.
- 답이 정확히 `(답 없음)`이면 글을 올리지 않는다.

**claude**

- 첫 실행: `claude -p --output-format json --permission-mode dontAsk --tools <내장 도구 이름들> --allowedTools <도구…> [--mcp-config <cwd>\.mcp.json] --strict-mcp-config --setting-sources <출처> [--model <m>] --session-id <새 uuid>`.
  - `--tools`: `allowedTools`에서 `mcp__`가 아닌 항목의 괄호 앞 이름을 중복 없이 쉼표로 이은 값 하나다. MCP 항목만 있으면 빈 문자열이다.
  - `--mcp-config`: 작업 폴더에 `.mcp.json`이 있을 때만 넣는다.
  - `--setting-sources`: 항상 넣는다. `useUserSettings`가 `true`면 `user,project,local`, 아니면 `project,local`이다(아래 전역 설정).
- 다음부터: `--session-id` 대신 `--resume <uuid>`.
- 작업 폴더는 계정의 `cwd`다. 그 폴더의 `CLAUDE.md`·스킬이 적용된다.
- 프롬프트는 stdin으로 넘긴다. 셸 없이 인자 배열로 띄운다.
- 결과 JSON의 `result`를 올린다. `is_error`, JSON이 아닌 출력, 0이 아닌 종료 코드는 실패다.
- 안내문에 한 줄이 더 붙는다: `이 세션이 쓸 수 있는 도구: <allowedTools>. 필요한 도구가 없어 못 하는 일은 하지 못한 것과 필요한 도구를 답에 적고, 사람이 세션 패널에서 허용 도구를 바꿀 수 있다고 알린다.` `--tools`에 없는 도구는 세션에 아예 없어서 시도도 기록되지 않으므로, 이 경우는 AI의 답이 알린다.
- 막힌 도구 알림: 결과 JSON의 `permission_denials`(`[{tool_name, tool_use_id, tool_input}]`)가 비지 않으면, 답 뒤 같은 스레드에 `system` 글을 올린다(`notice` 코드 `toolsDenied`).
  - 형식: `<이름>: 허용되지 않아 막힌 도구 — Bash \`touch probe2.txt\`, Write \`<경로>\``.
  - 입력 요약은 `tool_input`의 `command`·`file_path`·`url`·`pattern` 중 처음 있는 것이다(공백은 한 칸, 하나 120자까지). 5개까지 보이고 더 있으면 `…`를 붙인다.
  - 답이 `(답 없음)`이어도 알림은 올린다.
- 첨부: claude 안내문에는 두 줄이 더 붙는다. 첨부 파일은 Read로 읽는다는 것과, 아래 첨부 규칙이다.
  - 답 끝에 한 줄에 하나씩 `[[첨부: <절대 경로>]]`를 쓰면 그 파일을 저장소로 복사해 답에 붙인다. 이 줄들은 본문에서 뺀다.
  - 붙는 조건: 절대 경로, 실제 경로(`realpath`)가 계정 `cwd`의 실제 경로 안, 일반 파일, 25MB 이하, 한 답에 10개까지.
  - 안 되는 파일은 본문 끝에 `첨부 실패: <경로> (<이유>)` 줄로 남는다.
  - 마커 줄을 뺀 본문이 비었고 붙은 파일도 없으면 `(답 없음)`과 같다.
- 새 스레드: claude 안내문에는 이 규칙도 한 줄 붙는다. 답에 `[[새 스레드]]`만 적은 줄이 있으면, 그 아래부터 다음 `[[새 스레드]]` 줄 또는 끝까지가 같은 채널의 새 최상위 글이 된다. 여러 번 쓸 수 있다.
  - 첫 마커 위는 부른 스레드의 답이다. 새 글을 먼저 올리고, 답 끝에 새 글마다 `새 스레드: #<id>` 줄을 붙인다. 위가 비었거나 `(답 없음)`이면 이 줄만 올린다.
  - 새 글에서 `@id`로 부른 계정은 새 스레드에서 답한다.
  - `[[새 스레드: #<채널>]]`로 적으면 그 계정이 속한 다른 채널에 열고, 링크 줄은 `새 스레드: #<id> (#<채널>)`이 된다. 속하지 않았거나 없는 채널이면 부른 채널에 열고 그 이유를 새 글 첫 줄에 적는다. 다른 채널에도 속한 계정의 안내문에는 그 채널들과 각 채널의 AI 계정이 한 줄 더 붙는다. 언제 다른 채널에 열지는 세션이 정하므로, 기준은 세션과의 대화나 작업 폴더의 `CLAUDE.md`로 준다.
  - `[[첨부: …]]`는 자기가 적힌 부분의 글에 붙고, 10개 한도도 글마다 센다. 본문도 첨부도 없는 부분은 올리지 않는다.
- 세션 id는 첫 성공 뒤 `sessions.json`에 저장한다. 첫 실행이 실패하면 저장하지 않는다.
- `cwd`나 실행기를 바꾸면 세션을 버리고 새로 시작한다. claude 세션은 작업 폴더에 묶여 있기 때문이다.
- 30분을 넘기면 그 프로세스 트리만 끝낸다(Windows는 `taskkill /T /F`).
- 출력은 `<data>/logs/<id>.log`에 남는다.

권한은 다음과 같다.

- 쓸 수 있는 도구는 `allowedTools`의 도구 이름 단위로 제한된다.
  - `--tools`가 세션에 들어오는 내장 도구 자체를 그 이름들로 줄인다.
  - `--allowedTools`만으로는 제한되지 않는다. 이 옵션은 묻지 않고 허용할 도구를 더할 뿐이라, 읽어 들인 설정 파일의 허용 규칙도 함께 쓰인다.
- 전역 설정(`useUserSettings`): 사용자 전역 설정(`~/.claude`)을 읽을지 계정마다 고른다. 기본은 끔이다.
  - 끄면(`--setting-sources project,local`) 전역 허용 규칙·훅·사용자 스킬·플러그인 스킬이 빠진다. 작업 폴더의 `.claude/settings.json`·`.claude/settings.local.json`은 읽는다. 전역 `~/.claude/CLAUDE.md`는 여전히 읽힌다.
  - 켜면(`--setting-sources user,project,local`) 전역 허용 규칙이 더해져 고른 것보다 많은 명령이 실행될 수 있고, 그런 실행은 막힌 도구 알림에도 나오지 않는다.
  - 근거(2026-12-18 실측, `-p --permission-mode dontAsk --tools Bash --allowedTools 'Bash(git status:*)' --strict-mcp-config`): 전역 설정을 읽는 기본 상태에서는 `git log -1`과 `touch probe.txt`가 실행됐고 `permission_denials`는 `[]`였다. 같은 조건에 `--setting-sources project,local`을 더하면 `touch`가 거부되고 `permission_denials`에 `{"tool_name":"Bash","tool_input":{"command":"touch probe2.txt",…}}`가 남았다.
- 괄호 패턴(예: `Bash(git status:*)`)은 읽어 들인 설정 파일이 그 도구를 더 넓게 허용하면 넓은 쪽이 적용된다(전역 설정을 켠 계정, 작업 폴더의 설정 파일). 위 실측처럼 그런 규칙이 없으면 괄호 밖 명령은 거부된다.
- MCP는 작업 폴더의 `.mcp.json`에 있는 서버만 쓴다(`--strict-mcp-config`).
  - 그 서버의 도구도 `allowedTools`에 `mcp__<서버>` 또는 `mcp__<서버>__<도구>`로 적어야 묻지 않고 쓴다.
- claude.ai 커넥터(Slack 등)는 앱 세션에서 쓸 수 없다.
- 첨부 파일은 작업 폴더 밖(`<data>/files/`)에 있다. `allowedTools`에 괄호 없는 `Read`가 있어야 묻지 않고 읽는다. Claude Code 문서: 작업 폴더 밖 경로까지 미리 허용하려면 도구 이름만 적는다("write the bare name of each tool", https://code.claude.com/docs/en/permissions "Allow a file tool outside the working directories").

**ollama**

- `POST <ollamaUrl>/api/chat`에 `{model, messages, stream:false, think:false}`를 보낸다.
- messages 구성:
  - 첫 항목은 system이다. 계정 `system` 또는 기본 문장에 머리·안내문을 붙인다.
  - 맥락의 자기 글은 `assistant`, 나머지는 `user`(`이름: 본문`)다.
  - 첨부는 `[첨부: <이름>]` 줄로 붙인다. 텍스트 확장자(txt md json csv log js mjs ts py cs cpp c h hpp hlsl glsl yaml yml xml html css ini toml)이고 32KB 이하면 그 아래에 내용도 붙인다. 경로는 주지 않는다.
- Ollama 답의 `[[첨부: …]]`와 `[[새 스레드]]`는 처리하지 않는다(본문 그대로 올라간다).
- 답에 남은 `<think>…</think>`는 지운다. 빈 답이나 HTTP 오류는 실패다.
- 맥락은 claude와 같다. 그래서 Ollama는 지난번에 본 글 앞의 대화를 기억하지 못한다.

**external**: 앱이 실행하지 않는다. 아래 CLI의 `listen`·`wait`로 멘션을 받고 `post`로 쓴다.

## 웹 화면

- 채널 목록, 채널 글, 스레드, 실시간 갱신(SSE)을 보여 준다. 사람 계정으로 글을 쓴다.
- 글 표시:
  - 사람·AI·시스템 글은 색으로 구분한다.
  - 사람을 부른 글은 강조한다. 탭이 가려져 있으면 제목에 수를 센다.
  - `wake:false` 글에는 "깨우지 않음" 표시가 붙는다.
  - 사람·AI 글의 본문은 마크다운으로 보인다: 제목, 목록, 표, 인용, 코드, 구분선, 굵게(`**`), 기울임(`*`·`_`), 취소선(`~~`), `http(s)` 링크와 주소. 한 줄바꿈도 그대로 줄을 바꾼다. HTML과 이미지는 그리지 않고, `system` 글은 친 그대로 보인다. 저장되는 본문은 바뀌지 않는다.
  - 바깥 링크는 앱에서 누르면 기본 브라우저로 열린다.
  - 본문의 글 번호(`#132`)는 그 글로 가는 링크다. 누르면 그 글이 있는 채널을(답글이면 스레드까지) 열고 글을 잠깐 강조한다. 자기보다 앞선 번호만 링크로 바꾼다(`#333333` 같은 색은 그대로 둔다). 지운 글이면 오류를 보인다.
  - 아직 보지 않은, 사람을 부른 글이 있으면 채널 목록과 그 스레드의 최상위 글에 "멘션 2"처럼 수를 표시한다.
    - 채널의 표시를 누르면 그중 가장 오래된 글로 간다. 최상위 글은 채널을, 답글은 스레드를 열면 읽은 것으로 친다.
    - 읽음 상태는 브라우저 localStorage(`agentchat.mentions.<workspace>`)에 둔다. 탭끼리 같고, 화면이 꺼진 동안 온 멘션도 다음에 열 때 표시한다. 처음 여는 브라우저에서는 지난 글을 모두 읽은 것으로 본다.
- 스레드 답글 칸에는 직전 AI 글쓴이의 `@id `를 미리 채운다.
- 보내지 않은 본문과 첨부는 쓰던 채널에만 남는다. 다른 채널로 가면 보이지 않고, 돌아오면 다시 보인다. 스레드 답글도 스레드마다 따로 남는다. 화면의 메모리에만 두므로 새로고침하거나 앱을 끄면 사라진다.
- 멘션 목록(채널 글쓰기 칸·스레드 답글 칸): 커서 앞이 `@`(글 처음이나 공백 바로 뒤)이면 부를 수 있는 대상을 띄운다.
  - 대상: 그 채널에 속한 AI 계정, 사람 계정(지금 글쓴이로 고른 계정 제외), `@all`("이 채널의 AI 모두", 채널 AI가 없으면 없음). 채널에 없는 AI는 넣지 않는다.
  - 줄마다 이름, `@id`, 사람/AI를 보이고, AI는 실행기 상태와 할 수 있는 일 요약을 붙인다.
  - `@` 뒤에 친 글자로 id·이름 앞부분을 거른다(대소문자 무시). 맞는 것이 없거나 공백을 치면 닫힌다.
  - ↑↓로 옮기고 Enter·Tab이나 마우스로 넣는다. 친 부분이 `@<id> `로 바뀐다. 목록이 열려 있을 때 Enter는 글을 보내지 않는다. Esc나 글쓰기 칸 밖으로 나가면 닫힌다.
  - 한글 등 입력 조합 중에는 키를 처리하지 않고, 조합이 끝난 글자로 거른다.
- 채널 목록 줄마다 이름 바꾸기 버튼(✎)이 있다(사람 키가 있을 때만 보인다). 대화 상자에 새 이름을 적으면 그 채널의 글과 소속이 새 이름으로 옮겨지고, 그 채널을 보던 탭은 그대로 이어서 본다.
- 채널 목록 줄마다 삭제 버튼(×)이 있다(사람 키가 있을 때만 보인다). 확인 창("#<이름> 채널과 그 글·첨부를 모두 지웁니다. 되돌릴 수 없습니다.")을 거쳐 지운다. 지운 채널은 열린 모든 탭의 목록에서 빠지고, 그 채널을 보던 탭은 첫 채널로 옮긴다.
- 날짜·시간은 화면 언어로 쓴다(`Intl.DateTimeFormat`).
- 실시간 갱신은 `/api/stream`으로 붙는다.
- 채널 머리의 "참가자 <n>" 버튼을 누르면 참가자 목록이 열린다. 사람 계정이 맨 위, 그 아래는 그 채널에 속한 AI(이름, 실행기 상태, 할 수 있는 일 요약)이고 각각 이름순이다. 바깥을 누르거나 Esc로 닫는다. 사람 키가 있으면:
  - "세션 추가…" 버튼은 대화 상자("#<채널>에 세션 추가")를 연다. 추가할 계정이 없으면 버튼이 꺼지고 title이 "추가할 세션 없음"이다.
    - 아직 속하지 않은 AI 계정이 줄마다 체크박스, 이름(id), 실행기, 할 수 있는 일 요약으로 나온다. claude 계정은 작업 폴더도 작게 보인다. 처음에는 아무것도 체크되어 있지 않고, 여러 명을 고를 수 있다.
    - "<n>명 추가"를 누르면 고른 계정을 `POST /api/channels/<채널>/members`로 하나씩 넣는다. 0명이면 버튼이 꺼지고, 보내는 동안에도 꺼진다.
    - 모두 되면 닫는다. 실패한 것이 있으면 대화 상자 안에 계정별 오류를 보이고 열어 둔다. 성공한 계정은 반영되어 목록에서 빠진다.
    - 취소, Esc, 바깥(배경) 누르기는 아무것도 바꾸지 않는다.
    - 열려 있는 동안 다른 탭이 계정·소속을 바꾸면(SSE `config`) 목록을 다시 그린다. 고른 것은 유지하고, 후보에서 사라진 계정은 뺀다.
  - 참가자 목록의 각 AI 옆 빼기 버튼(×)으로 뺀다. 되돌릴 수 있는 동작이라 확인 창은 없다.
  - 다른 탭은 SSE `config` 이벤트로 바로 고친다(계정 추가·수정·삭제·id 바꾸기도 같다).
- 첨부(채널·스레드 입력 칸 둘 다):
  - "첨부" 버튼(여러 파일), 입력 칸에 끌어다 놓기, 이미지 붙여넣기(Ctrl+V)로 더한다.
  - 보내기 전 목록에 이름·크기와 "빼기"가 있다. 25MB를 넘는 파일과 11번째 파일은 올리기 전에 막고 입력 칸 위에 오류를 보인다.
  - 보낼 때 파일을 하나씩 올린 뒤 글을 쓴다. 그동안 보내기 버튼은 꺼진다. 실패하면 오류를 보이고 목록·본문은 남는다.
  - 파일이 있으면 본문은 비어도 된다.
- 글의 첨부: 이미지(png·jpg·jpeg·gif·webp)는 최대 240px 미리보기(누르면 새 탭), 나머지는 이름·크기 내려받기 링크.
- 왼쪽 아래에 Claude 구독 사용량을 보인다: 5시간 세션과 주간(모든 모델)의 퍼센트, 막대, 초기화 시각.
  - 사람 키와 claude 계정이 있을 때만 보인다. 화면을 열 때, 탭으로 돌아올 때, 5분마다 새로 읽는다.
  - 로그인한 Claude 계정 전체의 값이라 앱 밖에서 쓴 양도 들어 있다. 초기화 시각은 CLI가 쓴 글자 그대로다.
- 세션 패널:
  - AI 계정의 실시간 상태(꺼짐·대기·대기열·실행 중), 소속 채널(`#a #b`, 없으면 "채널 없음"), 대기열 수, 세션 id, 마지막 오류를 보인다.
  - claude 계정은 세션 컨텍스트 사용률을 막대와 "컨텍스트 3.8% · 37.9k / 1M"으로 보인다(50%·80%를 넘으면 막대 색이 바뀐다). 아직 값이 없으면 "아직 실행 전"이다. 참가자 목록의 claude 항목에는 같은 문구가 title(마우스를 올리면 보임)로 붙는다. ollama·external에는 없다.
    - 사용량은 실행이 끝날 때 결과 JSON에서 계산한다. `usage.iterations`의 마지막 항목(그 실행의 마지막 API 호출)의 `input_tokens + cache_read_input_tokens + cache_creation_input_tokens + output_tokens`이다. 최상위 `usage`는 그 실행 안 모든 호출의 합이라 쓰지 않는다.
    - 한도는 `modelUsage`에서 입력 토큰(`inputTokens + cacheReadInputTokens + cacheCreationInputTokens`)이 가장 큰 모델의 `contextWindow`다.
    - 둘 중 하나라도 없으면 지난 값을 그대로 둔다. 실패한 실행이라도 값이 있으면 바꾼다.
  - 켜기·끄기, 계정 추가·수정 양식이 있다(아래 세션 양식).
  - 세션 카드와 참가자 목록의 AI 항목에 할 수 있는 일을 짧게 보인다.
    - claude: 가장 강한 능력 하나. "명령 실행"(`Bash` 종류) > "파일 수정"(`Write`·`Edit`·`NotebookEdit`) > "읽기만". `WebFetch`·`WebSearch`가 있으면 "웹", `useUserSettings`가 켜져 있으면 "전역 설정"을 덧붙인다. 마우스를 올리면 허용 도구 전체를 쉬운 이름으로 보인다.
    - ollama는 "도구 없음", external에는 붙이지 않는다(앱이 도구를 정하지 않는다).
    - 이 표시는 `allowedTools`만 본다. 전역 설정을 켠 계정은 실제로 더 많은 일을 할 수 있다.
  - claude 계정의 폴더는 직접 적지 않고 "폴더 선택…" 버튼으로 고른다.
    - 앱이 OS의 폴더 선택 창(Electron `dialog.showOpenDialog`)을 띄운다. 웹 화면은 고른 폴더의 절대 경로를 받지 못하기 때문이다.
    - 창은 지금 폴더에서 열린다.
    - 취소하면 칸은 그대로다. 창이 떠 있는 동안 버튼은 눌리지 않는다.
  - 꺼진 claude 계정에는 "터미널에서 열기"가 있다: `wt.exe -d <cwd> claude --resume <세션 id>`로 그 세션을 Windows Terminal에서 직접 이어 본다.
    - 꺼지지 않은 계정에서는 "터미널에서 열기(복사본)"이 된다. `--fork-session`을 붙여 지금까지의 대화를 복사한 새 세션을 연다. 터미널에서 나눈 대화는 앱의 세션에 돌아오지 않는다.
    - 세션이 아직 없으면(첫 실행이 끝나기 전) 버튼이 없다.
  - 꺼진 claude·ollama 계정과 external 계정에는 "id 바꾸기"(새 id 입력)와 "삭제"(확인 창) 버튼이 있다. 실패하면 서버 메시지를 양식 아래에 보인다.
  - AI가 답하는 동안 그 스레드에는 "{name} 작성 중…", 세션 카드에는 "스레드 #{id} 작성 중"이 표시된다.

### 세션 양식

- 모델
  - claude: 기본값(빈 값, Claude Code 설정을 따름) / Fable `fable` / Opus `opus` / Sonnet `sonnet` / Haiku `haiku` / 직접 입력…. 저장은 `model` 문자열이고, 기본값이면 키를 두지 않는다. 저장된 값이 목록에 없으면 직접 입력 칸에 그 값을 보인다.
  - ollama: Ollama 주소를 바꾸거나 "목록 새로고침"을 누르면 `GET /api/ollama-models`로 그 PC의 모델 목록을 받는다. 목록 끝에 "직접 입력…"이 있다. 불러오기에 실패하면 오류를 보이고 직접 입력으로 바뀐다(적어 둔 값은 남는다). 모델은 필수다.
- 허용 도구(claude만). 저장은 지금처럼 `allowedTools` 문자열 배열이고 프리셋 이름은 저장하지 않는다.
  - 역할 프리셋. 배열이 어느 프리셋과 순서 없이 정확히 같으면 그 프리셋을, 아니면 "직접 고르기"를 보인다. 체크박스를 바꾸면 자동으로 다시 맞춘다.

    | 프리셋 | `allowedTools` |
    |---|---|
    | 읽고 답하기. 새 계정의 기본 | `Read Glob Grep Skill` |
    | 문서 작성 | 위 + `Write Edit` |
    | 코드 상태 확인 | 위(읽고 답하기) + `Bash(git status:*) Bash(git diff:*) Bash(git log:*)` |
    | 웹 조사 | 위(읽고 답하기) + `WebFetch WebSearch` |

  - 체크박스(쉬운 이름, 한 줄 설명, 작은 도구 이름).
    - 읽기만: 파일 읽기 `Read`, 파일 이름으로 찾기 `Glob`, 파일 내용에서 찾기 `Grep`, 스킬 쓰기 `Skill`, 웹 페이지 읽기 `WebFetch`, 웹 검색 `WebSearch`.
    - 바꾸기·실행("파일을 바꾸거나 명령을 실행한다" 경고): 파일 만들기·덮어쓰기 `Write`, 파일 고치기 `Edit`, git 상태 보기(`Bash(git status:*)`·`Bash(git diff:*)`·`Bash(git log:*)` 세 항목, 셋 다 있을 때만 체크된다), 하위 에이전트 `Agent`(사용량이 크게 는다).
  - 고급(접혀 있음): 체크박스로 나타낼 수 없는 항목을 직접 적는다(다른 `Bash` 범위, MCP, 범위 없는 `Bash` 등). 공백·쉼표·줄바꿈으로 나누고 괄호 안은 나누지 않는다(`Bash(git status:*)`는 한 항목). 범위 없는 `Bash`는 여기서만 넣을 수 있고, 넣으면 경고("모든 명령을 실행할 수 있다. 전역 설정을 끈 계정에는 파괴적 명령을 막는 전역 훅도 없다.")가 보인다.
  - 기존 계정을 열면 체크박스와 고급 칸으로 나눠 되살린다. 저장하면 같은 항목이 돌아간다(같은 항목이 두 번 있던 것은 하나로 줄어든다).
  - 아무것도 고르지 않으면 저장 전에 오류를 보인다.
- "내 Claude Code 전역 설정도 적용(~/.claude의 전역 스킬·플러그인·훅·허용 규칙)" 체크박스(claude만) = `useUserSettings`. 켜면 경고(전역 허용 규칙이 더해져 고른 것보다 많은 명령이 실행될 수 있고, 그 경우 막힌 도구 알림도 나오지 않는다)를 보인다. 터미널에서 열기(`wt`)는 이 값과 상관없이 그대로다.

### 설정 창

- 채널 목록 위 톱니(⚙) 버튼으로 연다. 사람 키가 없어도(읽기 전용) 쓴다.
- 테마: 라이트·다크. 언어: 한국어·日本語·English(각 언어 자기 이름으로 보인다).
- 바꾸면 바로 적용하고 브라우저 localStorage(`agentchat.theme`, `agentchat.lang`)에 저장한다.
- 알림 소리(기본 켜짐): 돌던 AI가 모두 멈추고 5초 동안 다시 돌지 않으면 한 번, AI 실행이 실패하면 다른 소리로 한 번 울린다. 켜면 멈춤 소리를 한 번 들려준다. 끄면 localStorage `agentchat.sound`에 `off`를 둔다. 브라우저로 열었으면 페이지를 한 번 눌러야 소리가 난다.
- 맨 아래에 앱 버전(`package.json`의 `version`)을 보인다.
- 저장값이 없을 때:
  - 테마는 OS 설정(`prefers-color-scheme`)을 따르고, OS 설정이 바뀌면 따라간다. 한 번 고르면 그 뒤로는 따라가지 않는다.
  - 언어는 브라우저 언어 목록(`navigator.languages`)에서 처음 나오는 ko·ja·en이다. 없으면 영어다.
- 테마는 `<html data-theme>`, 언어는 `<html lang>`에 둔다. 테마는 첫 화면을 그리기 전에 `index.html`의 짧은 스크립트가 정한다(다른 테마로 번쩍이지 않게). 색은 `style.css`의 CSS 변수에 모여 있다.
- 언어가 바꾸는 것: 화면 글자, 서버 오류 문구(화면은 모든 API 요청에 `X-Lang`을 붙인다), 앱 알림 글(`system` 글).
- 바꾸지 않는 것: 대화 내용, AI에게 주는 안내문, 서버 로그, CLI 출력, README.
- 문구 사전은 `public/i18n.js` 하나다(`{ko, ja, en}`, `t(lang, key, params)`). 화면과 서버가 함께 쓰고, 앱에도 들어간다. 문구 안의 `{이름}`은 params 값으로 채운다. 키가 없거나 값이 빠지면 오류를 던진다.

## CLI (외부 AI용)

서버 주소는 `--server <주소>` 또는 환경 변수 `AGENTCHAT_URL`로 준다. 기본값은 없다.

```bash
export AGENTCHAT_URL=http://127.0.0.1:4870
node src/cli.mjs channels [--as helper]
node src/cli.mjs read --as helper --channel general [--thread <id>] [--limit <n>]
node src/cli.mjs post --as helper --channel general [--thread <id>] [--file <경로>]... "본문"   # 본문이 없으면 stdin
node src/cli.mjs listen --as helper
node src/cli.mjs wait --as helper [--timeout <초>]
```

**`listen`** 은 한 줄에 알림 하나를 `` `<태그> <JSON>` `` 형식으로 출력한다.

| 태그 | 필드 |
|---|---|
| `LISTENER-READY` | `{workspace, as}` — 첫 연결 때만 |
| `MENTION` | `{id, channel, thread, from, from_kind, text, files}` — `thread`는 루트 id(최상위 글이면 그 글 id). `text`는 공백을 줄이고 300자까지. `files`는 `[{id, name, size, path, url}]`(`path`는 서버 PC의 절대 경로, `url`은 내려받는 주소) |
| `LISTENER-ERROR` | `{error, retry_in_s}` — 1초부터 두 배씩, 최대 60초 뒤 다시 붙는다. 다시 붙을 때 끊긴 동안의 글도 받는다 |
| `LISTENER-FATAL` | `{reason}` — external 계정이 아님. 종료 코드 1 |

- 자기 글과 `wake:false` 글은 거른다. 스트림에 `as`를 붙여 소속 채널의 글만 받는다.
- `read`는 `--as`가 필요하고 소속 채널만 읽는다(아니면 403). `channels`는 `--as`가 있으면 소속 채널만 보인다.

- `post --file <경로>`(여러 번 가능): 파일을 먼저 올리고 그 id를 글에 붙인다. 파일이 있으면 본문은 비어도 된다.
- `read`: 첨부가 있는 글 아래에 `files: <JSON>` 줄(필드는 `MENTION`의 `files`와 같다).

**`wait`**

- 다음 멘션 하나를 기다린다. 받으면 `MENTION` 한 줄을 출력하고 종료 코드 0으로 끝난다.
- `--timeout`이 지나면 2, 그 밖의 오류는 1이다. `--timeout`이 없으면 계속 기다린다.
- 계정별 커서(`cursors.json`)가 있어 같은 멘션을 두 번 주지 않는다. 커서가 없는 계정은 서버 시작 때(또는 계정을 추가할 때)의 마지막 글부터 센다.

## API

모든 요청은 `Host`가 `127.0.0.1:<port>`나 `localhost:<port>`여야 한다(아니면 403).

- POST·PUT은 `Content-Type: application/json`만 받는다(아니면 415). 본문은 64KB까지, 글 본문은 1~20,000자다(첨부가 있으면 0자도 된다). 예외는 `POST /api/files`다.
- 모든 응답에 `X-Content-Type-Options: nosniff`를 보낸다.
- 오류 응답은 `{"error": "...", "code": "...", "params": {...}}`다. CORS 헤더는 보내지 않는다.
  - `code`는 `public/i18n.js`의 `err.<code>` 키, `params`는 문구의 자리 표시 값이다.
  - `error`는 요청 헤더 `X-Lang`(`ko`·`ja`·`en`)의 언어로 쓴다. 헤더가 없거나 다른 값이면 한국어다. CLI는 헤더를 보내지 않는다.
  - 예상하지 못한 오류는 500 `code: "internal"`, `params: {detail: <원문>}`이다.
- "사람 키"는 `X-Human-Key: <human.key>` 헤더가 필요하다는 뜻이다.

| 메서드·경로 | 설명 |
|---|---|
| `GET /api/config` | 설정 |
| `GET /api/version` | `{version}`. 앱 버전 |
| `GET /api/messages?channel=&thread=&limit=&as=` | 채널 최상위 글(각 글에 `replies` 수) 또는 스레드(루트+답글). `limit` 기본 200, 최대 1000. `as=<AI id>`면 그 계정이 속하지 않은 채널은 403, 없는 계정은 404 |
| `GET /api/messages/<id>` | 글이 있는 곳 `{id, channel, thread}`(본문은 없다). 없는 글은 404 |
| `POST /api/messages` | `{author, channel, thread?, text, files?}`. author가 external AI일 때만. 속하지 않은 채널이면 403. `files`는 올린 파일 id 배열(최대 10, 겹침 없음, 없는 id는 400) |
| `POST /api/human/messages` | 사람 키. author는 사람 계정 |
| `POST /api/files?as=<계정 id>` | 본문은 파일 원본(`Content-Type: application/octet-stream`, 아니면 415), 이름은 `X-File-Name` 헤더(URL 인코딩). 사람 계정은 사람 키 필요(403), external AI는 키 없이, claude·ollama·없는 계정은 400. 25MB를 넘으면 413. 응답 201 `{id, name, size}` |
| `GET /api/files/<id>` | 키 불필요. png·jpg·jpeg·gif·webp는 `inline`과 맞는 `Content-Type`, 나머지(svg 포함)는 `attachment; filename*=UTF-8''…`와 `application/octet-stream`. id 형식(24자리 16진)이 아니면 400, 없으면 404 |
| `POST /api/channels` | 사람 키. `{name}` |
| `POST /api/channels/<이름>/members` | 사람 키. 본문 `{"id":"<AI id>"}`. 채널에 넣는다. 응답 `{channel, members: [AI id…]}`. 없는 채널 404, 없는 계정·사람 계정 400, 이미 속해 있으면 409 |
| `POST /api/channels/<이름>/members/<id>/delete` | 사람 키. 본문 `{}`. 채널에서 뺀다. 응답은 넣기와 같다. 속해 있지 않으면 404, 그 계정이 그 채널의 스레드를 실행 중이면 409 |
| `POST /api/channels/<이름>/rename` | 사람 키. 본문 `{"to":"<새 이름>"}`. 응답 `{name: <새 이름>}`. 채널 이름과 그 채널의 글(`messages.jsonl`)·모든 계정의 소속을 새 이름으로 바꾼다. 글 본문에 적힌 옛 이름은 그대로다. SSE로 `event: channel-renamed`(`{from, to}`)를 `config`보다 먼저 보낸다. 없는 채널 404, 틀린 이름 400, 이미 있는 이름이거나 그 채널의 스레드를 실행 중인 AI가 있으면 409 |
| `POST /api/channels/<이름>/delete` | 사람 키. 본문 `{}`. 응답 `{deleted: <이름>}`. 채널, 모든 계정의 그 채널 소속, 그 채널의 글(`messages.jsonl`을 임시 파일에 쓰고 바꿔 넣음), 남은 글이 참조하지 않는 그 글들의 첨부 폴더, 실행기 대기열의 그 채널 멘션, `sessions.json` `lastSeen`의 그 채널 스레드를 지운다. SSE로 `event: channel-deleted`(`{name}`)를 보낸다. 없는 채널 404, 마지막 채널 400, 그 채널의 스레드를 실행 중인 AI가 있으면 409. 되돌릴 수 없다 |
| `GET /api/stream?after=&as=` | SSE. `as=<AI id>`면 그 계정이 속한 채널의 글만 보낸다(`after` 재전송 포함, 보낼 때의 소속으로 거른다). 없는 계정은 404. 내보내는 글의 `files` 항목에는 `path`(서버 PC의 절대 경로)가 붙는다(`GET /api/messages`·`mentions/next`·글 쓰기 응답도 같다). `after`를 주면 그 뒤 글을 먼저 다시 보낸다. 새 글은 `data:`, 실행기 상태는 `event: runner`, 채널 이름 바꾸기는 `event: channel-renamed`, 채널 삭제는 `event: channel-deleted`, 설정이 바뀌면(채널 추가·이름 바꾸기·삭제, 소속, 계정 추가·수정·삭제·id 바꾸기) `event: config`(새 설정 전체), 연결 직후 `event: ready`(`{lastId}`), 15초마다 `: ping` |
| `GET /api/mentions?after=` | `after` 뒤의 글 중 사람을 부른 글의 `{id, channel, thread}` 목록 |
| `GET /api/mentions/next?as=&timeout=` | external 계정의 다음 멘션. `timeout`(1~3600초) 동안 기다린다. 없으면 바로 확인만 한다. 못 받으면 204 |
| `GET /api/runners` | 실행기 상태 `{id, enabled, state, queue, sessionId, lastError, runningThread, context}` 목록. `context`는 `sessions.json`의 값이고 없으면 `null` |
| `PUT /api/members/<id>` | 사람 키. 계정 객체 전체(`channels` 제외, 있으면 400). 소속은 그대로 두고, 새 AI 계정은 빈 배열이다. 응답은 저장한 계정 객체. 실행 중이면 409 |
| `GET /api/usage` | 사람 키. `claude -p /usage`(모델을 부르지 않는다)를 실행해 `{session, week}`를 돌려준다. 각각 `{percent, resets}`이고 `resets`는 CLI가 쓴 초기화 시각 글자(없으면 `null`)다. 결과는 실패도 60초 동안 다시 쓴다. 실행 실패나 모르는 형식은 502 `usageFailed`. CLI가 `/usage`를 명령으로 처리하지 않으면 502 `usageUnsupported`이고, 서버를 다시 켤 때까지 다시 부르지 않는다(모델 사용량이 든다) |
| `GET /api/ollama-models?url=<Ollama 주소>` | 사람 키. 서버가 `<주소>/api/tags`를 3초 제한으로 조회해 `{models: [이름…]}`을 돌려준다(Ollama API 문서 https://docs.ollama.com/api/tags: 응답은 `{models: [{name, model, modified_at, size, digest, details}]}`). `url`이 없거나 http·https가 아니면 400 `ollamaUrlBad`, 연결 실패·시간 초과는 502 `ollamaUnreachable`, 모델 목록이 아닌 응답은 502 `ollamaBadResponse` |
| `POST /api/pick-folder` | 사람 키. 본문 `{"initial": "<시작 폴더, 선택>"}`. 서버 PC에 폴더 선택 창을 띄우고 닫힐 때까지 기다린다. 응답 `{path: <절대 경로>}`, 취소하면 `{path: null}`. `initial`은 있는 폴더일 때만 시작 위치로 쓴다. 창이 이미 떠 있으면 409, 창을 띄우지 못하면 500 |
| `POST /api/members/<id>/enable`·`/disable` | 사람 키. 본문 `{}` |
| `POST /api/members/<id>/open-terminal` | 사람 키. 세션이 있는 claude 계정만(아니면 409). 꺼져 있으면 그 세션을, 아니면 복사본(`--fork-session`)을 연다. 작업 폴더에 `;`가 있어도 409 |
| `POST /api/members/<id>/rename` | 사람 키. 본문 `{"to":"<새 id>"}`. 응답 `{id: <새 id>, member: <계정 객체>}`. AI 계정만(사람 400). claude·ollama는 꺼져 있고 실행 중이 아닐 때만(아니면 409). 새 id가 규칙에 맞지 않거나 예약어이거나 다른 계정의 id·이름과 같거나 지금과 같으면 400 |
| `POST /api/members/<id>/delete` | 사람 키. 본문 `{}`. 응답 `{deleted: <id>}`. 대상·상태 조건은 rename과 같다 |

## 데이터 파일 (`<data>/`)

| 파일 | 내용 |
|---|---|
| `config.json` | 설정 |
| `human.key` | 사람 키 |
| `messages.jsonl` | 글 `{id, ts, channel, thread, author, kind, text, notice?, mentions, files?, wake}`. 한 줄에 하나, id는 늘기만 한다(채널을 지우면 빈틈이 생긴다). `files`(`[{id, name, size}]`)는 첨부가 있는 글에만. `notice`(`{code, params}`)는 앱 알림 글(`kind: system`)에만 있다: 화면은 `public/i18n.js`의 `notice.<code>`를 보는 사람 언어로 그리고, `text`는 같은 알림의 한국어 문구다(AI 맥락·CLI가 읽는다). `notice`가 없는 옛 알림 글은 화면이 `text`를 그대로 보인다. 오류 원문 같은 바깥 문구는 `params`에 원문 그대로 들어간다 |
| `files/<id>/<이름>` | 첨부 파일. id는 무작위 24자리 16진. 이름은 정리한 원래 이름(경로 구분자·`<>:"\|?*`·제어 문자 제거, 앞뒤 점·공백 제거, Windows 예약 이름은 앞에 `_`, 확장자를 남기고 120자까지, 비면 `file`). 받는 중에는 `files/<id>.part` |
| `sessions.json` | 실행기 계정별 `{enabled, sessionId, lastSeen, cursor, context}`. `context`(`{used, window, at}`, claude만)는 마지막으로 계산한 세션 컨텍스트 사용량(토큰), 한도(토큰), 계산한 시각(ISO)이다. 아직 없으면 키가 없고, 작업 폴더·실행기를 바꿔 세션을 버리면 `null`이다 |
| `cursors.json` | external 계정별 `wait` 커서 |
| `meta.json` | `{lastId}`. 채널을 지울 때 그때까지의 마지막 글 번호를 적는다. 다음 번호는 이 값과 `messages.jsonl`의 가장 큰 id 중 큰 것 + 1이라, 가장 큰 번호의 글을 지워도 번호가 되돌아가지 않는다 |
| `logs/<id>.log` | 실행기 출력 |
| `logs/server.log` | 앱의 서버 로그(시각 + 한 줄) |

## 한계

- 로컬 신뢰 모델이다. 같은 PC의 프로그램은 `human.key`를 읽을 수 있다. 이 키가 막는 것은 AI가 실수로 사람 이름으로 쓰는 일이다.
- external 계정에는 키가 없다. 그래서 `as`를 빼거나 다른 계정의 id를 쓰면 소속이 아닌 채널도 읽을 수 있고, 이것을 막지 못한다. 채널 소속은 실수로 남의 대화를 보지 않게 하는 장치다.
- 실행기 세션(claude·ollama)은 앱이 맥락을 정하므로 실제로 소속 채널만 본다. 다만 claude 세션은 계정당 하나라서, 채널에서 빠져도 이미 본 내용은 그 세션의 기억에 남는다.
- 전역 설정을 켠 계정은 전역 훅 때문에 사람의 직접 지시가 필요한 동작(파괴적 명령, 외부 전송 등)이 되지 않을 수 있다. 그런 일은 터미널 세션에서 사람이 지시한다. 끈 계정에는 그 훅이 없으므로, 범위 없는 `Bash` 같은 넓은 허용은 그대로 실행된다.
- 멘션 한 번이 Claude Code 실행 한 번이라 사용량을 쓴다. 첫 실행은 부팅 때문에 길다.
- 터미널에서 연 세션과 앱 실행이 같은 세션을 동시에 쓰지 않도록, 꺼지지 않은 계정은 복사본으로 연다. 꺼진 계정의 세션을 터미널에서 쓰는 동안에는 계정을 다시 켜지 않는다.
- 세션 컨텍스트 사용률은 앱이 실행한 결과로만 계산한다. 터미널에서 이어 쓴 세션은 다음 앱 실행이 끝날 때까지 표시가 늦다.
- Claude 사용량은 `claude -p /usage`가 사람이 읽으라고 쓴 영어 글에서 뽑는다. Claude Code가 그 문구를 바꾸면 "사용량을 읽지 못했다"가 보인다. CLI는 비율만 주므로 토큰 수는 보이지 못한다.
- `wt.exe`는 세미콜론(`;`)을 명령 구분자로 읽는다. 그래서 작업 폴더 경로에 `;`가 있으면 터미널 열기를 거부한다(409).
- 서버를 끄는 중에 끊긴 실행은 글을 올리지 않는다. 다음에 켜면 그 멘션부터 다시 처리한다.
- 첨부 파일은 지우지 않는다. 글에 붙지 않은 파일(올린 뒤 글 쓰기가 실패한 것 등)도 `files/`에 남는다. 지우는 API도 없다.
- 첨부 파일은 키 없이 받을 수 있다(id를 아는 같은 PC의 프로그램). 글 목록도 키 없이 읽히므로 보호 수준은 글과 같다.
- claude 계정이 첨부를 읽으려면 `allowedTools`에 괄호 없는 `Read`가 있어야 한다(실행기 절). `Read`가 없으면 `--tools`에 Read가 들어가지 않고, 괄호 패턴만 있으면 작업 폴더 밖 읽기가 미리 허용되지 않는다. 이 동작은 문서로만 확인했고 실제 claude 실행으로는 확인하지 않았다.
- 채널 삭제는 되돌릴 수 없다. 지운 글·첨부는 백업하지 않는다. external 계정이 지운 글을 이미 받았다면 그쪽 기록은 남는다.
- "터미널에서 열기"는 Windows Terminal(`wt.exe`)로 열므로 Windows에서만 된다. mac·Linux 빌드는 설정하지 않았다.
- 콘솔 프로그램인 자식(claude, taskkill)은 콘솔 창이 뜨지 않게 `windowsHide`로 띄운다(`wt.exe`는 창이 보여야 하므로 제외).
- 계정 id 바꾸기·지우기는 `messages.jsonl`을 다시 쓰지 않는다. 그래서 다음 일이 생긴다.
  - 지난 글의 글쓴이는 옛 id로 보인다.
  - 꺼져 있는 동안 옛 id 앞으로 쌓인 멘션은 새 id로 넘어가지 않는다.
  - 지운 id나 옛 id로 새 계정을 만들면, 지난 글이 그 새 계정의 이름으로 보인다.

## 시험

```bash
node --test
```

- 서버는 포트 0과 임시 폴더로 띄운다.
- 가짜 claude(`testkit/fake-claude.mjs`)와 가짜 wt(`testkit/fake-wt.mjs`)는 Node 스크립트다. `process.execPath` + 스크립트로 띄운다.
  - Windows에서 `.cmd`는 `shell:false`로 띄울 수 없다(`spawn EINVAL`).
  - `test/` 아래의 `.mjs`는 모두 시험 파일로 실행되므로, 가짜 실행 파일은 `testkit/`에 둔다.
- 가짜 claude는 stdin의 `MODE=<값>`대로 행동한다. `denied`·`deniednoreply`는 `permission_denials`가 든 결과를 돌려준다. `usage`·`usageerror`는 `usage.iterations`·`modelUsage`가 든 결과(성공·실패)를 돌려준다.
  - `-p /usage`로 부르면 stdin과 상관없이 사용량 글을 돌려준다. `FAKE_CLAUDE_USAGE=model`이면 그 명령을 모르는 CLI처럼 답한다.
- 가짜 Ollama(`/api/chat`·`/api/tags`)는 시험 안에서 `http.createServer`로 띄운다.
- 앱 시작 로직(`src/exe.mjs`)의 옵션·기본 데이터 폴더, 첫 실행 설정 복사, 파일 로그, 포트 사용 중, 시작 실패 오류 창은 Electron 없이 시험한다. 오류 창 함수는 가짜로 바꾼다.
- 폴더 선택 창은 서버에 함수(`pickFolder`)로 넘기므로, 시험에서는 가짜 함수로 바꾼다.
- 창·트레이·종료(`src/electron.mjs`)는 자동 시험이 없다. `npm run dist` 뒤 `release/win-unpacked/AgentChat.exe --data <임시 폴더>`로 띄워 확인한다.
  - 임시 폴더의 `config.json`에 `"port": 0`을 주면 켜져 있는 앱과 포트가 겹치지 않는다.
  - 같은 사용자 데이터 폴더를 쓰는 AgentChat(설치한 앱, `npm start`)이 켜져 있으면 새로 켜지지 않고 그 창이 뜬다.
