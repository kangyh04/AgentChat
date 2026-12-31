// http 서버: API + 정적 파일 + SSE + 실행기 관리. 127.0.0.1에만 묶는다. 앱(src/electron.mjs)이 띄운다.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createReadStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { open, readFile, rm } from 'node:fs/promises';
import { pipeline } from 'node:stream/promises';
import { extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Store, canSee, isMentionFor, parseMentions, readJson, rootOf, writeJson } from './store.mjs';
import { Runners, isRunner } from './runners.mjs';
import { readUsage } from './usage.mjs';
import { FILE_ID_RE, FILE_LIMIT, MAX_FILES, cleanFileName, filePath, filesDir, findFile, newFileId } from './files.mjs';
import { CodedError, LANGS, t } from '../public/i18n.js';

const BODY_LIMIT = 64 * 1024;
const TEXT_LIMIT = 20000;
const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 1000;
const MAX_WAIT_S = 3600;
const OLLAMA_TAGS_TIMEOUT_MS = 3000;
const PING_MS = 15000;
const USAGE_CACHE_MS = 60 * 1000;
const ID_RE = /^[a-z0-9-]{1,32}$/;
const CHANNEL_RE = /^[a-z0-9-]{1,40}$/;
const NAME_RE = /^[^\s@]{1,40}$/;
const TOOL_RE = /^[A-Za-z_]+(\(.{1,200}\))?$/;
const MCP_TOOL_RE = /^mcp__[A-Za-z0-9_-]+(__[A-Za-z0-9_-]+)?$/;
const isTool = (t) => typeof t === 'string' && (t.startsWith('mcp__') ? MCP_TOOL_RE : TOOL_RE).test(t);
// claude 인자로 들어가므로 '-'로 시작하지 못하게 한다.
const CLAUDE_MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._:[\]-]{0,99}$/;
const RESERVED = new Set(['all', 'system']);
const CONFIG_KEYS = ['workspace', 'port', 'channels', 'members'];
const MEMBER_KEYS = {
  human: ['name', 'kind'],
  claude: ['name', 'kind', 'runner', 'cwd', 'allowedTools', 'model', 'useUserSettings', 'channels'],
  ollama: ['name', 'kind', 'runner', 'model', 'ollamaUrl', 'system', 'channels'],
  external: ['name', 'kind', 'runner', 'channels'],
};
// 정적 파일 경로를 계산할 가상 루트. 이 경로를 실제로 읽지는 않는다.
const STATIC_ROOT = resolve('/public');
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png' };
// 첨부 중 브라우저에 바로 보여 주는 형식. svg를 포함한 나머지는 모두 내려받기다(스크립트 실행 방지).
const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const FILE_LIMIT_MB = FILE_LIMIT / 1024 / 1024;
const { version } = readJson(new URL('../package.json', import.meta.url));

// 응답은 {error, code, params}. error는 요청 헤더 X-Lang(ko·ja·en, 그 밖에는 ko)의 언어로 쓴다.
class HttpError extends CodedError {
  constructor(status, code, params) {
    super(code, params);
    this.status = status;
  }
}
const fail = (status, code, params) => {
  throw new HttpError(status, code, params);
};
const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
const isFolder = (p) => isAbsolute(p) && existsSync(p) && statSync(p).isDirectory();
const isText = (v) => typeof v === 'string' && v.trim() !== '';

