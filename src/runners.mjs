// AI 실행기: claude(세션을 이어 실행) / ollama. 계정마다 대기열을 두고 계정 안에서는 하나씩 돌린다.
import { spawn } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, extname, isAbsolute, join, relative, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { canSee, isMentionFor, readJson, rootOf, writeJson } from './store.mjs';
import { FILE_LIMIT, MAX_FILES, cleanFileName, filePath, filesDir, newFileId } from './files.mjs';

export const MAX_CONCURRENT_RUNS = 2;
export const RUN_TIMEOUT_MS = 30 * 60 * 1000;
export const NO_REPLY = '(답 없음)';
const CONTEXT_LIMIT = 30;
const SUMMARY_LIMIT = 500;
const DENIAL_LIMIT = 5;
const DENIAL_INPUT_LIMIT = 120;
const KIND_LABEL = { human: '사람', ai: 'AI', system: '시스템' };
// Ollama는 파일을 읽지 못해, 이 확장자의 작은 텍스트 첨부는 내용을 맥락에 붙인다.
const OLLAMA_TEXT_EXT = new Set(['txt', 'md', 'json', 'csv', 'log', 'js', 'mjs', 'ts', 'py', 'cs', 'cpp', 'c', 'h', 'hpp', 'hlsl', 'glsl', 'yaml', 'yml', 'xml', 'html', 'css', 'ini', 'toml']);
const OLLAMA_INLINE_LIMIT = 32 * 1024;
const ATTACH_RE = /^\s*\[\[첨부:\s*(.+?)\s*\]\]\s*$/;
// [[새 스레드]] 또는 [[새 스레드: #<채널>]]. 채널을 잡으므로 split 결과는 [앞, 채널, 부분, 채널, 부분, …]이다.
const NEW_THREAD_RE = /^[^\S\n]*\[\[새 스레드(?::[^\S\n]*#?([^\]\n]+?))?[^\S\n]*\]\][^\S\n]*$/m;

export const isRunner = (m) => m?.kind === 'ai' && (m.runner === 'claude' || m.runner === 'ollama');
const summary = (s) => s.trim().slice(-SUMMARY_LIMIT);

// 결과 JSON의 permission_denials를 한 줄로: 도구 이름과 입력 요약(command·file_path·url·pattern 중 있는 것), 최대 5개.
export function denialText(denials) {
  const items = denials.slice(0, DENIAL_LIMIT).map((d) => {
    const input = ['command', 'file_path', 'url', 'pattern'].map((k) => d?.tool_input?.[k]).find((v) => typeof v === 'string');
    if (input === undefined) return String(d?.tool_name);
    const one = input.replace(/\s+/g, ' ').trim();
    return `${d.tool_name} \`${one.length > DENIAL_INPUT_LIMIT ? `${one.slice(0, DENIAL_INPUT_LIMIT - 1)}…` : one}\``;
  });
  return `${items.join(', ')}${denials.length > DENIAL_LIMIT ? ', …' : ''}`;
}

// 세션 컨텍스트 사용량 {used, window}. used는 이 실행의 마지막 API 호출(usage.iterations 마지막)의 입력·캐시·출력 토큰 합,
// window는 입력 토큰(입력+캐시 읽기+캐시 만들기)이 가장 큰 모델의 contextWindow. 최상위 usage는 실행 안 모든 호출의 합이라 쓰지 않는다.
// 둘 중 하나라도 없으면 null.
const CALL_KEYS = ['input_tokens', 'cache_read_input_tokens', 'cache_creation_input_tokens', 'output_tokens'];
const MODEL_INPUT_KEYS = ['inputTokens', 'cacheReadInputTokens', 'cacheCreationInputTokens'];
const isCount = (n) => Number.isFinite(n) && n >= 0;
const sum = (o, keys) => keys.reduce((total, k) => total + o[k], 0);
export function contextUsage(r) {
  const last = Array.isArray(r?.usage?.iterations) ? r.usage.iterations.at(-1) : undefined;
  if (!last || !CALL_KEYS.every((k) => isCount(last[k]))) return null;
  const models = Object.values(r.modelUsage ?? {}).filter((m) => MODEL_INPUT_KEYS.every((k) => isCount(m?.[k])));
  if (!models.length) return null;
  const main = models.reduce((a, b) => (sum(b, MODEL_INPUT_KEYS) > sum(a, MODEL_INPUT_KEYS) ? b : a));
  if (!Number.isFinite(main.contextWindow) || main.contextWindow <= 0) return null;
  return { used: sum(last, CALL_KEYS), window: main.contextWindow };
}

function killTree(child) {
  if (process.platform !== 'win32') return child.kill('SIGKILL');
  spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { shell: false, windowsHide: true })
    .on('error', (err) => console.error(`taskkill 실패(pid ${child.pid}): ${err.message}`));
}

export class Runners {
  constructor({ dataDir, store, config, post, claudeCommand, runTimeoutMs, onState }) {
    this.dataDir = dataDir;
    this.path = join(dataDir, 'sessions.json');
    this.logDir = join(dataDir, 'logs');
    this.store = store;
    this.post = post;
    this.claudeCommand = claudeCommand;
    this.runTimeoutMs = runTimeoutMs;
    this.onState = onState;
    this.sessions = existsSync(this.path) ? readJson(this.path) : {};
    this.pending = new Map(); // 계정 id → 처리할 멘션 글(id 순)
    this.running = new Map(); // 계정 id → { thread, child? }
    this.lastError = new Map();
    store.on('message', (m) => this.#onMessage(m));
    this.reload(config);
  }

  reload(config) {
    const prev = this.config;
    this.config = config;
    for (const id of this.pending.keys()) if (!isRunner(config.members[id])) this.pending.delete(id);
    for (const [id, m] of Object.entries(config.members)) {
      if (!isRunner(m)) continue;
      const old = prev?.members[id];
      if (!this.sessions[id]) this.sessions[id] = { enabled: false, sessionId: null, lastSeen: {}, cursor: this.store.maxId };
      // claude 세션은 실행기·작업 폴더에 묶여 있어 바뀌면 이어 쓸 수 없다.
      else if (old && (old.runner !== m.runner || old.cwd !== m.cwd)) {
        Object.assign(this.sessions[id], { sessionId: null, lastSeen: {}, cursor: this.store.maxId, context: null });
      }
      this.pending.set(id, this.store.since(this.sessions[id].cursor).filter((msg) => this.#wants(id, msg)));
      this.#emit(id);
    }
    this.#save();
    this.#pump();
  }

  ids() {
    return [...this.pending.keys()];
  }

  state(id) {
    const s = this.sessions[id];
    const run = this.running.get(id);
    const queue = this.pending.get(id).length;
    const state = run ? 'running' : !s.enabled ? 'off' : queue ? 'queued' : 'idle';
    return { id, enabled: s.enabled, state, queue, sessionId: s.sessionId, lastError: this.lastError.get(id) ?? null, runningThread: run?.thread ?? null, context: s.context ?? null };
  }

  states() {
    return this.ids().map((id) => this.state(id));
  }

  // id를 바꾼 계정의 세션(sessionId·lastSeen·cursor)을 새 id로 옮긴다. 뒤이어 reload를 부른다.
  rename(from, to) {
    this.sessions[to] = this.sessions[from];
    this.forget(from);
  }

  forget(id) {
    delete this.sessions[id];
    this.pending.delete(id);
    this.lastError.delete(id);
  }

  // 지운 글(채널 삭제)을 대기열과 스레드별 마지막 본 글에서 뺀다.
  drop(ids) {
    for (const [id, queue] of this.pending) {
      this.pending.set(id, queue.filter((m) => !ids.has(m.id)));
      this.#emit(id);
    }
    for (const s of Object.values(this.sessions)) {
      for (const root of Object.keys(s.lastSeen)) if (ids.has(Number(root))) delete s.lastSeen[root];
    }
    this.#save();
  }

  setEnabled(id, enabled) {
    this.sessions[id].enabled = enabled;
    this.#save();
    this.#emit(id);
    this.#pump();
  }

  // 끝내는 중에 끊긴 실행은 글을 올리지 않고 lastSeen도 옮기지 않는다. 다시 켜면 그 멘션부터 처리한다.
  async stop() {
    this.stopped = true;
    for (const run of this.running.values()) {
      if (run.child?.exitCode === null) killTree(run.child);
      run.abort.abort();
    }
    await Promise.allSettled([...this.running.values()].map((run) => run.done));
  }

  // 채널에서 빠진 계정은 그 채널 멘션을 받지 않는다(reload가 대기열을 다시 만들 때도 같다).
  #wants(id, m) {
    return isMentionFor(m, id) && canSee(this.config.members[id], m.channel) && m.id > (this.sessions[id].lastSeen[rootOf(m)] ?? 0);
  }

  #onMessage(m) {
    for (const [id, queue] of this.pending) {
      if (!this.#wants(id, m)) continue;
      queue.push(m);
      this.#emit(id);
    }
    this.#pump();
  }

  #emit(id) {
    this.onState(this.state(id));
  }

  #save() {
    writeJson(this.path, this.sessions);
  }

  #pump() {
    while (this.running.size < MAX_CONCURRENT_RUNS) {
      // 가장 오래 기다린 멘션을 가진 계정부터.
      const next = [...this.pending]
        .filter(([id, q]) => q.length && this.sessions[id].enabled && !this.running.has(id))
        .sort((a, b) => a[1][0].id - b[1][0].id)[0];
      if (!next) return;
      const done = this.#run(next[0]);
      this.running.get(next[0]).done = done;
    }
  }

  async #run(id) {
    const member = this.config.members[id];
    const s = this.sessions[id];
    const root = rootOf(this.pending.get(id)[0]);
    // 같은 스레드에 쌓인 멘션은 한 번에 묶는다.
    this.pending.set(id, this.pending.get(id).filter((m) => rootOf(m) !== root));
    const [rootMsg, ...replies] = this.store.thread(root);
    const context = [rootMsg, ...replies.filter((m) => m.id > (s.lastSeen[root] ?? 0)).slice(-CONTEXT_LIMIT)];
    const lastIncluded = context.at(-1).id;
    const run = { thread: root, abort: new AbortController() };
    this.running.set(id, run);
    this.#emit(id);

    let text;
    let files = [];
    const threads = []; // [[새 스레드]] 아래 부분 {to, text, files}. to는 적은 채널(없으면 undefined)
    let denials = [];
    let error;
    try {
      if (member.runner === 'claude') {
        const result = await this.#claude(id, member, run, [this.#header(rootMsg), ...context.map((m) => this.#line(m)), '', ...this.#guidance(member, rootMsg.channel)].join('\n'));
        denials = result.denials;
        const [first, ...marked] = result.text.split(NEW_THREAD_RE);
        ({ text, files } = this.#attachments(member, first));
        for (let i = 0; i < marked.length; i += 2) threads.push({ to: marked[i], ...this.#attachments(member, marked[i + 1]) });
      } else {
        text = await this.#ollama(id, member, run, rootMsg, context);
      }
    } catch (err) {
      error = err;
    }
    if (this.stopped) return;
    let replyId = null;
    try {
      // 화면은 자기보다 앞선 번호만 링크로 바꾸므로 새 글을 답보다 먼저 올린다.
      const links = threads.filter((p) => p.text || p.files.length)
        .map((p) => this.#openThread(id, rootMsg.channel, p));
      if (links.length) text = [text === NO_REPLY ? '' : text, ...links].filter(Boolean).join('\n');
      // 첨부 줄을 떼어 낸 뒤 본문도 첨부도 없으면 (답 없음)과 같다.
      const silent = !files.length && (!text || text === NO_REPLY);
      if (!error && !silent) replyId = this.post({ author: id, channel: rootMsg.channel, thread: root, text, files }).id;
    } catch (err) {
      error = err; // 본문 한도를 넘는 답 등
    }
    if (error) {
      this.lastError.set(id, error.message);
      this.post({ author: 'system', channel: rootMsg.channel, thread: root, notice: { code: 'runFailed', params: { name: member.name, error: error.message } } });
    } else {
      this.lastError.delete(id);
    }
    // 답(없어도) 뒤에 막힌 도구를 알린다. --tools에 없는 도구는 세션에 없어 여기 나오지 않는다(안내문이 맡는다).
    if (denials.length) this.post({ author: 'system', channel: rootMsg.channel, thread: root, notice: { code: 'toolsDenied', params: { name: member.name, tools: denialText(denials) } } });

    // 자기 답 글까지 본 것으로 친다. 단 실행 중에 스레드에 끼어든 글이 있으면 그 글을 건너뛰지 않는다.
    const interleaved = replyId && this.store.thread(root).some((m) => m.id > lastIncluded && m.id < replyId);
    s.lastSeen[root] = Math.max(s.lastSeen[root] ?? 0, replyId && !interleaved ? replyId : lastIncluded);
    this.running.delete(id);
    if (this.pending.has(id)) {
      this.pending.set(id, this.pending.get(id).filter((m) => this.#wants(id, m)));
      if (!this.pending.get(id).length) s.cursor = this.store.maxId;
      this.#emit(id);
    }
    this.#save();
    this.#pump();
  }

  // 새 최상위 글을 올리고 답에 붙일 링크 줄을 돌려준다. 속하지 않은 채널이면 내용을 잃지 않게 부른 채널에 올린다.
  #openThread(id, channel, { to = channel, text, files }) {
    const joined = this.config.members[id].channels.includes(to);
    const m = this.post({
      author: id,
      channel: joined ? to : channel,
      text: joined ? text : `#${to}에 열지 못해 여기에 연다(이 세션이 속한 채널이 아니다).\n${text}`.trim(),
      files,
    });
    return `새 스레드: #${m.id}${m.channel === channel ? '' : ` (#${m.channel})`}`;
  }

  #name(id) {
    if (id === 'system') return '시스템';
    return this.config.members[id]?.name ?? id; // 설정 파일에서 지운 계정의 옛 글
  }

  #header(rootMsg) {
    return `[AgentChat ${this.config.workspace}] #${rootMsg.channel} 스레드 #${rootMsg.id}`;
  }

  #line(m) {
    const files = (m.files ?? []).map((f) => `[첨부: ${f.name} → ${filePath(this.dataDir, f)}]`);
    return [`#${m.id} ${this.#name(m.author)}(${KIND_LABEL[m.kind]}): ${m.text}`, ...files].join('\n');
  }

  // Ollama 맥락: 작은 텍스트 첨부는 내용을, 그 밖에는 이름만 붙인다.
  #ollamaText(m) {
    const files = (m.files ?? []).map((f) => {
      const inline = OLLAMA_TEXT_EXT.has(extname(f.name).slice(1).toLowerCase()) && f.size <= OLLAMA_INLINE_LIMIT;
      return inline ? `[첨부: ${f.name}]\n${readFileSync(filePath(this.dataDir, f), 'utf8')}` : `[첨부: ${f.name}]`;
    });
    return [m.text, ...files].join('\n');
  }

  // claude 답 끝의 [[첨부: <절대 경로>]] 줄을 떼어 내고, 작업 폴더 안의 일반 파일만 저장소로 복사해 붙인다.
  #attachments(member, result) {
    const lines = result.split('\n');
    const paths = lines.map((l) => ATTACH_RE.exec(l)?.[1]).filter(Boolean);
    const body = lines.filter((l) => !ATTACH_RE.test(l)).join('\n').trim();
    const files = [];
    const failures = [];
    const root = realpathSync(member.cwd);
    for (const path of paths) {
      const reason = this.#attachProblem(root, path, files.length);
      if (reason) {
        failures.push(`첨부 실패: ${path} (${reason})`);
        continue;
      }
      const real = realpathSync(path);
      const f = { id: newFileId(), name: cleanFileName(basename(path)), size: statSync(real).size };
      mkdirSync(join(filesDir(this.dataDir), f.id));
      copyFileSync(real, filePath(this.dataDir, f));
      files.push(f.id);
    }
    return { text: [body, ...failures].filter(Boolean).join('\n'), files };
  }

  #attachProblem(root, path, attached) {
    if (attached >= MAX_FILES) return `${MAX_FILES}개를 넘는다`;
    if (!isAbsolute(path)) return '절대 경로가 아니다';
    let real;
    try {
      real = realpathSync(path);
    } catch {
      return '없는 파일이다';
    }
    const rel = relative(root, real);
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return '작업 폴더 밖이다';
    const stat = statSync(real);
    if (!stat.isFile()) return '일반 파일이 아니다';
    if (stat.size > FILE_LIMIT) return `${FILE_LIMIT / 1024 / 1024}MB를 넘는다`;
    return null;
  }

  #guidance(member, channel) {
    const members = Object.entries(this.config.members);
    const others = member.channels.filter((c) => c !== channel);
    const list = (kind, ch = channel) => members.filter(([, m]) => m.kind === kind && canSee(m, ch)).map(([id, m]) => `${id}(${m.name})`).join(', ') || '없음';
    const humans = members.filter(([, m]) => m.kind === 'human').map(([id]) => `@${id}`).join(' 또는 ');
    return [
      '안내:',
      `- 네 최종 답이 이 스레드에 ${member.name}으로 올라간다.`,
      '- 다른 계정을 부르려면 @id를 쓴다.',
      `- 사용자 허락이 필요한 결정은 ${humans}로 묻고 답을 기다린다. 허락은 사람 글로만 인정한다.`,
      `- 답할 것이 없으면 정확히 ${NO_REPLY}.`,
      `- 사람 계정: ${list('human')}`,
      `- 이 채널(#${channel})의 AI 계정: ${list('ai')}`,
      ...(member.runner === 'claude' ? [
        '- 글의 첨부 파일은 [첨부: <이름> → <절대 경로>]로 보인다. 첨부 파일은 Read로 읽는다.',
        `- 파일을 붙이려면 답 끝에 한 줄에 하나씩 [[첨부: <절대 경로>]]를 쓴다. 이 작업 폴더(${member.cwd}) 안의 파일만 되고, 하나 ${FILE_LIMIT / 1024 / 1024}MB, ${MAX_FILES}개까지다.`,
        '- 이 스레드의 주제가 아닌 새로운 일은 새 스레드로 연다. 답에 [[새 스레드]]만 적은 줄을 넣으면 그 아래가 같은 채널의 새 글로 올라가고, 거기서 @id로 부른 계정은 새 스레드에서 답한다. 그 줄 위만 이 스레드에 올라간다. 여러 번 쓸 수 있다.',
        ...(others.length ? [`- 네가 속한 다른 채널: ${others.map((c) => `#${c}(AI: ${list('ai', c)})`).join(', ')}. 그 채널에서 할 이야기는 [[새 스레드: #<채널>]] 줄로 그 채널에 새 글을 연다. 그 채널의 AI는 이 스레드를 보지 못할 수 있으니 필요한 내용을 새 글에 적는다.`] : []),
        `- 이 세션이 쓸 수 있는 도구: ${member.allowedTools.join(', ')}. 필요한 도구가 없어 못 하는 일은 하지 못한 것과 필요한 도구를 답에 적고, 사람이 세션 패널에서 허용 도구를 바꿀 수 있다고 알린다.`,
      ] : []),
    ];
  }

  #claude(id, member, run, prompt) {
    const s = this.sessions[id];
    const sessionId = s.sessionId ?? randomUUID();
    // --allowedTools는 묻지 않고 허용할 도구를 더할 뿐이라, 쓸 수 있는 내장 도구 자체를 --tools로 줄인다.
    const builtins = [...new Set(member.allowedTools.filter((t) => !t.startsWith('mcp__')).map((t) => t.split('(')[0]))];
    // claude.ai 커넥터 등 다른 MCP 설정은 막고, 작업 폴더의 .mcp.json만 쓴다.
    const mcpConfig = join(member.cwd, '.mcp.json');
    const args = [
      '-p', '--output-format', 'json', '--permission-mode', 'dontAsk',
      '--tools', builtins.join(','),
      '--allowedTools', ...member.allowedTools,
      ...(existsSync(mcpConfig) ? ['--mcp-config', mcpConfig] : []),
      '--strict-mcp-config',
      // 사용자 전역 설정(~/.claude/settings.json)의 허용 규칙·훅·플러그인은 계정이 켰을 때만 읽는다.
      '--setting-sources', member.useUserSettings ? 'user,project,local' : 'project,local',
      ...(member.model ? ['--model', member.model] : []),
      s.sessionId ? '--resume' : '--session-id', sessionId,
    ];
    const log = join(this.logDir, `${id}.log`);
    appendFileSync(log, `\n=== ${new Date().toISOString()} 스레드 #${run.thread} ${args.join(' ')}\n`);
    const [file, ...pre] = this.claudeCommand;
    return new Promise((resolve, reject) => {
      const child = spawn(file, [...pre, ...args], { cwd: member.cwd, shell: false, windowsHide: true });
      run.child = child;
      let out = '';
      let err = '';
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        killTree(child);
      }, this.runTimeoutMs);
      child.stdout.on('data', (d) => {
        out += d;
        appendFileSync(log, d);
      });
      child.stderr.on('data', (d) => {
        err += d;
        appendFileSync(log, d);
      });
      child.stdin.on('error', () => {}); // 일찍 끝난 자식의 EPIPE는 종료 코드로 드러난다
      child.stdin.end(prompt);
      child.on('error', (e) => {
        clearTimeout(timer);
        reject(new Error(`실행하지 못했다: ${e.message}`));
      });
      child.on('close', (code) => {
        clearTimeout(timer);
        if (timedOut) return reject(new Error(`시간 초과(${this.runTimeoutMs / 1000}초)`));
        if (code !== 0) return reject(new Error(`종료 코드 ${code}: ${summary(err || out)}`));
        let r;
        try {
          r = JSON.parse(out);
        } catch {
          return reject(new Error(`출력이 JSON이 아니다: ${summary(out)}`));
        }
        // 실패한 결과라도 사용량이 있으면 남긴다(저장은 #run 끝에서).
        const context = contextUsage(r);
        if (context) s.context = { ...context, at: new Date().toISOString() };
        if (r.is_error) return reject(new Error(`오류 결과: ${summary(String(r.result))}`));
        if (typeof r.result !== 'string' || typeof r.session_id !== 'string') return reject(new Error('결과 JSON에 result·session_id 문자열이 없다'));
        s.sessionId = r.session_id;
        resolve({ text: r.result.trim(), denials: Array.isArray(r.permission_denials) ? r.permission_denials : [] });
      });
    });
  }

  async #ollama(id, member, run, rootMsg, context) {
    const system = member.system ?? `너는 ${member.name}이다. 채팅방에서 너를 부른 글에 한국어로 짧게 답한다.`;
    const messages = [
      { role: 'system', content: [system, '', this.#header(rootMsg), ...this.#guidance(member, rootMsg.channel)].join('\n') },
      ...context.map((m) => (m.author === id ? { role: 'assistant', content: m.text } : { role: 'user', content: `${this.#name(m.author)}: ${this.#ollamaText(m)}` })),
    ];
    const body = JSON.stringify({ model: member.model, messages, stream: false, think: false });
    const log = join(this.logDir, `${id}.log`);
    appendFileSync(log, `\n=== ${new Date().toISOString()} 스레드 #${rootMsg.id}\n${body}\n`);
    let res;
    let text;
    try {
      res = await fetch(`${member.ollamaUrl.replace(/\/+$/, '')}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal: AbortSignal.any([AbortSignal.timeout(this.runTimeoutMs), run.abort.signal]),
      });
      text = await res.text();
    } catch (err) {
      if (err.name === 'TimeoutError') throw new Error(`시간 초과(${this.runTimeoutMs / 1000}초)`);
      throw new Error(`요청 실패: ${err.message}${err.cause ? ` (${err.cause.code ?? err.cause.message})` : ''}`);
    }
    appendFileSync(log, `${res.status} ${text}\n`);
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${summary(text)}`);
    let data;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error(`응답이 JSON이 아니다: ${summary(text)}`);
    }
    // think:false를 무시하는 모델도 있어 남은 생각 출력을 지운다.
    const reply = String(data.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
    if (!reply) throw new Error('빈 답');
    return reply;
  }
}
