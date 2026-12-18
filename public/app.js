// 본문·이름 등 서버에서 온 문자열은 모두 textContent로만 넣는다.
import { splitTools } from './tools.js';

const KIND_LABEL = { human: '사람', ai: 'AI', system: '시스템' };
const STATE_LABEL = { off: '꺼짐', idle: '대기', queued: '대기열', running: '실행 중' };
const KEY_STORAGE = 'agentchat-key';
const RECONNECT_MS = 2000;
const FILE_LIMIT = 25 * 1024 * 1024;
const MAX_FILES = 10;
// 서버가 inline으로 주는 이미지 형식과 같다.
const IMAGE_RE = /\.(png|jpe?g|gif|webp)$/i;
const $ = (sel) => document.querySelector(sel);

// 접속 주소의 #key=…는 localStorage에 옮기고 주소창에서 지운다.
const hashKey = new URLSearchParams(location.hash.slice(1)).get('key');
if (hashKey) {
  localStorage.setItem(KEY_STORAGE, hashKey);
  history.replaceState(null, '', location.pathname);
}
const key = localStorage.getItem(KEY_STORAGE);

let config;
let channel = null;
let openThread = null;
let lastId = 0;
let unread = 0;
const runners = new Map();
const replyCounts = new Map();

async function api(path, { method = 'GET', body, human = false } = {}) {
  const headers = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (human) headers['X-Human-Key'] = key;
  const res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = res.status === 204 ? null : await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

function el(tag, className, text) {
  const e = document.createElement(tag);
  if (className) e.className = className;
  if (text !== undefined) e.textContent = text;
  return e;
}

function button(text, onClick) {
  const b = el('button', '', text);
  b.type = 'button';
  b.onclick = onClick;
  return b;
}

const nameOf = (id) => (id === 'system' ? '시스템' : (config.members[id]?.name ?? id));
const stateEl = (id) => {
  const s = runners.get(id);
  return el('span', `state state-${s?.state ?? 'external'}`, s ? STATE_LABEL[s.state] : '외부 CLI');
};
const mentionsHuman = (m) => m.mentions.some((id) => config.members[id]?.kind === 'human');
const field = (form, name) => form.elements.namedItem(name);

function typingText(root) {
  return [...runners.values()]
    .filter((r) => r.state === 'running' && r.runningThread === root)
    .map((r) => `${nameOf(r.id)} 작성 중…`)
    .join(' ');
}

function formatSize(n) {
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}KB`;
  return `${(n / 1024 / 1024).toFixed(1)}MB`;
}

// 이미지는 미리보기(누르면 새 탭), 나머지는 이름·크기 내려받기 링크.
function filesEl(files) {
  const box = el('div', 'files');
  for (const f of files) {
    const a = el('a');
    a.href = `/api/files/${f.id}`;
    if (IMAGE_RE.test(f.name)) {
      a.target = '_blank';
      a.rel = 'noopener';
      const img = el('img');
      img.src = a.href;
      img.alt = f.name;
      img.title = `${f.name} (${formatSize(f.size)})`;
      a.append(img);
    } else {
      a.className = 'file';
      a.textContent = `${f.name} (${formatSize(f.size)})`;
      a.download = f.name;
    }
    box.append(a);
  }
  return box;
}

function messageEl(m, inThread) {
  const li = el('li', `msg kind-${m.kind}${mentionsHuman(m) ? ' mention' : ''}`);
  li.dataset.id = m.id;
  const head = el('div', 'head');
  head.append(el('span', 'author', nameOf(m.author)), el('span', 'meta', `${KIND_LABEL[m.kind]} · #${m.id} · ${new Date(m.ts).toLocaleString()}`));
  if (!m.wake) head.append(el('span', 'nowake', '깨우지 않음'));
  li.append(head, el('div', 'text', m.text));
  if (m.files) li.append(filesEl(m.files));
  if (!inThread) {
    const foot = el('div', 'foot');
    foot.append(button('', () => showThread(m.id)), el('span', 'typing'));
    li.append(foot);
    updateFoot(li);
  }
  return li;
}

function updateFoot(li) {
  const id = Number(li.dataset.id);
  const n = replyCounts.get(id) ?? 0;
  li.querySelector('.foot button').textContent = n ? `답글 ${n}` : '답글 달기';
  li.querySelector('.foot .typing').textContent = typingText(id);
}