export function validateMember(id, m) {
  const at = `members.${id}`;
  if (!ID_RE.test(id) || RESERVED.has(id)) throw new CodedError('memberId', { at, re: String(ID_RE) });
  if (!isObject(m)) throw new CodedError('memberNotObject', { at });
  if (typeof m.name !== 'string' || !NAME_RE.test(m.name) || RESERVED.has(m.name)) throw new CodedError('memberName', { at });
  if (m.kind !== 'human' && m.kind !== 'ai') throw new CodedError('memberKind', { at });
  if (m.kind === 'ai' && !['claude', 'ollama', 'external'].includes(m.runner)) throw new CodedError('memberRunner', { at });
  const shape = m.kind === 'human' ? 'human' : m.runner;
  const extra = Object.keys(m).filter((k) => !MEMBER_KEYS[shape].includes(k));
  if (extra.length) throw new CodedError('memberUnknownKeys', { at, keys: extra.join(', ') });
  if (shape === 'claude') {
    if (typeof m.cwd !== 'string' || !isFolder(m.cwd)) throw new CodedError('memberCwd', { at });
    if (!Array.isArray(m.allowedTools) || !m.allowedTools.length) throw new CodedError('memberToolsEmpty', { at });
    const bad = m.allowedTools.findIndex((tool) => !isTool(tool));
    if (bad !== -1) {
      throw new CodedError('memberToolBad', { at, item: JSON.stringify(m.allowedTools[bad]), toolRe: String(TOOL_RE), mcpRe: String(MCP_TOOL_RE) });
    }
    if (m.model !== undefined && (typeof m.model !== 'string' || !CLAUDE_MODEL_RE.test(m.model))) throw new CodedError('memberClaudeModel', { at, re: String(CLAUDE_MODEL_RE) });
    if (m.useUserSettings !== undefined && typeof m.useUserSettings !== 'boolean') throw new CodedError('memberUseUserSettings', { at });
  }
  if (shape === 'ollama') {
    if (!isText(m.model)) throw new CodedError('memberModelMissing', { at });
    if (typeof m.ollamaUrl !== 'string' || !URL.canParse(m.ollamaUrl) || !['http:', 'https:'].includes(new URL(m.ollamaUrl).protocol)) {
      throw new CodedError('memberOllamaUrl', { at });
    }
    if (m.system !== undefined && !isText(m.system)) throw new CodedError('memberSystem', { at });
  }
}

export function validateConfig(c) {
  if (!isObject(c)) throw new CodedError('configNotObject');
  const extra = Object.keys(c).filter((k) => !CONFIG_KEYS.includes(k));
  if (extra.length) throw new CodedError('configUnknownKeys', { keys: extra.join(', ') });
  if (!isText(c.workspace)) throw new CodedError('configWorkspace');
  if (!Number.isInteger(c.port) || c.port < 0 || c.port > 65535) throw new CodedError('configPort');
  if (!Array.isArray(c.channels) || !c.channels.every((ch) => typeof ch === 'string' && CHANNEL_RE.test(ch)) || new Set(c.channels).size !== c.channels.length) {
    throw new CodedError('configChannels', { re: String(CHANNEL_RE) });
  }
  if (!isObject(c.members)) throw new CodedError('configMembers');
  for (const [id, m] of Object.entries(c.members)) validateMember(id, m);
  const entries = Object.entries(c.members);
  if (!entries.some(([, m]) => m.kind === 'human')) throw new CodedError('configNoHuman');
  const names = entries.map(([, m]) => m.name);
  if (new Set(names).size !== names.length) throw new CodedError('configNamesDup');
  for (const [id, m] of entries) if (m.name !== id && Object.hasOwn(c.members, m.name)) throw new CodedError('memberNameIsId', { at: `members.${id}` });
  for (const [id, m] of entries) {
    const chs = m.channels ?? []; // 소속이 없던 옛 설정
    if (m.kind === 'ai' && (!Array.isArray(chs) || !chs.every((ch) => c.channels.includes(ch)) || new Set(chs).size !== chs.length)) {
      throw new CodedError('memberChannels', { at: `members.${id}` });
    }
  }
}

export function loadConfig(dataDir) {
  const path = join(dataDir, 'config.json');
  if (!existsSync(path)) throw new CodedError('configMissing', { path });
  let config;
  try {
    config = readJson(path);
  } catch (err) {
    throw new CodedError('configBadJson', { path, detail: err.message });
  }
  validateConfig(config);
  for (const m of Object.values(config.members)) if (m.kind === 'ai') m.channels ??= [];
  return config;
}

function sendJson(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(body));
}

async function readBody(req) {
  const type = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') fail(415, 'contentTypeJson');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size <= BODY_LIMIT) chunks.push(chunk);
  }
  if (size > BODY_LIMIT) fail(400, 'bodyTooLarge', { limit: BODY_LIMIT });
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    fail(400, 'bodyNotJson');
  }
  if (!isObject(body)) fail(400, 'bodyNotObject');
  return body;
}

// PC Ollama의 모델 이름 목록. GET <주소>/api/tags → {models: [{name, model, modified_at, size, digest, details}]}
// (https://docs.ollama.com/api/tags)
async function ollamaModels(url) {
  let res;
  try {
    res = await fetch(`${url.replace(/\/+$/, '')}/api/tags`, { signal: AbortSignal.timeout(OLLAMA_TAGS_TIMEOUT_MS) });
  } catch (err) {
    fail(502, 'ollamaUnreachable', { url, detail: err.cause?.code ?? err.cause?.message ?? err.message });
  }
  const data = await res.json().catch(() => null);
  if (!res.ok || !Array.isArray(data?.models) || !data.models.every((m) => typeof m?.name === 'string')) fail(502, 'ollamaBadResponse', { url, status: res.status });
  return data.models.map((m) => m.name);
}

