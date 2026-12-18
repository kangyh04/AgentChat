// 외부 AI용 CLI. 서버 주소는 --server 또는 AGENTCHAT_URL.
//   node src/cli.mjs channels [--as <id>]   --as가 있으면 그 계정이 속한 채널만
//   node src/cli.mjs read --as <id> --channel <c> [--thread <id>] [--limit <n>]   소속 채널만 읽는다
//   node src/cli.mjs post --as <id> --channel <c> [--thread <id>] [--file <경로>]... [본문]   (본문이 없으면 stdin)
//   node src/cli.mjs listen --as <id>    멘션마다 한 줄: LISTENER-READY·MENTION·LISTENER-ERROR·LISTENER-FATAL
//   node src/cli.mjs wait --as <id> [--timeout <초>]   받으면 0, 시간 초과 2, 그 밖의 오류 1
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';
import { canSee, isMentionFor, rootOf } from './store.mjs';

const MAX_WAIT_S = 3600;
const MAX_BACKOFF_MS = 60000;
const KIND_LABEL = { human: '사람', ai: 'AI', system: '시스템' };

const emit = (tag, fields) => console.log(`${tag} ${JSON.stringify(fields)}`);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

class CliError extends Error {}

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    server: { type: 'string' },
    as: { type: 'string' },
    channel: { type: 'string' },
    thread: { type: 'string' },
    limit: { type: 'string' },
    timeout: { type: 'string' },
    file: { type: 'string', multiple: true },
  },
});
const [command, ...words] = positionals;
const server = (values.server ?? process.env.AGENTCHAT_URL)?.replace(/\/+$/, '');

async function api(path, init) {
  const res = await fetch(`${server}${path}`, init);
  if (res.status === 204) return null;
  const body = await res.json();
  if (!res.ok) throw new CliError(`${res.status} ${body.error}`);
  return body;
}

function need(name) {
  if (!values[name]) throw new CliError(`필요한 옵션이 없다: --${name}`);
  return values[name];
}

// 첨부: path는 서버 PC의 절대 경로, url은 내려받는 주소.
const filesOf = (m) => (m.files ?? []).map((f) => ({ id: f.id, name: f.name, size: f.size, path: f.path, url: `${server}/api/files/${f.id}` }));

function mentionLine(m) {
  return { id: m.id, channel: m.channel, thread: rootOf(m), from: m.author, from_kind: m.kind, text: m.text.replace(/\s+/g, ' ').slice(0, 300), files: filesOf(m) };
}

// SSE 응답 본문을 {event, data}로 끊어 준다. 서버는 한 줄짜리 JSON만 보낸다.
async function* sseEvents(body) {
  const decoder = new TextDecoder();
  let buf = '';
  for await (const chunk of body) {
    buf += decoder.decode(chunk, { stream: true });
    for (let i = buf.indexOf('\n\n'); i !== -1; i = buf.indexOf('\n\n')) {
      const block = buf.slice(0, i);
      buf = buf.slice(i + 2);
      let event = 'message';
      let data = null;
      for (const line of block.split('\n')) {
        if (line.startsWith('event: ')) event = line.slice(7);
        if (line.startsWith('data: ')) data = JSON.parse(line.slice(6));
      }
      if (data !== null) yield { event, data };
    }
  }
}

async function readStdin() {
  let text = '';
  for await (const chunk of process.stdin) text += chunk;
  return text;
}