function renderTyping() {
  for (const li of document.querySelectorAll('#messages > li')) updateFoot(li);
  $('#thread-typing').textContent = openThread ? typingText(openThread) : '';
}

function scrollBottom(list) {
  list.scrollTop = list.scrollHeight;
}

function renderChannels() {
  $('#channels').replaceChildren(...config.channels.map((c) => {
    const row = el('div', 'channel-row');
    const b = button(`# ${c}`, () => selectChannel(c));
    if (c === channel) b.className = 'active';
    const del = button('×', () => deleteChannel(c));
    del.className = 'delete-channel needs-key';
    del.title = `#${c} 채널 삭제`;
    del.setAttribute('aria-label', del.title);
    row.append(b, del);
    return row;
  }));
}

async function deleteChannel(c) {
  if (!confirm(`#${c} 채널과 그 글·첨부를 모두 지웁니다. 되돌릴 수 없습니다.`)) return;
  try {
    await api(`/api/channels/${encodeURIComponent(c)}/delete`, { method: 'POST', body: {}, human: true });
    removeChannel(c); // SSE가 끊겨 있어도 이 탭은 바로 반영한다
  } catch (err) {
    alert(err.message);
  }
}

// 채널 머리: 이 채널에 속한 AI(이름·실행기 상태·빼기)와 세션 추가 선택.
function renderChannelHead() {
  if (channel === null) return;
  const ais = Object.entries(config.members).filter(([, m]) => m.kind === 'ai');
  const items = ais.filter(([, m]) => m.channels.includes(channel)).map(([id, m]) => {
    const li = el('li');
    li.append(el('span', '', m.name), stateEl(id));
    if (key) {
      const b = button('×', () => leaveChannel(id));
      b.title = `${m.name}을(를) #${channel}에서 빼기`;
      b.setAttribute('aria-label', b.title);
      li.append(b);
    }
    return li;
  });
  $('#channel-members').replaceChildren(...(items.length ? items : [el('li', 'empty', '세션 없음')]));
  const outside = ais.filter(([, m]) => !m.channels.includes(channel));
  const option = (value, text) => {
    const o = el('option', '', text);
    o.value = value;
    return o;
  };
  const select = $('#add-member');
  select.replaceChildren(option('', outside.length ? '세션 추가…' : '추가할 세션 없음'), ...outside.map(([id, m]) => option(id, `${m.name} (${id})`)));
  select.disabled = !outside.length;
}

async function channelMember(path, body) {
  try {
    await api(path, { method: 'POST', body, human: true });
    applyConfig(await api('/api/config')); // SSE가 끊겨 있어도 이 탭은 바로 반영한다
  } catch (err) {
    alert(err.message);
  }
}
const joinChannel = (id) => channelMember(`/api/channels/${encodeURIComponent(channel)}/members`, { id });
const leaveChannel = (id) => channelMember(`/api/channels/${encodeURIComponent(channel)}/members/${encodeURIComponent(id)}/delete`, {});

// 설정이 바뀌면(SSE config, 이 탭의 저장) 다시 그린다. 보던 채널이 없어졌으면 첫 채널로 옮긴다.
function applyConfig(next) {
  config = next;
  renderRunners();
  if (channel !== null && !config.channels.includes(channel)) {
    selectChannel(config.channels[0]);
    return;
  }
  renderChannels();
  renderChannelHead();
}

// 다른 탭에서 지운 경우도 SSE channel-deleted로 여기에 온다. 두 번 불려도 된다.
function removeChannel(c) {
  config.channels = config.channels.filter((x) => x !== c);
  if (channel === c) selectChannel(config.channels[0]);
  else renderChannels();
}

async function selectChannel(c) {
  channel = c;
  closePanes();
  renderChannels();
  $('#channel-title').textContent = `# ${c}`;
  renderChannelHead();
  const list = await api(`/api/messages?channel=${encodeURIComponent(c)}`);
  for (const m of list) replyCounts.set(m.id, m.replies);
  $('#messages').replaceChildren(...list.map((m) => messageEl(m, false)));
  scrollBottom($('#messages'));
}