function intParam(url, name, min, max) {
  const raw = url.searchParams.get(name);
  if (raw === null) return null;
  if (!/^\d+$/.test(raw) || Number(raw) < min || Number(raw) > max) fail(400, 'badInt', { name, min, max });
  return Number(raw);
}

// public/ 폴더에서 정적 파일을 읽는다(패키지된 앱에서는 app.asar 안).
function readPublicFile(key) {
  return readFile(join(fileURLToPath(new URL('../public/', import.meta.url)), key));
}

async function serveStatic(req, res, url) {
  if (req.method !== 'GET') fail(404, 'notFound');
  let path;
  try {
    path = decodeURIComponent(url.pathname);
  } catch {
    fail(400, 'badPath');
  }
  const file = resolve(STATIC_ROOT, `.${path === '/' ? '/index.html' : path}`);
  const rel = relative(STATIC_ROOT, file);
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) fail(403, 'outsidePublic');
  let data;
  try {
    data = await readPublicFile(rel.split(sep).join('/'));
  } catch {
    fail(404, 'staticNotFound');
  }
  res.writeHead(200, { 'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(data);
}

// pickFolder(시작 폴더 | undefined): 폴더 선택 창을 띄워 고른 절대 경로를, 취소면 null을 돌려준다.
export async function startServer({ dataDir, claudeCommand, wtCommand, pickFolder, runTimeoutMs }) {
  let config = loadConfig(dataDir);
  const configPath = join(dataDir, 'config.json');
  mkdirSync(join(dataDir, 'logs'), { recursive: true });
  mkdirSync(filesDir(dataDir), { recursive: true });
  const keyPath = join(dataDir, 'human.key');
  if (!existsSync(keyPath)) writeFileSync(keyPath, randomBytes(24).toString('hex'));
  const humanKey = readFileSync(keyPath, 'utf8').trim();
  let port;
  let picking = false;
  let usage = null; // 마지막으로 읽은(읽는 중인) 구독 사용량 {at, result}. 탭이 여럿이어도 claude를 겹쳐 띄우지 않는다.

  const store = new Store(dataDir);
  const cursorsPath = join(dataDir, 'cursors.json');
  const cursors = existsSync(cursorsPath) ? readJson(cursorsPath) : {};
  const syncCursors = () => {
    for (const [id, m] of Object.entries(config.members)) if (m.runner === 'external' && cursors[id] === undefined) cursors[id] = store.maxId;
    writeJson(cursorsPath, cursors);
  };
  syncCursors();

  const clients = new Map(); // SSE 응답 → 그 연결이 이 채널의 글을 받는지(as로 붙은 AI는 소속 채널만)
  const sse = (res, event, data) => res.write(`${event ? `event: ${event}\n` : ''}data: ${JSON.stringify(data)}\n\n`);
  const broadcast = (event, data) => {
    for (const res of clients.keys()) sse(res, event, data);
  };

  // 나가는 글의 첨부에 서버 PC의 절대 경로를 붙인다(데이터 폴더를 옮겨도 맞게, 저장하지 않고 그때 만든다).
  const withPaths = (m) => (m.files ? { ...m, files: m.files.map((f) => ({ ...f, path: filePath(dataDir, f) })) } : m);

  function attachedFiles(ids) {
    if (ids === undefined) return [];
    if (!Array.isArray(ids) || ids.length > MAX_FILES || new Set(ids).size !== ids.length) {
      fail(400, 'filesArray', { max: MAX_FILES });
    }
    return ids.map((id) => findFile(dataDir, id) ?? fail(400, 'fileNotFound', { id: String(id) }));
  }

  // 첨부가 있으면 본문은 비어도 된다. 앱 알림 글(author system)은 text 대신 notice {code, params}를 받아,
  // 화면이 보는 사람 언어로 그릴 notice와 AI 맥락·CLI가 읽을 한국어 text를 함께 저장한다.
  function post({ author, channel, thread, text, files, notice }) {
    const kind = author === 'system' ? 'system' : config.members[author].kind;
    if (kind === 'system') text = t('ko', `notice.${notice.code}`, notice.params);
    if (!config.channels.includes(channel)) fail(404, 'channelNotFound', { channel: String(channel) });
    const attached = attachedFiles(files);
    if (typeof text !== 'string' || text.length > TEXT_LIMIT || (!attached.length && !text.trim())) {
      fail(400, attached.length ? 'textTooLong' : 'textLength', { max: TEXT_LIMIT });
    }
    if (thread !== undefined && thread !== null) {
      if (!Number.isInteger(thread)) fail(400, 'threadNotInt');
      const parent = store.get(thread);
      if (!parent) fail(404, 'messageNotFound', { id: thread });
      if (parent.thread !== null || parent.channel !== channel) fail(400, 'parentInvalid');
    }
    if (kind === 'ai' && !canSee(config.members[author], channel)) fail(403, 'notInChannel', { id: author, channel });
    // 앱 공지는 아무도 깨우지 않는다(실패 알림이 실패를 부르는 고리 방지).
    const named = kind === 'system' ? [] : parseMentions(text, config.members, author, channel);
    const mentions = named.filter((id) => canSee(config.members[id], channel));
    const m = store.append({ channel, thread, author, kind, text, notice: kind === 'system' ? notice : undefined, mentions, files: attached });
    const outside = named.filter((id) => !mentions.includes(id));
    if (outside.length) {
      post({ author: 'system', channel, thread: rootOf(m), notice: { code: 'outsideMention', params: { names: outside.map((id) => config.members[id].name).join(', '), channel } } });
    }
    return m;
  }

  // 본문을 임시 파일에 받아 저장소로 옮긴다. 한도를 넘으면 끝까지 읽어 버린 뒤 413(요청을 끊으면 응답을 보낼 수 없다).
  async function receiveFile(req, name) {
    const id = newFileId();
    const tmp = join(filesDir(dataDir), `${id}.part`);
    const fh = await open(tmp, 'wx');
    let size = 0;
    try {
      try {
        for await (const chunk of req) {
          size += chunk.length;
          if (size <= FILE_LIMIT) await fh.write(chunk);
        }
      } finally {
        await fh.close();
      }
      if (size > FILE_LIMIT) fail(413, 'fileTooLarge', { mb: FILE_LIMIT_MB });
      mkdirSync(join(filesDir(dataDir), id));
      renameSync(tmp, filePath(dataDir, { id, name }));
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
    return { id, name, size };
  }

  // 실행기보다 먼저 구독해, 글이 그 글로 바뀐 실행기 상태보다 먼저 나가게 한다.
  const waiters = new Set();
  store.on('message', (m) => {
    for (const [res, sees] of clients) if (sees(m.channel)) sse(res, null, withPaths(m));
    for (const check of waiters) check();
  });

  const runners = new Runners({
    dataDir, store, config, post, claudeCommand, runTimeoutMs,
    onState: (state) => broadcast('runner', state),
  });

  const takeMention = (as) => {
    if (cursors[as] === undefined) return undefined; // 기다리는 동안 id가 바뀌었거나 지운 계정
    const m = store.since(cursors[as]).find((msg) => isMentionFor(msg, as) && canSee(config.members[as], msg.channel));
    if (m) {
      cursors[as] = m.id;
      writeJson(cursorsPath, cursors);
    }
    return m;
  };

  function requireHuman(req) {
    const given = req.headers['x-human-key'];
    if (typeof given !== 'string' || given.length !== humanKey.length || !timingSafeEqual(Buffer.from(given), Buffer.from(humanKey))) {
      fail(403, 'humanKey');
    }
  }

  function member(id) {
    if (!Object.hasOwn(config.members, id)) fail(404, 'memberNotFound', { id: String(id) });
    return config.members[id];
  }

  function runnerMember(id) {
    if (!isRunner(member(id))) fail(400, 'notRunner', { id });
    return config.members[id];
  }

  // 계정 id 바꾸기·지우기는 AI 계정만, 실행기 계정은 꺼져 있고 실행 중이 아닐 때만 한다.
  function manageableAi(id) {
    const m = member(id);
    if (m.kind !== 'ai') fail(400, 'aiOnlyManage', { id });
    if (isRunner(m) && runners.state(id).state !== 'off') fail(409, 'mustBeOff', { id });
    return m;
  }

  // 설정을 검사해 저장하고 화면(SSE config)에 알린다.
  function saveConfig(next) {
    try {
      validateConfig(next);
    } catch (err) {
      fail(400, err.code, err.params);
    }
    config = next;
    writeJson(configPath, config);
    broadcast('config', config);
  }
  const saveMembers = (members) => saveConfig({ ...config, members });

  const channelMembers = (name) => Object.keys(config.members).filter((id) => config.members[id].kind === 'ai' && config.members[id].channels.includes(name));
  function setChannels(id, channels) {
    saveMembers({ ...config.members, [id]: { ...config.members[id], channels } });
    runners.reload(config); // 대기열을 소속에 맞춰 다시 만든다
  }

  function joinChannel(name, id) {
    if (!config.channels.includes(name)) fail(404, 'channelNotFound', { channel: name });
    if (typeof id !== 'string' || !Object.hasOwn(config.members, id) || config.members[id].kind !== 'ai') fail(400, 'notAi', { id: String(id) });
    if (config.members[id].channels.includes(name)) fail(409, 'alreadyInChannel', { id, channel: name });
    setChannels(id, [...config.members[id].channels, name]);
    return { channel: name, members: channelMembers(name) };
  }

  // 대기열의 그 채널 멘션은 빠지고 lastSeen은 남는다(다시 넣으면 이어서 본다).
  function leaveChannel(name, id) {
    const m = Object.hasOwn(config.members, id) ? config.members[id] : null;
    if (!config.channels.includes(name) || m?.kind !== 'ai' || !m.channels.includes(name)) fail(404, 'memberNotInChannel', { id, channel: name });
    const running = isRunner(m) ? runners.state(id).runningThread : null;
    if (running !== null && store.get(running)?.channel === name) fail(409, 'runningInChannel', { id, thread: running });
    setChannels(id, m.channels.filter((c) => c !== name));
    return { channel: name, members: channelMembers(name) };
  }

  function renameMember(id, to) {
    const m = manageableAi(id);
    if (typeof to !== 'string') fail(400, 'renameToType');
    if (to === id) fail(400, 'renameSame');
    if (Object.hasOwn(config.members, to)) fail(400, 'idTaken', { id: to });
    // 계정 순서를 지키려고 키만 바꿔 다시 만든다.
    saveMembers(Object.fromEntries(Object.entries(config.members).map(([k, v]) => [k === id ? to : k, v])));
    if (Object.hasOwn(cursors, id)) {
      cursors[to] = cursors[id];
      delete cursors[id];
    }
    if (isRunner(m)) runners.rename(id, to);
    runners.reload(config);
    syncCursors();
    return { id: to, member: m };
  }

  function requireNoRun(name) {
    const busy = runners.states().find((s) => s.runningThread !== null && store.get(s.runningThread)?.channel === name);
    if (busy) fail(409, 'runningInChannel', { id: busy.id, thread: busy.runningThread });
  }

  function requireNewChannelName(name) {
    if (typeof name !== 'string' || !CHANNEL_RE.test(name)) fail(400, 'channelName', { re: String(CHANNEL_RE) });
    if (config.channels.includes(name)) fail(409, 'channelExists', { channel: name });
  }

  // 채널 이름과 함께 그 채널의 글·계정 소속을 새 이름으로 옮긴다. 글 번호가 그대로라 lastSeen·커서는 바꾸지 않는다.
  function renameChannel(from, to) {
    if (!config.channels.includes(from)) fail(404, 'channelNotFound', { channel: from });
    requireNewChannelName(to);
    requireNoRun(from);
    const renamed = (channels) => channels.map((c) => (c === from ? to : c));
    const members = Object.fromEntries(Object.entries(config.members).map(([id, m]) => [id, m.kind === 'ai' ? { ...m, channels: renamed(m.channels) } : m]));
    store.renameChannel(from, to);
    // config보다 먼저 보내야 그 채널을 보던 화면이 없어진 채널로 여기지 않는다.
    broadcast('channel-renamed', { from, to });
    saveConfig({ ...config, channels: renamed(config.channels), members });
    runners.reload(config);
    return { name: to };
  }

  // 채널과 그 글, 다른 글이 참조하지 않는 그 글들의 첨부, 실행기 대기열·마지막 본 글을 지운다.
  function deleteChannel(name) {
    if (!config.channels.includes(name)) fail(404, 'channelNotFound', { channel: name });
    if (config.channels.length === 1) fail(400, 'lastChannel');
    requireNoRun(name);
    const fileIds = (messages) => new Set(messages.flatMap((m) => (m.files ?? []).map((f) => f.id)));
    const removed = store.deleteChannel(name);
    const used = fileIds(store.messages);
    for (const id of fileIds(removed)) if (!used.has(id)) rmSync(join(filesDir(dataDir), id), { recursive: true, force: true });
    runners.drop(new Set(removed.map((m) => m.id)));
    const members = Object.fromEntries(Object.entries(config.members).map(([id, m]) => [id, m.kind === 'ai' ? { ...m, channels: m.channels.filter((c) => c !== name) } : m]));
    saveConfig({ ...config, channels: config.channels.filter((c) => c !== name), members });
    runners.reload(config);
    broadcast('channel-deleted', { name });
    return { deleted: name };
  }

  function deleteMember(id) {
    const m = manageableAi(id);
    const members = { ...config.members };
    delete members[id];
    saveMembers(members);
    delete cursors[id];
    writeJson(cursorsPath, cursors);
    if (isRunner(m)) runners.forget(id);
    runners.reload(config);
    return { deleted: id };
  }

  async function handle(req, res) {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (req.headers.host !== `127.0.0.1:${port}` && req.headers.host !== `localhost:${port}`) fail(403, 'badHost');
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (!url.pathname.startsWith('/api/')) return serveStatic(req, res, url);
    const route = `${req.method} ${url.pathname}`;
    const memberAction = /^POST \/api\/members\/([^/]+)\/(enable|disable|open-terminal|rename|delete)$/.exec(route);
    const memberPut = /^PUT \/api\/members\/([^/]+)$/.exec(route);
    const fileGet = /^GET \/api\/files\/([^/]+)$/.exec(route);
    const messageGet = /^GET \/api\/messages\/(\d+)$/.exec(route);
    const channelRename = /^POST \/api\/channels\/([^/]+)\/rename$/.exec(route);
    const channelDelete = /^POST \/api\/channels\/([^/]+)\/delete$/.exec(route);
    const channelJoin = /^POST \/api\/channels\/([^/]+)\/members$/.exec(route);
    const channelLeave = /^POST \/api\/channels\/([^/]+)\/members\/([^/]+)\/delete$/.exec(route);

    if (route === 'GET /api/config') return sendJson(res, 200, config);
    if (route === 'GET /api/version') return sendJson(res, 200, { version });
    if (route === 'GET /api/runners') return sendJson(res, 200, runners.states());

    if (route === 'GET /api/messages') {
      const channel = url.searchParams.get('channel');
      if (channel === null) fail(400, 'channelRequired');
      if (!config.channels.includes(channel)) fail(404, 'channelNotFound', { channel });
      const as = url.searchParams.get('as');
      if (as !== null && !canSee(member(as), channel)) fail(403, 'cannotRead', { id: as, channel });
      const limit = intParam(url, 'limit', 1, MAX_LIMIT) ?? DEFAULT_LIMIT;
      const thread = intParam(url, 'thread', 1, Number.MAX_SAFE_INTEGER);
      if (thread === null) return sendJson(res, 200, store.channel(channel, limit).map((m) => ({ ...withPaths(m), replies: store.replies(m.id) })));
      const root = store.get(thread);
      if (!root || root.channel !== channel) fail(404, 'threadNotInChannel', { channel, id: thread });
      if (root.thread !== null) fail(400, 'threadIsReply', { id: thread });
      const [, ...replies] = store.thread(thread);
      return sendJson(res, 200, [root, ...replies.slice(-limit)].map(withPaths));
    }

    // 글이 있는 곳만 준다. 본문은 소속을 따지는 GET /api/messages로 읽는다.
    if (messageGet) {
      const id = Number(messageGet[1]);
      const m = store.get(id) ?? fail(404, 'messageNotFound', { id });
      return sendJson(res, 200, { id, channel: m.channel, thread: m.thread });
    }

    if (route === 'GET /api/mentions') {
      const after = intParam(url, 'after', 0, Number.MAX_SAFE_INTEGER) ?? 0;
      const toHuman = store.since(after).filter((m) => m.mentions.some((id) => config.members[id]?.kind === 'human'));
      return sendJson(res, 200, toHuman.map(({ id, channel, thread }) => ({ id, channel, thread })));
    }

    if (route === 'GET /api/usage') {
      requireHuman(req);
      if (!usage || Date.now() - usage.at > USAGE_CACHE_MS) usage = { at: Date.now(), result: readUsage(claudeCommand, dataDir) };
      const reading = usage;
      const result = await reading.result.catch((err) => {
        if (err.code === 'usageUnsupported') reading.at = Infinity; // 물을 때마다 모델을 부르게 되므로 다시 묻지 않는다
        fail(502, err.code, err.params);
      });
      return sendJson(res, 200, result);
    }

    if (route === 'POST /api/files') {
      // JSON이 아닌 원본만 받아, 사전 요청 없는 교차 출처 요청(text/plain 등)을 막는다.
      const type = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
      if (type !== 'application/octet-stream') fail(415, 'contentTypeOctet');
      const as = url.searchParams.get('as');
      const m = as !== null && Object.hasOwn(config.members, as) ? config.members[as] : null;
      if (!m) fail(400, 'memberNotFound', { id: String(as) });
      if (m.kind === 'human') requireHuman(req);
      else if (m.runner !== 'external') fail(400, 'uploadRunner', { id: as });
      const rawName = req.headers['x-file-name'];
      if (typeof rawName !== 'string') fail(400, 'fileNameHeader');
      let name;
      try {
        name = cleanFileName(decodeURIComponent(rawName));
      } catch {
        fail(400, 'fileNameEncoding');
      }
      if (Number(req.headers['content-length']) > FILE_LIMIT) fail(413, 'fileTooLarge', { mb: FILE_LIMIT_MB });
      return sendJson(res, 201, await receiveFile(req, name));
    }

    if (fileGet) {
      if (!FILE_ID_RE.test(fileGet[1])) fail(400, 'fileIdFormat', { id: fileGet[1] });
      const f = findFile(dataDir, fileGet[1]);
      if (!f) fail(404, 'fileNotFound', { id: fileGet[1] });
      const image = IMAGE_TYPES[extname(f.name).toLowerCase()];
      // RFC 5987 attr-char에 없는 '()*도 인코딩한다.
      const encoded = encodeURIComponent(f.name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
      res.writeHead(200, {
        'Content-Type': image ?? 'application/octet-stream',
        'Content-Length': f.size,
        'Content-Disposition': `${image ? 'inline' : 'attachment'}; filename*=UTF-8''${encoded}`,
      });
      return pipeline(createReadStream(filePath(dataDir, f)), res);
    }

    if (route === 'POST /api/messages') {
      const body = await readBody(req);
      const m = member(body.author);
      if (m.kind !== 'ai' || m.runner !== 'external') fail(403, 'externalOnlyPost');
      return sendJson(res, 201, withPaths(post(body)));
    }

    if (route === 'POST /api/human/messages') {
      requireHuman(req);
      const body = await readBody(req);
      if (member(body.author).kind !== 'human') fail(403, 'humanOnlyPost');
      return sendJson(res, 201, withPaths(post(body)));
    }

    if (route === 'POST /api/channels') {
      requireHuman(req);
      const { name } = await readBody(req);
      requireNewChannelName(name);
      saveConfig({ ...config, channels: [...config.channels, name] });
      return sendJson(res, 201, { name });
    }

    if (channelRename) {
      requireHuman(req);
      const { to } = await readBody(req);
      return sendJson(res, 200, renameChannel(channelRename[1], to));
    }

    if (channelDelete) {
      requireHuman(req);
      await readBody(req);
      return sendJson(res, 200, deleteChannel(channelDelete[1]));
    }

    if (channelJoin || channelLeave) {
      requireHuman(req);
      const body = await readBody(req);
      return sendJson(res, 200, channelJoin ? joinChannel(channelJoin[1], body.id) : leaveChannel(channelLeave[1], channelLeave[2]));
    }

    if (route === 'GET /api/stream') {
      const after = intParam(url, 'after', 0, Number.MAX_SAFE_INTEGER);
      const as = url.searchParams.get('as');
      if (as !== null) member(as);
      // 소속은 바뀔 수 있어 보낼 때마다 지금 설정으로 본다. 계정이 지워지거나 id가 바뀌면 아무 글도 받지 않는다.
      const sees = as === null ? () => true : (ch) => Object.hasOwn(config.members, as) && canSee(config.members[as], ch);
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      if (after !== null) for (const m of store.since(after)) if (sees(m.channel)) sse(res, null, withPaths(m));
      sse(res, 'ready', { lastId: store.maxId });
      for (const state of runners.states()) sse(res, 'runner', state);
      clients.set(res, sees);
      res.on('close', () => clients.delete(res));
      return;
    }

    if (route === 'GET /api/mentions/next') {
      const as = url.searchParams.get('as');
      const m = member(as);
      if (m.kind !== 'ai' || m.runner !== 'external') fail(400, 'notExternal', { id: as });
      const timeout = intParam(url, 'timeout', 1, MAX_WAIT_S);
      let found = takeMention(as);
      if (!found && timeout !== null) {
        found = await new Promise((done) => {
          const finish = (value) => {
            waiters.delete(check);
            clearTimeout(timer);
            done(value);
          };
          const check = () => {
            const hit = takeMention(as);
            if (hit) finish(hit);
          };
          const timer = setTimeout(() => finish(null), timeout * 1000);
          res.on('close', () => finish(null));
          waiters.add(check);
        });
      }
      if (res.destroyed) return;
      return found ? sendJson(res, 200, withPaths(found)) : res.writeHead(204).end();
    }

    if (route === 'GET /api/ollama-models') {
      requireHuman(req);
      const target = url.searchParams.get('url');
      if (target === null || !URL.canParse(target) || !['http:', 'https:'].includes(new URL(target).protocol)) fail(400, 'ollamaUrlBad');
      return sendJson(res, 200, { models: await ollamaModels(target) });
    }

    if (route === 'POST /api/pick-folder') {
      requireHuman(req);
      const { initial } = await readBody(req);
      if (initial !== undefined && typeof initial !== 'string') fail(400, 'pickInitial');
      if (picking) fail(409, 'pickBusy');
      picking = true;
      let path;
      try {
        path = await pickFolder(initial && isFolder(initial) ? initial : undefined);
      } catch (err) {
        fail(500, 'pickFailed', { detail: err.message });
      } finally {
        picking = false;
      }
      return sendJson(res, 200, { path });
    }

    if (memberPut) {
      requireHuman(req);
      const id = memberPut[1];
      const body = await readBody(req);
      if (Object.hasOwn(body, 'channels')) fail(400, 'channelsViaApi');
      if (runners.ids().includes(id) && runners.state(id).state === 'running') fail(409, 'runningNoEdit', { id });
      const old = Object.hasOwn(config.members, id) ? config.members[id] : {};
      const saved = body.kind === 'ai' ? { ...body, channels: old.channels ?? [] } : body;
      saveMembers({ ...config.members, [id]: saved });
      runners.reload(config);
      syncCursors();
      return sendJson(res, 200, saved);
    }

    if (memberAction) {
      requireHuman(req);
      const body = await readBody(req);
      const id = memberAction[1];
      if (memberAction[2] === 'rename') return sendJson(res, 200, renameMember(id, body.to));
      if (memberAction[2] === 'delete') return sendJson(res, 200, deleteMember(id));
      if (memberAction[2] !== 'open-terminal') {
        runnerMember(id);
        runners.setEnabled(id, memberAction[2] === 'enable');
        return sendJson(res, 200, runners.state(id));
      }
      const m = member(id);
      const state = m.runner === 'claude' ? runners.state(id) : null;
      if (!state?.sessionId) fail(409, 'terminalNeedsSession');
      if (m.cwd.includes(';')) fail(409, 'terminalSemicolon');
      const [wtFile, ...wtArgs] = wtCommand;
      // 꺼지지 않은 세션은 앱도 이어 쓰므로, 두 곳이 한 세션에 쓰지 않게 복사본을 연다.
      const fork = state.state === 'off' ? [] : ['--fork-session'];
      const child = spawn(wtFile, [...wtArgs, '-d', m.cwd, ...claudeCommand, '--resume', state.sessionId, ...fork], { detached: true, stdio: 'ignore', shell: false });
      await once(child, 'spawn');
      child.unref();
      return sendJson(res, 200, { opened: true });
    }

    fail(404, 'notFound');
  }

  const server = http.createServer((req, res) => {
    handle(req, res).catch((err) => {
      if (res.headersSent) return res.end();
      const lang = LANGS.includes(req.headers['x-lang']) ? req.headers['x-lang'] : 'ko';
      if (err instanceof HttpError) return sendJson(res, err.status, { error: t(lang, `err.${err.code}`, err.params), code: err.code, params: err.params });
      console.error(err);
      const params = { detail: err.message };
      sendJson(res, 500, { error: t(lang, 'err.internal', params), code: 'internal', params });
    });
  });
  server.listen(config.port, '127.0.0.1');
  await once(server, 'listening');
  port = server.address().port;
  const ping = setInterval(() => {
    for (const res of clients.keys()) res.write(': ping\n\n');
  }, PING_MS);

  let closing = null;
  // 여러 번 불러도 첫 닫기를 기다린다.
  function close() {
    closing ??= (async () => {
      clearInterval(ping);
      await runners.stop();
      server.closeAllConnections();
      server.close();
      await once(server, 'close');
    })();
    return closing;
  }

  return {
    port,
    url: `http://127.0.0.1:${port}/#key=${humanKey}`,
    key: humanKey,
    store,
    runners,
    close,
  };
}