async function listen(as) {
  let lastId = null;
  let announced = false;
  let delay = 1000;
  for (;;) {
    try {
      const config = await api('/api/config');
      const m = config.members[as];
      if (m?.kind !== 'ai' || m.runner !== 'external') {
        emit('LISTENER-FATAL', { reason: `external AI 계정이 아니다: ${as}` });
        process.exitCode = 1;
        return;
      }
      const query = new URLSearchParams({ as });
      if (lastId !== null) query.set('after', lastId);
      const res = await fetch(`${server}/api/stream?${query}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      delay = 1000;
      if (!announced) emit('LISTENER-READY', { workspace: config.workspace, as });
      announced = true;
      for await (const { event, data } of sseEvents(res.body)) {
        if (event === 'ready') lastId = Math.max(lastId ?? 0, data.lastId);
        if (event !== 'message') continue;
        lastId = Math.max(lastId ?? 0, data.id);
        if (isMentionFor(data, as)) emit('MENTION', mentionLine(data));
      }
      throw new Error('스트림이 끊겼다');
    } catch (err) {
      emit('LISTENER-ERROR', { error: err.cause?.code ?? err.message, retry_in_s: delay / 1000 });
      await sleep(delay);
      delay = Math.min(delay * 2, MAX_BACKOFF_MS);
    }
  }
}

async function wait(as) {
  if (values.timeout !== undefined && !/^[1-9]\d*$/.test(values.timeout)) throw new CliError('--timeout은 1 이상 정수(초)여야 한다');
  const deadline = values.timeout === undefined ? Infinity : Date.now() + Number(values.timeout) * 1000;
  for (;;) {
    const left = Math.ceil((deadline - Date.now()) / 1000);
    if (left <= 0) return 2;
    const m = await api(`/api/mentions/next?as=${encodeURIComponent(as)}&timeout=${Math.min(left, MAX_WAIT_S)}`);
    if (m) {
      emit('MENTION', mentionLine(m));
      return 0;
    }
  }
}

async function main() {
  if (!server) throw new CliError('서버 주소가 없다. --server 또는 AGENTCHAT_URL을 준다');
  if (command === 'channels') {
    const config = await api('/api/config');
    if (values.as !== undefined && !Object.hasOwn(config.members, values.as)) throw new CliError(`없는 계정이다: ${values.as}`);
    const m = values.as === undefined ? null : config.members[values.as];
    for (const name of config.channels) if (!m || canSee(m, name)) console.log(name);
    return 0;
  }
  if (command === 'read') {
    const query = new URLSearchParams({ as: need('as'), channel: need('channel') });
    if (values.thread) query.set('thread', values.thread);
    if (values.limit) query.set('limit', values.limit);
    const [config, messages] = await Promise.all([api('/api/config'), api(`/api/messages?${query}`)]);
    for (const m of messages) {
      const name = m.author === 'system' ? '시스템' : (config.members[m.author]?.name ?? m.author);
      const tags = [m.replies ? `답글 ${m.replies}` : '', m.wake ? '' : '깨우지 않음'].filter(Boolean);
      console.log(`${m.thread ? '  ' : ''}#${m.id} ${name}(${KIND_LABEL[m.kind]}) ${m.ts}${tags.length ? ` [${tags.join(', ')}]` : ''}: ${m.text}`);
      if (m.files) console.log(`${m.thread ? '  ' : ''}  files: ${JSON.stringify(filesOf(m))}`);
    }
    return 0;
  }
  if (command === 'post') {
    const as = need('as');
    const channel = need('channel');
    if (values.thread !== undefined && !/^[1-9]\d*$/.test(values.thread)) throw new CliError('--thread는 글 id 정수여야 한다');
    const text = words.length ? words.join(' ') : await readStdin();
    // 파일을 먼저 올리고 그 id를 글에 붙인다.
    const files = [];
    for (const path of values.file ?? []) {
      const f = await api(`/api/files?as=${encodeURIComponent(as)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(basename(path)) },
        body: readFileSync(path),
      });
      files.push(f.id);
    }
    const body = { author: as, channel, text, ...(files.length ? { files } : {}) };
    if (values.thread !== undefined) body.thread = Number(values.thread);
    const m = await api('/api/messages', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    console.log(m.id);
    return 0;
  }
  if (command === 'listen') {
    await listen(need('as'));
    return process.exitCode ?? 0;
  }
  if (command === 'wait') return wait(need('as'));
  throw new CliError('명령은 channels·read·post·listen·wait 중 하나다');
}

try {
  process.exitCode = await main();
} catch (err) {
  console.error(`오류: ${err instanceof CliError ? err.message : `${err.message}${err.cause ? ` (${err.cause.code ?? err.cause.message})` : ''}`}`);
  process.exitCode = 1;
}