// 답글 칸에 직전 AI 글쓴이의 @id를 채운다. 사람이 고쳐 쓴 내용은 덮지 않는다.
function prefill(list) {
  const ta = field($('#thread-composer'), 'text');
  const lastAi = list.findLast((m) => m.kind === 'ai');
  if (!lastAi) return;
  const text = `@${lastAi.author} `;
  if (!ta.value || ta.value === ta.dataset.prefill) ta.value = text;
  ta.dataset.prefill = text;
}

async function showThread(root) {
  openThread = root;
  $('#sessions').hidden = true;
  $('#thread').hidden = false;
  $('#thread-title').textContent = `스레드 #${root}`;
  const ta = field($('#thread-composer'), 'text');
  ta.value = '';
  ta.dataset.prefill = '';
  const list = await api(`/api/messages?channel=${encodeURIComponent(channel)}&thread=${root}`);
  $('#thread-messages').replaceChildren(...list.map((m) => messageEl(m, true)));
  scrollBottom($('#thread-messages'));
  prefill(list);
  renderTyping();
}

function closePanes() {
  openThread = null;
  $('#thread').hidden = true;
  $('#sessions').hidden = true;
}

function updateTitle() {
  document.title = unread ? `(${unread}) AgentChat` : 'AgentChat';
}

function onMessage(m) {
  if (m.id <= lastId) return;
  lastId = m.id;
  if (mentionsHuman(m) && document.hidden) {
    unread += 1;
    updateTitle();
  }
  if (m.channel !== channel) return;
  if (m.thread === null) {
    $('#messages').append(messageEl(m, false));
    scrollBottom($('#messages'));
    return;
  }
  replyCounts.set(m.thread, (replyCounts.get(m.thread) ?? 0) + 1);
  const parent = $(`#messages > li[data-id="${m.thread}"]`);
  if (parent) updateFoot(parent);
  if (openThread === m.thread) {
    $('#thread-messages').append(messageEl(m, true));
    scrollBottom($('#thread-messages'));
    prefill([m]);
  }
}

function connect() {
  // client=web: 서버(실행 파일)는 이 연결이 모두 끊기면 스스로 끝난다.
  const es = new EventSource(`/api/stream?client=web${lastId ? `&after=${lastId}` : ''}`);
  es.onmessage = (e) => onMessage(JSON.parse(e.data));
  es.addEventListener('ready', (e) => {
    lastId = Math.max(lastId, JSON.parse(e.data).lastId);
  });
  es.addEventListener('channel-deleted', (e) => removeChannel(JSON.parse(e.data).name));
  es.addEventListener('config', (e) => applyConfig(JSON.parse(e.data)));
  es.addEventListener('runner', (e) => {
    const s = JSON.parse(e.data);
    runners.set(s.id, s);
    renderRunners();
    renderChannelHead();
    renderTyping();
  });
  // 브라우저의 자동 재연결은 처음 주소(after)를 다시 쓰므로 직접 다시 붙는다.
  es.onerror = () => {
    es.close();
    setTimeout(connect, RECONNECT_MS);
  };
}

async function action(id, act) {
  try {
    await api(`/api/members/${encodeURIComponent(id)}/${act}`, { method: 'POST', body: {}, human: true });
  } catch (err) {
    alert(err.message);
  }
}

