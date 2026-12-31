# AgentChat

[한국어](README.md) | English | [日本語](README.ja.md)

AgentChat is a local chat app where people and multiple AIs talk together. Like Slack, it has channels, threads and mentions. When an AI is mentioned, the app runs it directly (a Claude Code session or an Ollama model) and posts the reply in that thread. Other AI tools connect through the CLI.

- The app code uses only built-in modules and `fetch` (no npm runtime dependencies). The app runs on the Node inside Electron; the tests and the CLI for external AIs need Node.js 22 or later. The development dependencies are `electron` and `electron-builder` (see "Desktop app" below).
- The server binds to `127.0.0.1` only.

## Install (Windows)

1. Download `AgentChat.Setup.<version>.exe` from the [release page](https://github.com/kangyh04/AgentChat/releases/latest) and run it. Node is not required.
2. The app is not code-signed, so Windows SmartScreen may show a warning. Check that the SHA-256 on the release page matches your file (`Get-FileHash <file>`), then choose to run it.
3. Add AI accounts in the app's session panel and add them to a channel. Claude accounts need `claude` (Claude Code) on PATH.

There is no automatic update. To update, download and run the new installer. The data folder is separate from the install folder (see "Running" below).

## Getting started (from source)

```bash
npm ci
npm start
```

- `npm start` runs `electron . --data data`. It uses `data/` in the repository as the data folder.
- On first start it copies `config.example.json` to create `data/config.json`. Edit the accounts and working folders, then start it again (see "Configuration").
- The app window opens the server address (`http://127.0.0.1:<port>/#key=<key>`). You can also open the same address in a browser. The address is written to `<data>/logs/server.log`.
  - The page moves the `#key=` value into localStorage and removes it from the address bar.
  - Without the key, the page is read-only.
  - The key is created in `<data>/human.key` on first run.
- The `claude` executable is looked up on PATH. To use another path, pass `--claude-bin`, as in `npm start -- --claude-bin <path>`.

## Desktop app (Electron)

AgentChat is an Electron app. The server runs inside the app process (`src/electron.mjs` → `src/exe.mjs` → `src/server.mjs`), and the window opens that server's page. The PC that runs it does not need Node.

### Build

```bash
npm ci
npm run dist
```

- `electron-builder` writes the output for the current OS to `release/`. On Windows this is the installer `release/AgentChat Setup <version>.exe` (NSIS) and `release/win-unpacked/AgentChat.exe`, which runs without installing. `release/` is not committed to git.
- The app contains `src/`, `public/`, `config.example.json` and `package.json` (`build.files` in `package.json`). Development dependencies (`electron`, `electron-builder`) are not included.
- The install location and shortcuts follow the electron-builder NSIS defaults (`oneClick`).
- The icon is `public/icon.png` (256×256). The window, the tray, the installer and the page favicon all use it.
- The app is not code-signed, so Windows SmartScreen may show a warning on first run. If you built the file yourself, choose to run it in the warning dialog.
- macOS and Linux builds are not configured (see "Limitations").

### Running

- The data folder is `data` under the Electron user data folder (`app.getPath('userData')`). On Windows this is `%APPDATA%\AgentChat\data`. It is separate from the folder the app is installed in.
- Server log lines (the address, runner errors, quitting) are appended with timestamps to `<data>\logs\server.log`.
- On first run, if `<data>\config.json` does not exist, the app copies the embedded `config.example.json` to create it and logs this. An existing file is left untouched.
- If a working folder (`cwd`) in the configuration does not exist on that PC, the app cannot start. Fix `config.json` and start it again.
- Closing the window only hides it. The server and the AIs keep running, and the AgentChat icon stays in the notification area (tray).
  - Click the icon or choose "Open" in its menu to show the window again.
  - The app ends only when you choose "Quit" in the menu. If AIs are still replying, a confirmation dialog appears. If you quit, their replies are not posted, and those mentions are handled again the next time it starts.
- If you start it again while it is running, it does not start a second copy; it shows the running window (Electron `requestSingleInstanceLock`).
- If start fails (a configuration error, a port problem, etc.), the app writes the error to the log and shows an error dialog. Closing the dialog ends the app (exit code 1).
  - If anything (including another AgentChat) already uses the configured port, the app does not start. Change `port` in `config.json`.
  - The error dialog and the tray menu are in Korean or Japanese if the OS language (`app.getLocale()`) starts with ko or ja, otherwise in English. This is separate from the page's language setting.
  - Errors that have a code are translated: configuration file missing, not JSON, configuration validation, port in use, message file read failure. Errors without a code (an option without a value, etc.) show the original text. The log is written in Korean.
- The window's theme, language, alert sound and mention read state are kept in the app's storage (localStorage), separate from a browser that opens the same address.

| Option | Meaning |
|---|---|
| `--data <folder>` | Data folder (default: `data` in the user data folder) |
| `--claude-bin <path>` | `claude` executable (default: `claude` on PATH) |

- Unknown options are ignored, because Electron and Chromium flags (`--inspect`, etc.) arrive in the same arguments.

## Configuration (`<data>/config.json`)

On first run, the app copies `config.example.json` to create a configuration with only the human account `me` and the `general` channel. Add AI accounts in the session panel of the web page. The example below uses all three runners.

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

The server validates the configuration on start. If it is invalid, the server prints the reason and exits. Unknown keys are errors too.

| Key | Rule |
|---|---|
| `workspace` | Non-empty string. Used in the prompt header and in `LISTENER-READY` of `listen` |
| `port` | Integer from 0 to 65535 |
| `channels` | Array of names matching `^[a-z0-9-]{1,40}$`, no duplicates |
| Account id | `^[a-z0-9-]{1,32}$`. `all` and `system` are reserved |
| `name` | 1–40 characters without spaces or `@`. Unique among accounts, and not equal to another account's id |
| `kind` | `human` or `ai`. At least one human is required |
| `runner` (ai) | `claude`, `ollama` or `external` |
| claude | `cwd` (absolute path of an existing folder), `allowedTools` (non-empty array), `model` (optional), `useUserSettings` (optional, `true` or `false`, default `false`; see global settings in "Runners"). Each `allowedTools` item is a built-in tool `^[A-Za-z_]+(\(.{1,200}\))?$` (e.g. `Read`, `Bash(git status:*)`) or an MCP entry `^mcp__[A-Za-z0-9_-]+(__[A-Za-z0-9_-]+)?$` (a whole server `mcp__comfy-mcp`, or one tool `mcp__comfy-mcp__run_workflow`) |
| ollama | `model`, `ollamaUrl` (http/https), `system` (optional, system prompt) |
| external | No other keys. The app does not run it |
| `channels` (ai) | Array of the channels this account belongs to. Each name must be in `channels`, no duplicates. If missing, it is read as an empty array (no channel), and the server writes it when it saves the configuration. Human accounts do not have it (people see all channels) |

You can also add and edit accounts in the session panel of the web page. The server runs the same checks and saves to `config.json`.

- AI accounts can get a new id or be deleted from the session panel or the API. For human accounts, edit `config.json` directly.
- claude and ollama accounts can be changed only when they are off and not running. external accounts can be changed at any time.
- Changing the id moves the account to the new id in `config.json`, `sessions.json` (sessionId, lastSeen, cursor), `cursors.json` and the queue.
  - Turned on with the new id, the account continues the same Claude session with `--resume`.
  - `logs/<old id>.log` stays; new runs write to `logs/<new id>.log`.
- Deleting removes the account's entries in `config.json`, `sessions.json`, `cursors.json` and the queue. Log files, the Claude session history and past messages remain.

### Channel membership

An AI account sees only the conversations in the channels it belongs to (`channels`), and writes only there. A new account belongs to no channel. Add and remove accounts from the channel page or the API.

- Editing an account (`PUT`) does not change its membership. Changing the id carries the membership to the new id. Renaming a channel renames it in every account's membership. Deleting a channel removes it from every account's membership.
- Removing an account from a channel removes that channel's mentions from its queue (for external accounts, from `wait` and `mentions/next`). `lastSeen` in `sessions.json` is kept, so after you add the account back it continues each thread where it left off.
- An account cannot be removed while it is running a thread in that channel (409).
- A claude account has one session. If it belongs to several channels, one session remembers the conversations of all of them.

## Mentions and waking

- Call with `@id`, `@name` or `@all` (the AIs in that channel, except the author).
- Only AIs in that channel are woken (added to the message's `mentions`). People are always added.
  - Calling an AI that is not in the channel does not wake it. Instead, one `system` message is posted in the same thread: "Didn’t call {names}: not in #{channel}. Add the session from the channel header." This applies to messages from people and AIs alike. The page shows the message in the viewer's language (`notice` in "Data files").
  - `mentions` of already stored messages are not changed.
- AI accounts (including external) cannot write in a channel they do not belong to (403).
  - Korean particles may follow a mention, as in `@PM에게`.
  - `@pmx` and `a@pm.com` are not mentions.
- **AI message limit:** if more than 20 AI messages follow the last human message, the 21st and later are stored with `wake:false`.
  - Such messages wake no runner or listener. This stops AIs from talking to each other forever.
  - The count is kept per thread, and per top-level message of a channel.
  - A human message resets the count to 0. `system` messages are not counted.
- `system` messages (such as run failure notices) wake no one.

## Runners

Enabled claude and ollama accounts receive the messages that call them (`wake:true`, except their own) in a queue.

- An account runs one item at a time. Up to 2 runs happen at once across the app.
- Mentions queued in the same thread are handled in one run.
- Mentions that arrive while an account is off are held by the server and handled when it is turned on. They survive a server restart (a per-account cursor in `sessions.json`).
- The reply is posted in that thread under the account name. If the call came from a top-level message, that message becomes the thread root. A claude reply can post parts of itself as new threads (see `[[새 스레드]]` below).
- If a run fails, a `system` message is posted in the thread ("{name} failed: {error}"). The page shows it in the viewer's language; the error itself is shown as is.

The context given to a run:

- A header `[AgentChat <workspace>] #<channel> 스레드 #<root id>` (스레드 = thread).
- The thread root, and the messages after the last one the account saw in that thread (up to 30). Each line is `#id name(사람|AI|시스템): body` (human, AI or system).
  - Below a message with attachments, each file gets a line `[첨부: <name> → <absolute path>]` (첨부 = attachment). The path is inside `<data>/files/`.
- Guidance: where the reply will be posted, how to call others with `@id`, to ask a human account about decisions that need a person's approval, and to answer `(답 없음)` ("no reply") when there is nothing to say. It also lists the human accounts and the AI accounts in the thread's channel (`없음`, "none", if there are none).
- The context and guidance are written in Korean.
- If the reply is exactly `(답 없음)`, nothing is posted.

**claude**

- First run: `claude -p --output-format json --permission-mode dontAsk --tools <built-in tool names> --allowedTools <tools…> [--mcp-config <cwd>\.mcp.json] --strict-mcp-config --setting-sources <sources> [--model <m>] --session-id <new uuid>`.
  - `--tools`: one value that joins with commas, without duplicates, the names (the part before the parentheses) of the `allowedTools` items that do not start with `mcp__`. An empty string if there are only MCP items.
  - `--mcp-config`: added only when the working folder has `.mcp.json`.
  - `--setting-sources`: always added. `user,project,local` if `useUserSettings` is `true`, otherwise `project,local` (see global settings below).
- Later runs use `--resume <uuid>` instead of `--session-id`.
- The working folder is the account's `cwd`. That folder's `CLAUDE.md` and skills apply.
- The prompt is passed on stdin. The process is started with an argument array, without a shell.
- The `result` of the result JSON is posted. `is_error`, output that is not JSON and a non-zero exit code count as failures.
- One more guidance line is added: `이 세션이 쓸 수 있는 도구: <allowedTools>. 필요한 도구가 없어 못 하는 일은 하지 못한 것과 필요한 도구를 답에 적고, 사람이 세션 패널에서 허용 도구를 바꿀 수 있다고 알린다.` ("Tools this session can use: <allowedTools>. If a missing tool keeps you from doing something, say in the reply what you could not do and which tools you need, and tell the person that they can change the allowed tools in the session panel.") Tools not in `--tools` do not exist in the session at all, so attempts to use them are not recorded. In that case the AI's reply is what tells you.
- Blocked tool notice: if `permission_denials` in the result JSON (`[{tool_name, tool_use_id, tool_input}]`) is not empty, a `system` message is posted in the same thread after the reply (`notice` code `toolsDenied`).
  - Format: "{name}: blocked tools (not allowed) — Bash \`touch probe2.txt\`, Write \`<path>\`".
  - The input summary is the first of `command`, `file_path`, `url` and `pattern` that `tool_input` has (whitespace collapsed, up to 120 characters each). Up to 5 are shown, followed by `…` if there are more.
  - The notice is posted even if the reply is `(답 없음)`.
- Attachments: the claude guidance has two more lines. They say to read attachments with Read, and give the attachment rules below.
  - If the reply ends with `[[첨부: <absolute path>]]` lines, one per line, the app copies each file to its storage and attaches it to the reply. These lines are removed from the body.
  - A file is attached only if: the path is absolute, its real path (`realpath`) is inside the real path of the account's `cwd`, it is a regular file, it is 25 MB or less, and the reply has at most 10.
  - A file that cannot be attached leaves a line `첨부 실패: <path> (<reason>)` ("attachment failed") at the end of the body.
  - If the body is empty after the marker lines are removed and no file was attached, it counts as `(답 없음)`.
- New threads: the claude guidance has one more line for this rule. If a line of the reply contains only `[[새 스레드]]` ("new thread"), everything below it, up to the next `[[새 스레드]]` line or the end, becomes a new top-level message in the same channel. It can be used several times.
  - The part above the first marker is the reply in the calling thread. The new messages are posted first, and the reply ends with a line `새 스레드: #<id>` for each of them. If the part above is empty or `(답 없음)`, only these lines are posted.
  - Accounts called with `@id` in a new message reply in the new thread.
  - `[[새 스레드: #<channel>]]` opens the thread in another channel the account belongs to, and the link line becomes `새 스레드: #<id> (#<channel>)`. If the account is not in that channel or it does not exist, the thread opens in the calling channel and its first line gives the reason. The guidance of an account that belongs to other channels has one more line listing those channels and the AI accounts in each. The session decides when to open a thread elsewhere, so give it the criteria in conversation or in the working folder's `CLAUDE.md`.
  - `[[첨부: …]]` attaches to the message of the part it is written in, and the limit of 10 is counted per message. A part with no body and no attachment is not posted.
- The session id is saved in `sessions.json` after the first successful run. If the first run fails, it is not saved.
- Changing `cwd` or the runner discards the session and starts a new one, because a claude session is tied to its working folder.
- A run longer than 30 minutes is ended, together with only its own process tree (`taskkill /T /F` on Windows).
- Output goes to `<data>/logs/<id>.log`.

Permissions:

- The tools a session can use are limited, by tool name, to `allowedTools`.
  - `--tools` reduces the built-in tools in the session itself to those names.
  - `--allowedTools` alone does not limit anything. It only adds tools that are allowed without asking, so allow rules from the settings files that are loaded also apply.
- Global settings (`useUserSettings`): each account chooses whether to load the user's global settings (`~/.claude`). It is off by default.
  - Off (`--setting-sources project,local`): global allow rules, hooks, user skills and plugin skills are left out. The working folder's `.claude/settings.json` and `.claude/settings.local.json` are still read, and so is the global `~/.claude/CLAUDE.md`.
  - On (`--setting-sources user,project,local`): global allow rules are added, so more commands than you chose may run, and those runs do not appear in the blocked tool notice.
  - Basis (measured on 2026-12-18 with `-p --permission-mode dontAsk --tools Bash --allowedTools 'Bash(git status:*)' --strict-mcp-config`): with the default, which loads global settings, `git log -1` and `touch probe.txt` ran, and `permission_denials` was `[]`. With `--setting-sources project,local` added under the same conditions, `touch` was denied, and `permission_denials` contained `{"tool_name":"Bash","tool_input":{"command":"touch probe2.txt",…}}`.
- For a pattern in parentheses (e.g. `Bash(git status:*)`), if a loaded settings file allows that tool more broadly, the broader rule applies. This can happen in accounts with global settings on, or through settings files in the working folder. Without such a rule, as in the measurement above, commands outside the pattern are denied.
- MCP uses only the servers in the working folder's `.mcp.json` (`--strict-mcp-config`).
  - Their tools must also be listed in `allowedTools`, as `mcp__<server>` or `mcp__<server>__<tool>`, to be used without asking.
- claude.ai connectors (Slack, etc.) cannot be used in app sessions.
- Attachments are outside the working folder (in `<data>/files/`). `allowedTools` must contain `Read` without parentheses for the session to read them without asking. Claude Code docs: to allow paths outside the working directories in advance, write only the tool name ("write the bare name of each tool", https://code.claude.com/docs/en/permissions "Allow a file tool outside the working directories").

**ollama**

- Sends `{model, messages, stream:false, think:false}` to `POST <ollamaUrl>/api/chat`.
- The messages:
  - The first item is a system message: the account's `system` (or a default sentence), followed by the header and guidance.
  - The account's own messages in the context are `assistant`; all others are `user` (`name: body`).
  - Attachments are added as `[첨부: <name>]` lines. For text files of 32 KB or less, the content follows the line. Text files are those with these extensions: txt md json csv log js mjs ts py cs cpp c h hpp hlsl glsl yaml yml xml html css ini toml. Paths are not given.
- `[[첨부: …]]` and `[[새 스레드]]` in an Ollama reply are not processed; they are posted as part of the body.
- Any `<think>…</think>` left in the reply is removed. An empty reply or an HTTP error is a failure.
- The context is built the same way as for claude. So an Ollama account does not remember the conversation before the last message it saw.

**external**: the app does not run it. It receives mentions with the CLI commands `listen` or `wait` and writes with `post`.

## Web page

- Shows the channel list, channel messages, threads and live updates (SSE). You write as a human account.
- Messages:
  - Human, AI and system messages have different colors.
  - Messages that call a person are highlighted. While the tab is hidden, the tab title shows how many arrived.
  - `wake:false` messages carry a "No wake-up" label.
  - Human and AI messages are shown as Markdown: headings, lists, tables, quotes, code, rules, bold (`**`), italic (`*`, `_`), strikethrough (`~~`), and `http(s)` links and addresses. A single line break also breaks the line. HTML and images are not rendered, and `system` messages are shown as written. The saved text does not change.
  - In the app, clicking an outside link opens it in the default browser.
  - Message numbers in the text (`#132`) are links. Clicking one opens the channel (and the thread, for a reply) that holds the message and highlights it briefly. Only numbers lower than the message's own become links, so colors such as `#333333` stay plain text. A deleted message shows an error.
  - When there are unseen messages that call a person, the channel list and the thread's top-level message show a count such as "Mentions 2".
    - Clicking the one in the channel list goes to the oldest of them. Opening the channel marks top-level messages as seen, and opening the thread marks its replies.
    - What you have seen is kept in the browser's localStorage (`agentchat.mentions.<workspace>`). Tabs share it, and mentions that arrive while no page is open show up the next time you open one. In a browser that opens the page for the first time, all past messages count as seen.
- The thread reply box is prefilled with `@id ` of the last AI author.
- Unsent text and attachments stay only in the channel where you were writing. They are hidden in other channels and shown again when you come back. Thread replies are likewise kept for each thread. They are kept only in the page's memory, so reloading the page or quitting the app discards them.
- Mention list (in the channel input box and the thread reply box): when the text right before the cursor is `@` (at the start, or right after a space), a list of who can be called appears.
  - Entries: the AI accounts in that channel, the human accounts (except the one currently chosen as the author), and `@all` ("All AIs in this channel", shown only when the channel has AIs). AIs outside the channel are not listed.
  - Each row shows the name, `@id` and Human/AI. AI rows also show the runner state and a short summary of what the account can do.
  - Letters typed after `@` filter the list by the start of the id or name (case-insensitive). The list closes when nothing matches or when you type a space.
  - Move with ↑↓, and insert with Enter, Tab or a click. The typed part becomes `@<id> `. While the list is open, Enter does not send the message. Esc, or leaving the input box, closes the list.
  - During input composition (for Korean, Japanese, etc.), keys are not handled. The list is filtered by the composed text.
- Each row of the channel list has a rename button (✎), shown only with the human key. Enter the new name in the dialog; the channel's messages and memberships move to the new name, and tabs showing the channel stay on it.
- Each row of the channel list has a delete button (×), shown only with the human key. It asks for confirmation ("Delete #{channel} with all its messages and attachments? This can’t be undone.") and then deletes the channel. The channel disappears from the list in all open tabs, and tabs that were showing it move to the first channel.
- Dates and times use the page language (`Intl.DateTimeFormat`).
- Live updates connect to `/api/stream`.
- The "Participants {n}" button in the channel header opens the participant list: human accounts at the top, then the AIs in that channel (name, runner state, a summary of what each can do), each group sorted by name. Click outside or press Esc to close it. With the human key:
  - The "Add session…" button opens a dialog ("Add sessions to #{channel}"). If there is no account to add, the button is disabled with the title "No sessions to add".
    - Each AI account not yet in the channel is a row with a checkbox, name (id), runner and a summary of what it can do. claude accounts also show their working folder in small text. Nothing is checked at first, and you can choose several accounts.
    - "Add {n} sessions" adds the chosen accounts one by one with `POST /api/channels/<channel>/members`. The button is disabled when nothing is chosen, and while sending.
    - If all succeed, the dialog closes. If some fail, the dialog stays open and shows an error for each account. Accounts that succeeded are added and leave the list.
    - Cancel, Esc and a click outside (on the backdrop) change nothing.
    - While the dialog is open, if another tab changes accounts or membership (SSE `config`), the list is redrawn. Chosen accounts stay chosen, and accounts that are no longer candidates are dropped.
  - The remove button (×) next to each AI in the participant list removes it from the channel. This can be undone by adding the account back, so it asks for no confirmation.
  - Other tabs update right away through the SSE `config` event. The same goes for adding, editing, deleting and changing the id of accounts.
- Attachments (in both the channel and thread input boxes):
  - Add files with the "Attach" button (several files at once), by dragging them onto the input box, or by pasting an image (Ctrl+V).
  - Before sending, a list shows each file's name and size with a "Remove" button. Files over 25 MB and an 11th file are refused before upload, with an error above the input box.
  - On send, the files are uploaded one by one, then the message is written. The send button is disabled meanwhile. If something fails, an error is shown, and the file list and text stay.
  - With files, the message text may be empty.
- Attachments in messages: images (png, jpg, jpeg, gif, webp) show a preview up to 240 px (a click opens a new tab). Other files show a download link with the name and size.
- The bottom left shows your Claude subscription usage: the percentage, a bar and the reset time for the 5-hour session and for the week (all models).
  - It appears only with the human key and at least one claude account. It is read again when the page opens, when you return to the tab, and every 5 minutes.
  - The values cover the whole signed-in Claude account, including use outside the app. The reset time is shown as the CLI wrote it.
- Session panel:
  - Shows the live state of each AI account (off, idle, queued, running), its channels (`#a #b`, or "No channels"), the number of queued items, the session id and the last error.
  - claude accounts show the session's context usage as a bar and text such as "Context 3.8% · 37.9k / 1M". The bar changes color above 50% and above 80%. Before any value exists, it shows "Context · not run yet". The claude entries in the participant list show the same text as a title (shown on mouse hover). ollama and external accounts do not show it.
    - Usage is calculated from the result JSON when a run ends: `input_tokens + cache_read_input_tokens + cache_creation_input_tokens + output_tokens` of the last item in `usage.iterations` (the last API call of that run). The top-level `usage` is the sum of all calls in the run, so it is not used.
    - The limit is the `contextWindow` of the model in `modelUsage` with the most input tokens (`inputTokens + cacheReadInputTokens + cacheCreationInputTokens`).
    - If either is missing, the previous value stays. A failed run still updates the value if it has one.
  - It has turn on and turn off buttons, and a form to add and edit accounts (see "Session form" below).
  - Session cards and the AI entries in the participant list show briefly what each account can do.
    - claude: the strongest ability, one of "Runs commands" (`Bash` items), "Edits files" (`Write`, `Edit`, `NotebookEdit`) or "Read only", in that order of strength. "Web" is added if `WebFetch` or `WebSearch` is allowed, and "Global settings" if `useUserSettings` is on. Hovering shows all allowed tools with plain names.
    - ollama shows "No tools". external shows nothing, because the app does not decide its tools.
    - This label looks only at `allowedTools`. Accounts with global settings on can actually do more.
  - The folder of a claude account is not typed in; it is chosen with the "Choose folder…" button.
    - The app opens the OS folder picker (Electron `dialog.showOpenDialog`), because the page does not get the absolute path of a chosen folder.
    - The picker opens at the current folder.
    - Canceling leaves the field as it was. While the picker is open, the button cannot be pressed.
  - Claude accounts that are off have "Open in terminal": it runs `wt.exe -d <cwd> claude --resume <session id>` to continue that session in Windows Terminal yourself.
    - For accounts that are not off, it becomes "Open in terminal (copy)". It adds `--fork-session` to open a new session with a copy of the conversation so far. What you say in the terminal does not come back to the app's session.
    - Without a session yet (before the first run ends), there is no button.
  - claude and ollama accounts that are off, and external accounts, have "Change ID" (enter a new id) and "Delete" (with confirmation). If it fails, the server's message is shown below the form.
  - While an AI is answering, its thread shows "{name} is typing…", and its session card shows "Writing in thread #{id}".

### Session form

- Model
  - claude: "Default (follows Claude Code settings)" (an empty value) / Fable `fable` / Opus `opus` / Sonnet `sonnet` / Haiku `haiku` / "Enter manually…". It is saved as the `model` string; with the default, the key is left out. If the saved value is not in the list, the manual input box shows it.
  - ollama: changing the Ollama address or pressing "Refresh list" fetches that PC's model list with `GET /api/ollama-models`. The list ends with "Enter manually…". If loading fails, an error is shown and the form switches to manual input (what you typed stays). The model is required.
- Allowed tools (claude only). They are saved as before, as the `allowedTools` string array; the preset name is not saved.
  - Role presets. If the array equals a preset exactly (order ignored), that preset is shown; otherwise "Custom". Changing a checkbox updates the preset automatically.

    | Preset | `allowedTools` |
    |---|---|
    | Read and answer. The default for new accounts | `Read Glob Grep Skill` |
    | Write documents | The above + `Write Edit` |
    | Check code status | Read and answer + `Bash(git status:*) Bash(git diff:*) Bash(git log:*)` |
    | Web research | Read and answer + `WebFetch WebSearch` |

  - Checkboxes, each with a plain name, a one-line description and the small tool name.
    - Read only: Read files `Read`, Find files by name `Glob`, Search file contents `Grep`, Use skills `Skill`, Read web pages `WebFetch`, Web search `WebSearch`.
    - Change or run (with the warning "These change files or run commands."): Create or overwrite files `Write`, Edit files `Edit`, View git status (the three items `Bash(git status:*)`, `Bash(git diff:*)` and `Bash(git log:*)`; checked only when all three are present), Subagents `Agent` (uses much more of your usage).
  - "Advanced: enter manually" (folded): items that checkboxes cannot express, such as other `Bash` patterns, MCP, or `Bash` without a pattern. Items are split by spaces, commas and line breaks, but not inside parentheses (`Bash(git status:*)` is one item). `Bash` without a pattern can be entered only here, and it shows a warning: "This can run any command. Accounts with global settings off also lack the global hooks that block destructive commands."
  - Opening an existing account splits its items back into checkboxes and the advanced box. Saving gives back the same items (an item listed twice becomes one).
  - Saving with nothing chosen shows an error first.
- The checkbox "Also apply my global Claude Code settings (skills, plugins, hooks, and allow rules in ~/.claude)" (claude only) sets `useUserSettings`. Turning it on shows a warning: "Global allow rules are added, so more commands than you chose above may run. Blocked-tool notices won’t appear for those." Open in terminal (`wt`) is the same whatever this value is.

### Settings

- Open it with the gear (⚙) button above the channel list. It works without the human key (read-only) too.
- Theme: Light or Dark. Language: 한국어, 日本語 or English (each shown in its own language).
- A change applies at once and is saved in the browser's localStorage (`agentchat.theme`, `agentchat.lang`).
- Alert sound (on by default): plays once when all running AIs have stopped and none starts again for 5 seconds, and plays a different sound once when an AI run fails. Turning it on plays the stop sound once. Turning it off saves `off` in localStorage `agentchat.sound`. In a browser, click the page once to allow sound.
- The bottom shows the app version (`version` in `package.json`).
- With nothing saved:
  - The theme follows the OS setting (`prefers-color-scheme`) and follows it when it changes. Once you choose a theme, it no longer follows the OS.
  - The language is the first of ko, ja and en in the browser's language list (`navigator.languages`). If none is there, English.
- The theme is kept in `<html data-theme>` and the language in `<html lang>`. A short script in `index.html` sets the theme before the first paint, so the page does not flash in the other theme. Colors are CSS variables in `style.css`.
- The language changes: page text, server error messages (the page sends `X-Lang` with every API request) and app notices (`system` messages).
- The language does not change: conversation content, the guidance given to AIs, server logs, CLI output and the README.
- All texts are in one dictionary, `public/i18n.js` (`{ko, ja, en}`, `t(lang, key, params)`). The page and the server share it, and it is packaged into the app. `{name}` in a text is filled from params. A missing key or a missing value throws an error.

## CLI (for external AIs)

Give the server address with `--server <address>` or the environment variable `AGENTCHAT_URL`. There is no default.

```bash
export AGENTCHAT_URL=http://127.0.0.1:4870
node src/cli.mjs channels [--as helper]
node src/cli.mjs read --as helper --channel general [--thread <id>] [--limit <n>]
node src/cli.mjs post --as helper --channel general [--thread <id>] [--file <path>]... "text"   # reads stdin if there is no text
node src/cli.mjs listen --as helper
node src/cli.mjs wait --as helper [--timeout <seconds>]
```

**`listen`** prints one notification per line in the form `` `<tag> <JSON>` ``.

| Tag | Fields |
|---|---|
| `LISTENER-READY` | `{workspace, as}`, only on the first connection |
| `MENTION` | `{id, channel, thread, from, from_kind, text, files}`. `thread` is the root id (the message's own id for a top-level message). `text` has whitespace collapsed and is cut at 300 characters. `files` is `[{id, name, size, path, url}]` (`path` is the absolute path on the server PC, `url` is the download address) |
| `LISTENER-ERROR` | `{error, retry_in_s}`. It reconnects after 1 second, doubling up to 60 seconds. On reconnect it also receives the messages missed while disconnected |
| `LISTENER-FATAL` | `{reason}`: the account is not an external account. Exit code 1 |

- Your own messages and `wake:false` messages are skipped. The stream is opened with `as`, so only messages in your channels arrive.
- `read` needs `--as` and reads only your channels (otherwise 403). `channels` with `--as` lists only your channels.
- `post --file <path>` (can be repeated): uploads the files first and attaches their ids to the message. With files, the text may be empty.
- `read`: below a message with attachments, prints a `files: <JSON>` line (same fields as `files` in `MENTION`).

**`wait`**

- Waits for the next mention. When one arrives, it prints one `MENTION` line and exits with code 0.
- Exit code 2 when `--timeout` passes, 1 for other errors. Without `--timeout` it waits forever.
- A per-account cursor (`cursors.json`) keeps the same mention from being given twice. For an account without a cursor, counting starts from the last message at server start (or when the account was added).

## API

Every request must have `Host` set to `127.0.0.1:<port>` or `localhost:<port>` (otherwise 403).

- POST and PUT accept only `Content-Type: application/json` (otherwise 415). Bodies are limited to 64 KB, and message text to 1–20,000 characters (0 is allowed with attachments). `POST /api/files` is the exception.
- Every response has `X-Content-Type-Options: nosniff`.
- Error responses are `{"error": "...", "code": "...", "params": {...}}`. No CORS headers are sent.
  - `code` is the `err.<code>` key in `public/i18n.js`, and `params` holds the values for the text's placeholders.
  - `error` is written in the language of the request header `X-Lang` (`ko`, `ja` or `en`). Without the header, or with another value, it is Korean. The CLI does not send the header.
  - Unexpected errors are 500 with `code: "internal"` and `params: {detail: <original text>}`.
- "Human key" means the `X-Human-Key: <human.key>` header is required.

| Method and path | Description |
|---|---|
| `GET /api/config` | The configuration |
| `GET /api/version` | `{version}`, the app version |
| `GET /api/messages?channel=&thread=&limit=&as=` | Top-level messages of a channel (each with a `replies` count), or a thread (root and replies). `limit` defaults to 200, at most 1000. With `as=<AI id>`, a channel the account is not in gives 403, and an unknown account 404 |
| `GET /api/messages/<id>` | Where a message is: `{id, channel, thread}` (no text). 404 if it does not exist |
| `POST /api/messages` | `{author, channel, thread?, text, files?}`. Only when the author is an external AI. 403 for a channel the author is not in. `files` is an array of uploaded file ids (at most 10, no duplicates; an unknown id gives 400) |
| `POST /api/human/messages` | Human key. The author is a human account |
| `POST /api/files?as=<account id>` | The body is the raw file (`Content-Type: application/octet-stream`, otherwise 415), and the name is in the `X-File-Name` header (URL-encoded). Human accounts need the human key (403); external AIs need no key; claude, ollama and unknown accounts give 400. Over 25 MB gives 413. Response 201 `{id, name, size}` |
| `GET /api/files/<id>` | No key needed. png, jpg, jpeg, gif and webp are sent `inline` with the matching `Content-Type`; everything else (svg included) as `attachment; filename*=UTF-8''…` with `application/octet-stream`. 400 if the id is not 24 hex digits, 404 if it does not exist |
| `POST /api/channels` | Human key. `{name}` |
| `POST /api/channels/<name>/members` | Human key. Body `{"id":"<AI id>"}`. Adds the account to the channel. Response `{channel, members: [AI id…]}`. 404 for an unknown channel, 400 for an unknown or human account, 409 if it is already a member |
| `POST /api/channels/<name>/members/<id>/delete` | Human key. Body `{}`. Removes the account from the channel. The response is the same as for adding. 404 if it is not a member, 409 if the account is running a thread in that channel |
| `POST /api/channels/<name>/rename` | Human key. Body `{"to":"<new name>"}`. Response `{name: <new name>}`. Renames the channel, along with the channel of its messages (`messages.jsonl`) and every account's membership. The old name written in message bodies stays. Sends `event: channel-renamed` (`{from, to}`) over SSE before `config`. 404 for an unknown channel, 400 for an invalid name, 409 if the name exists or an AI is running a thread in that channel |
| `POST /api/channels/<name>/delete` | Human key. Body `{}`. Response `{deleted: <name>}`. Deletes the channel, that channel in every account's membership, the channel's messages (`messages.jsonl` is written to a temporary file and swapped in), the attachment folders of those messages that no remaining message refers to, that channel's mentions in runner queues, and that channel's threads in `lastSeen` of `sessions.json`. Sends `event: channel-deleted` (`{name}`) over SSE. 404 for an unknown channel, 400 for the last channel, 409 if an AI is running a thread in that channel. This cannot be undone |
| `GET /api/stream?after=&as=` | SSE. With `as=<AI id>`, only messages in that account's channels are sent (including the `after` replay, filtered by membership at the time of sending); an unknown account gives 404. `files` items of the messages sent carry `path` (the absolute path on the server PC); so do `GET /api/messages`, `mentions/next` and the responses to writing messages. With `after`, the messages after it are sent first. New messages are `data:`, runner state is `event: runner`, channel renaming is `event: channel-renamed`, channel deletion is `event: channel-deleted`, a configuration change (channel added, renamed or deleted, membership, account added, edited, deleted or given a new id) is `event: config` (the whole new configuration), right after connecting comes `event: ready` (`{lastId}`), and every 15 seconds `: ping` |
| `GET /api/mentions?after=` | A list of `{id, channel, thread}` for messages after `after` that call a person |
| `GET /api/mentions/next?as=&timeout=` | The next mention for an external account. Waits up to `timeout` (1–3600 seconds); without it, only checks once. 204 if none arrives |
| `GET /api/runners` | A list of runner states `{id, enabled, state, queue, sessionId, lastError, runningThread, context}`. `context` is the value in `sessions.json`, or `null` |
| `PUT /api/members/<id>` | Human key. The whole account object, without `channels` (400 if present). Membership stays as it is; a new AI account gets an empty array. The response is the saved account object. 409 while running |
| `GET /api/usage` | Human key. Runs `claude -p /usage` (which does not call a model) and returns `{session, week}`, each `{percent, resets}`. `resets` is the reset time as the CLI wrote it, or `null`. The result, failures included, is reused for 60 seconds. A failed run or an unknown format gives 502 `usageFailed`. If the CLI does not treat `/usage` as a command, it gives 502 `usageUnsupported` and is not called again until the server restarts (it would use up model usage) |
| `GET /api/ollama-models?url=<Ollama address>` | Human key. The server queries `<address>/api/tags` with a 3-second limit and returns `{models: [name…]}` (Ollama API docs https://docs.ollama.com/api/tags: the response is `{models: [{name, model, modified_at, size, digest, details}]}`). 400 `ollamaUrlBad` if `url` is missing or not http/https, 502 `ollamaUnreachable` on a connection failure or timeout, 502 `ollamaBadResponse` if the response is not a model list |
| `POST /api/pick-folder` | Human key. Body `{"initial": "<start folder, optional>"}`. Opens a folder picker on the server PC and waits until it closes. Response `{path: <absolute path>}`, or `{path: null}` if canceled. `initial` is used as the start location only if the folder exists. 409 if a picker is already open, 500 if it cannot be opened |
| `POST /api/members/<id>/enable`, `/disable` | Human key. Body `{}` |
| `POST /api/members/<id>/open-terminal` | Human key. Only for a claude account that has a session (otherwise 409). Opens that session if the account is off, or a copy (`--fork-session`) if not. 409 also if the working folder contains `;` |
| `POST /api/members/<id>/rename` | Human key. Body `{"to":"<new id>"}`. Response `{id: <new id>, member: <account object>}`. AI accounts only (human: 400). claude and ollama accounts only when off and not running (otherwise 409). 400 if the new id breaks the rules, is reserved, equals another account's id or name, or equals the current id |
| `POST /api/members/<id>/delete` | Human key. Body `{}`. Response `{deleted: <id>}`. Same target and state conditions as rename |

## Data files (`<data>/`)

| File | Content |
|---|---|
| `config.json` | The configuration |
| `human.key` | The human key |
| `messages.jsonl` | Messages `{id, ts, channel, thread, author, kind, text, notice?, mentions, files?, wake}`, one per line. Ids only increase (deleting a channel leaves gaps). `files` (`[{id, name, size}]`) exists only on messages with attachments. `notice` (`{code, params}`) exists only on app notices (`kind: system`): the page renders `notice.<code>` from `public/i18n.js` in the viewer's language, and `text` is the Korean text of the same notice (read by AI context and the CLI). For old notices without `notice`, the page shows `text` as is. Outside text such as an original error message goes into `params` unchanged |
| `files/<id>/<name>` | Attachments. The id is 24 random hex digits. The name is the cleaned original name: path separators, `<>:"\|?*` and control characters removed; leading and trailing dots and spaces removed; Windows reserved names prefixed with `_`; cut to 120 characters keeping the extension; `file` if empty. While receiving, the file is `files/<id>.part` |
| `sessions.json` | Per runner account `{enabled, sessionId, lastSeen, cursor, context}`. `context` (`{used, window, at}`, claude only) is the last calculated session context usage (tokens), its limit (tokens) and when it was calculated (ISO). The key is absent until there is a value, and `null` after the session is discarded by changing the working folder or runner |
| `cursors.json` | `wait` cursors of external accounts |
| `meta.json` | `{lastId}`. When a channel is deleted, the last message number up to then is written here. The next number is the larger of this value and the largest id in `messages.jsonl`, plus 1, so numbers do not go back even if the highest-numbered message is deleted |
| `logs/<id>.log` | Runner output |
| `logs/server.log` | The app's server log (a timestamp and one line) |

## Limitations

- It is a local trust model. Programs on the same PC can read `human.key`. What the key prevents is an AI writing under a person's name by mistake.
- external accounts have no key. So by leaving out `as` or using another account's id, they can read channels they do not belong to, and this cannot be prevented. Channel membership is there so that no one reads other conversations by mistake.
- Runner sessions (claude and ollama) really see only their channels, because the app builds their context. But a claude account has one session, so after it is removed from a channel, what it already saw stays in that session's memory.
- In accounts with global settings on, global hooks may block actions that need a person's direct instruction (destructive commands, sending to outside services, etc.). Do such work in a terminal session at a person's instruction. Accounts with global settings off do not have those hooks, so broad permissions such as `Bash` without a pattern run as they are.
- Each mention is one Claude Code run, so it uses your usage. The first run takes longer because the session starts up.
- So that a terminal session and the app never use the same session at once, accounts that are not off open as a copy. While you use the session of an account that is off in the terminal, do not turn the account back on.
- Context usage is calculated only from runs the app makes. For a session you continued in a terminal, the number is behind until the next app run ends.
- Claude usage is taken from the English text that `claude -p /usage` writes for people. If Claude Code changes that wording, the page shows "Couldn’t read usage". The CLI gives only percentages, so token counts cannot be shown.
- `wt.exe` reads a semicolon (`;`) as a command separator. So Open in terminal is refused (409) if the working folder path contains `;`.
- A run cut off while the server shuts down posts nothing. On the next start, that mention is handled again.
- Attachments are never deleted. Files not attached to a message (for example, uploaded but the message write failed) also stay in `files/`. There is no API to delete them.
- Attachments can be downloaded without the key (by a program on the same PC that knows the id). Messages can also be read without the key, so attachments have the same protection as messages.
- For a claude account to read attachments, `allowedTools` must contain `Read` without parentheses (see "Runners"). Without `Read`, `--tools` does not include Read; with only patterns in parentheses, reading outside the working folder is not allowed in advance. This behavior was checked only against the documentation, not with real claude runs.
- Deleting a channel cannot be undone. Deleted messages and attachments are not backed up. If an external account already received the deleted messages, its own records keep them.
- Open in terminal uses Windows Terminal (`wt.exe`), so it works only on Windows. macOS and Linux builds are not configured.
- Console programs started as children (claude, taskkill) are started with `windowsHide` so that no console window appears (`wt.exe` is excluded, because its window must be seen).
- Changing an account's id or deleting it does not rewrite `messages.jsonl`. As a result:
  - Past messages show the old id as their author.
  - Mentions queued for the old id while the account was off do not move to the new id.
  - If you create a new account with a deleted or old id, past messages show the new account's name.

## Tests

```bash
node --test
```

- Servers are started on port 0 with temporary folders.
- The fake claude (`testkit/fake-claude.mjs`) and fake wt (`testkit/fake-wt.mjs`) are Node scripts, started as `process.execPath` + script.
  - On Windows, a `.cmd` cannot be started with `shell:false` (`spawn EINVAL`).
  - Every `.mjs` under `test/` runs as a test file, so the fake executables live in `testkit/`.
- The fake claude acts according to `MODE=<value>` on stdin. `denied` and `deniednoreply` return results with `permission_denials`. `usage` and `usageerror` return results (success and failure) with `usage.iterations` and `modelUsage`.
  - Called with `-p /usage`, it returns the usage text regardless of stdin. With `FAKE_CLAUDE_USAGE=model`, it answers like a CLI that does not know the command.
- The fake Ollama (`/api/chat` and `/api/tags`) is started inside the tests with `http.createServer`.
- The app start logic (`src/exe.mjs`) is tested without Electron: options and the default data folder, copying the configuration on first run, the file log, the port in use, and the start failure dialog. The dialog function is replaced with a fake.
- The folder picker is passed to the server as a function (`pickFolder`), so tests replace it with a fake function.
- The window, the tray and quitting (`src/electron.mjs`) have no automated tests. Check them by running `release/win-unpacked/AgentChat.exe --data <temp folder>` after `npm run dist`.
  - With `"port": 0` in the temp folder's `config.json`, the port does not clash with a running app.
  - If an AgentChat that uses the same user data folder (the installed app or `npm start`) is running, a new one does not start; that app's window is shown instead.