function renderRunners() {
  const items = Object.entries(config.members).filter(([, m]) => m.kind === 'ai').map(([id, m]) => {
    const s = runners.get(id);
    const li = el('li', 'runner');
    const title = el('div', 'title');
    title.append(el('strong', '', `${m.name} (${id})`), stateEl(id));
    li.append(title);
    const where = { claude: m.cwd, ollama: `${m.model} · ${m.ollamaUrl}`, external: 'listen·wait로 붙는다' }[m.runner];
    li.append(el('div', 'meta', where));
    li.append(el('div', 'meta channels', m.channels.length ? m.channels.map((c) => `#${c}`).join(' ') : '채널 없음'));
    if (s) li.append(el('div', 'meta', `대기열 ${s.queue} · 세션 ${s.sessionId ?? '없음'}${s.runningThread ? ` · 스레드 #${s.runningThread} 작성 중` : ''}`));
    if (s?.lastError) li.append(el('div', 'error', `마지막 오류: ${s.lastError}`));
    if (key) {
      const row = el('div', 'row');
      if (s) row.append(button(s.enabled ? '끄기' : '켜기', () => action(id, s.enabled ? 'disable' : 'enable')));
      row.append(button('수정', () => editMember(id)));
      if (m.runner === 'claude' && s?.state === 'off' && s.sessionId) row.append(button('터미널에서 열기', () => action(id, 'open-terminal')));
      if (m.runner === 'external' || s?.state === 'off') {
        row.append(button('id 바꾸기', () => renameMember(id)), button('삭제', () => deleteMember(id)));
      }
      li.append(row);
    }
    return li;
  });
  $('#runner-list').replaceChildren(...items);
}

// id 바꾸기·삭제가 성공하면 설정을 다시 받아 그리고, 그 계정을 보던 수정 양식은 비운다.
async function manageMember(id, act, body) {
  const form = $('#member-form');
  try {
    await api(`/api/members/${encodeURIComponent(id)}/${act}`, { method: 'POST', body, human: true });
    runners.delete(id);
    applyConfig(await api('/api/config'));
    if (field(form, 'id').readOnly && field(form, 'id').value === id) resetMemberForm();
    $('#member-error').textContent = '';
  } catch (err) {
    $('#member-error').textContent = err.message;
  }
}

function renameMember(id) {
  const to = window.prompt('새 id (a-z 0-9 -)', id);
  if (to === null || to.trim() === id) return;
  manageMember(id, 'rename', { to: to.trim() });
}

function deleteMember(id) {
  if (!window.confirm(`${config.members[id].name}(${id}) 계정을 지웁니다. 지난 글은 남습니다.`)) return;
  manageMember(id, 'delete', {});
}

// 브라우저는 고른 폴더의 절대 경로를 주지 않아서, 서버가 같은 PC에 Windows 폴더 선택 창을 띄운다.
async function pickFolder() {
  const form = $('#member-form');
  const pickButton = $('#pick-folder');
  pickButton.disabled = true;
  try {
    const { path } = await api('/api/pick-folder', { method: 'POST', body: { initial: field(form, 'cwd').value }, human: true });
    if (path !== null) field(form, 'cwd').value = path;
    $('#member-error').textContent = '';
  } catch (err) {
    $('#member-error').textContent = err.message;
  } finally {
    pickButton.disabled = false;
  }
}

function showRunnerFields() {
  const form = $('#member-form');
  const runner = field(form, 'runner').value;
  for (const label of form.querySelectorAll('[data-runner]')) label.hidden = !label.dataset.runner.split(' ').includes(runner);
}

function resetMemberForm() {
  const form = $('#member-form');
  form.reset();
  field(form, 'id').readOnly = false;
  $('#member-form-title').textContent = 'AI 계정 추가';
  $('#member-error').textContent = '';
  showRunnerFields();
}

function editMember(id) {
  const form = $('#member-form');
  const m = config.members[id];
  resetMemberForm();
  $('#member-form-title').textContent = `${m.name} 수정`;
  field(form, 'id').value = id;
  field(form, 'id').readOnly = true;
  field(form, 'name').value = m.name;
  field(form, 'runner').value = m.runner;
  field(form, 'cwd').value = m.cwd ?? '';
  field(form, 'allowedTools').value = (m.allowedTools ?? []).join('\n');
  field(form, 'model').value = m.model ?? '';
  field(form, 'ollamaUrl').value = m.ollamaUrl ?? '';
  field(form, 'system').value = m.system ?? '';
  showRunnerFields();
}

async function saveMember(e) {
  e.preventDefault();
  const form = $('#member-form');
  const v = (name) => field(form, name).value.trim();
  const runner = v('runner');
  const body = { name: v('name'), kind: 'ai', runner };
  if (runner === 'claude') {
    body.cwd = v('cwd');
    body.allowedTools = splitTools(v('allowedTools'));
    if (v('model')) body.model = v('model');
  }
  if (runner === 'ollama') {
    body.model = v('model');
    body.ollamaUrl = v('ollamaUrl');
    if (v('system')) body.system = v('system');
  }
  try {
    await api(`/api/members/${encodeURIComponent(v('id'))}`, { method: 'PUT', body, human: true });
    applyConfig(await api('/api/config'));
    resetMemberForm();
  } catch (err) {
    $('#member-error').textContent = err.message;
  }
}

async function upload(file, as) {
  const res = await fetch(`/api/files?as=${encodeURIComponent(as)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name), 'X-Human-Key': key },
    body: file,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`${file.name}: ${data.error}`);
  return data.id;
}

// 입력 칸 하나: 보낼 첨부 목록(첨부 버튼·끌어다 놓기·이미지 붙여넣기). 보낼 때 하나씩 올린 뒤 글을 쓴다.
function setupComposer(form, thread) {
  const pending = [];
  const text = field(form, 'text');
  const input = field(form, 'files');
  const error = form.querySelector('.error');
  const sendButton = form.querySelector('.send');
  const render = () => form.querySelector('.attachments').replaceChildren(...pending.map((f, i) => {
    const li = el('li', '', `${f.name} (${formatSize(f.size)})`);
    li.append(button('빼기', () => {
      pending.splice(i, 1);
      render();
    }));
    return li;
  }));
  const add = (files) => {
    const problems = [];
    for (const f of files) {
      if (f.size > FILE_LIMIT) problems.push(`${f.name}: 파일은 25MB까지다`);
      else if (pending.length >= MAX_FILES) problems.push(`${f.name}: 한 글에 ${MAX_FILES}개까지다`);
      else pending.push(f);
    }
    error.textContent = problems.join('\n');
    render();
  };
  form.querySelector('.attach').onclick = () => input.click();
  input.onchange = () => {
    add(input.files);
    input.value = '';
  };
  form.addEventListener('dragover', (e) => {
    if (e.dataTransfer.types.includes('Files')) e.preventDefault();
  });
  form.addEventListener('drop', (e) => {
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    add(e.dataTransfer.files);
  });
  // 붙여넣은 이미지만 첨부로 받는다. 글자는 그대로 붙는다.
  text.addEventListener('paste', (e) => {
    const images = [...e.clipboardData.files].filter((f) => f.type.startsWith('image/'));
    if (images.length) add(images);
  });
  form.onsubmit = async (e) => {
    e.preventDefault();
    if (sendButton.disabled || (!text.value.trim() && !pending.length)) return;
    sendButton.disabled = true;
    error.textContent = '';
    try {
      const author = field(form, 'author').value;
      const root = thread();
      const files = [];
      for (const f of pending) files.push(await upload(f, author));
      await api('/api/human/messages', {
        method: 'POST',
        human: true,
        body: { author, channel, ...(root ? { thread: root } : {}), text: text.value, ...(files.length ? { files } : {}) },
      });
      text.value = '';
      pending.length = 0;
      render();
    } catch (err) {
      error.textContent = err.message;
    } finally {
      sendButton.disabled = false;
    }
  };
  text.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
}

async function main() {
  config = await api('/api/config');
  $('#workspace').textContent = config.workspace;
  if (!key) {
    document.body.classList.add('readonly');
    $('#readonly').hidden = false;
  }
  const humans = Object.entries(config.members).filter(([, m]) => m.kind === 'human');
  for (const select of document.querySelectorAll('.author-select')) {
    select.replaceChildren(...humans.map(([id, m]) => {
      const o = el('option', '', m.name);
      o.value = id;
      return o;
    }));
  }
  setupComposer($('#composer'), () => null);
  setupComposer($('#thread-composer'), () => openThread);
  $('#new-channel').onsubmit = async (e) => {
    e.preventDefault();
    const name = field(e.target, 'name').value;
    try {
      await api('/api/channels', { method: 'POST', body: { name }, human: true });
      config = await api('/api/config');
      e.target.reset();
      await selectChannel(name);
    } catch (err) {
      alert(err.message);
    }
  };
  $('#open-sessions').onclick = () => {
    openThread = null;
    $('#thread').hidden = true;
    $('#sessions').hidden = false;
    renderRunners();
  };
  for (const b of document.querySelectorAll('.pane .close')) b.onclick = closePanes;
  $('#member-form').onsubmit = saveMember;
  $('#member-reset').onclick = resetMemberForm;
  $('#pick-folder').onclick = pickFolder;
  $('#add-member').onchange = (e) => {
    if (e.target.value) joinChannel(e.target.value);
  };
  field($('#member-form'), 'runner').onchange = showRunnerFields;
  resetMemberForm();
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    unread = 0;
    updateTitle();
  });
  connect();
  if (config.channels.length) await selectChannel(config.channels[0]);
}

main().catch((err) => {
  document.body.replaceChildren(el('p', 'error', `불러오지 못했습니다: ${err.message}`));
});
