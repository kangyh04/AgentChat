// 본문·이름 등 서버에서 온 문자열은 모두 textContent로만 넣는다.
import { PRESETS, TOOL_BOXES, capability, contextFigures, formToTools, presetOf, splitTools, toolsToForm } from './tools.js';
import { filterMentions, insertMention, mentionCandidates, mentionQuery, splitRefs, updateUnread } from './mention.js';
import { LANGS, LANG_NAMES, pickLang, t } from './i18n.js';
import { addCandidates, addInOrder, participants } from './add-session.js';
import { playSound, stopWatcher } from './alerts.js';
import { parseMarkdown } from './markdown.js';
import { draftBox } from './drafts.js';

const KEY_STORAGE = 'agentchat-key';
const THEME_STORAGE = 'agentchat.theme';
const LANG_STORAGE = 'agentchat.lang';
const SOUND_STORAGE = 'agentchat.sound';
const THEMES = ['light', 'dark'];
const RECONNECT_MS = 2000;
const USAGE_REFRESH_MS = 5 * 60 * 1000;
const THREAD_LIMIT = 1000; // 서버가 한 번에 주는 최대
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

// 화면 언어: 저장값, 없으면 navigator.languages에서 처음 나오는 ko·ja·en(없으면 en).
const savedLang = localStorage.getItem(LANG_STORAGE);
let lang = LANGS.includes(savedLang) ? savedLang : pickLang(navigator.languages);
let dateFormat;
let plural;
const tr = (k, params) => t(lang, k, params);
const darkQuery = matchMedia('(prefers-color-scheme: dark)');
const themeSaved = () => THEMES.includes(localStorage.getItem(THEME_STORAGE));

let config;
let channel = null;
let openThread = null;
let lastId = 0;
let unread = 0;
let unreadMentions = []; // 안 읽은 멘션 {id, channel, thread}. 원본은 localStorage에 있다.
let usage = null; // GET /api/usage 응답 또는 {error}
let composer; // 채널 글쓰기 칸
let replyComposer; // 스레드 답글 칸
const runners = new Map();
const replyCounts = new Map();
const messageOf = new WeakMap(); // 글 li → 글. 언어를 바꾸면 이것으로 다시 그린다.

async function api(path, { method = 'GET', body, human = false } = {}) {
  const headers = { 'X-Lang': lang }; // 오류 문구를 이 언어로 받는다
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

const nameOf = (id) => (id === 'system' ? tr('kind.system') : (config.members[id]?.name ?? id));
const stateEl = (id) => {
  const state = runners.get(id)?.state ?? 'external';
  return el('span', `state state-${state}`, tr(`state.${state}`));
};
// 세션이 할 수 있는 일 요약(가장 강한 능력 + 웹·전역 설정). title에는 허용 도구 전체를 쉬운 이름으로.
function capEl(m) {
  const cap = capability(m);
  if (!cap) return [];
  const span = el('span', `cap cap-${cap.level}`, [cap.level, ...cap.extras].map((k) => tr(`cap.${k}`)).join(' · '));
  if (m.runner === 'claude') {
    const { boxes, advanced } = toolsToForm(m.allowedTools);
    span.title = tr('capTitle', { tools: [...boxes.map((b) => tr(`tool.${b}`)), ...advanced].join(', ') });
  }
  return [span];
}
// claude 세션의 컨텍스트 사용률 문구(값이 없으면 아직 실행 전).
const contextText = (id) => {
  const c = runners.get(id)?.context;
  return c ? tr('context', contextFigures(c)) : tr('contextNone');
};
const mentionsHuman = (m) => m.mentions.some((id) => config.members[id]?.kind === 'human');
const field = (form, name) => form.elements.namedItem(name);

// 안 읽은 멘션은 localStorage에 {lastId, unread}로 둔다. 다시 열어도 남고 탭끼리 같다.
// lastId는 마지막으로 다룬 멘션까지의 글 번호다. 화면이 꺼진 동안 온 멘션은 이 번호 뒤부터 서버에 묻는다.
const mentionStorage = () => `agentchat.mentions.${config.workspace}`;
const loadMentions = () => JSON.parse(localStorage.getItem(mentionStorage()));
const saveMentions = (state) => localStorage.setItem(mentionStorage(), JSON.stringify(state));
const isShown = (m) => !document.hidden && m.channel === channel && (m.thread === null || m.thread === openThread);

// 새 멘션을 더하고, 지금 보이는 글과 없어진 채널의 글을 뺀 뒤 채널·스레드 표시를 다시 그린다.
function syncMentions(added = []) {
  const state = loadMentions() ?? { lastId, unread: [] };
  unreadMentions = updateUnread(state.unread, added, (m) => isShown(m) || !config.channels.includes(m.channel));
  if (added.length || unreadMentions.length !== state.unread.length) {
    saveMentions({ lastId: Math.max(state.lastId, lastId, ...added.map((m) => m.id)), unread: unreadMentions });
  }
  renderChannels();
  for (const li of document.querySelectorAll('#messages > li')) updateFoot(li);
}

// 본문의 글 번호(#132)는 그 글로 가는 링크로 바꾼다.
const refEls = (text, id) => splitRefs(text, id).map((part) => {
  if (typeof part === 'string') return part;
  const a = el('a', '', `#${part}`);
  a.href = `#${part}`;
  a.onclick = (e) => {
    e.preventDefault();
    goTo(part);
  };
  return a;
});

// 마크다운 나무(markdown.js)를 그린다. 코드와 링크 안의 글 번호는 링크로 바꾸지 않는다.
function markdownEls(nodes, id, refs = true) {
  return nodes.flatMap((node) => {
    if (typeof node === 'string') return refs ? refEls(node, id) : [node];
    const e = el(node.tag);
    if (node.tag === 'a') Object.assign(e, { href: node.href, title: node.href, target: '_blank', rel: 'noopener noreferrer' });
    if (node.start !== undefined) e.start = node.start;
    e.append(...markdownEls(node.children, id, refs && node.tag !== 'code' && node.tag !== 'a'));
    return [e];
  });
}

// 앱 알림 글(system)은 오류 원문이 들어 있어 마크다운으로 읽지 않는다.
function textEl(m) {
  const box = el('div', 'text');
  if (m.kind !== 'system') {
    box.classList.add('markdown');
    box.append(...markdownEls(parseMarkdown(m.text), m.id));
    return box;
  }
  // notice를 보는 사람 언어로 그린다. notice가 없는 옛 글은 text 그대로.
  box.append(...refEls(m.notice ? tr(`notice.${m.notice.code}`, m.notice.params) : m.text, m.id));
  return box;
}

// 글이 있는 채널(답글이면 스레드까지)을 열고 그 글을 잠깐 강조한다. 이미 열린 스레드는 다시 열지 않는다.
async function goTo(id) {
  try {
    const m = await api(`/api/messages/${id}`);
    if (m.channel !== channel) await selectChannel(m.channel);
    let li = m.thread === null ? $(`#messages > li[data-id="${id}"]`) : null;
    if (!li) {
      const root = m.thread ?? id;
      if (openThread !== root) await showThread(root);
      li = $(`#thread-messages > li[data-id="${id}"]`);
    }
    li?.scrollIntoView({ block: 'center' });
    li?.animate([{ outline: '3px solid var(--mention)' }, { outline: '3px solid transparent' }], 2500);
  } catch (err) {
    alert(err.message);
  }
}

function typingText(root) {
  return [...runners.values()]
    .filter((r) => r.state === 'running' && r.runningThread === root)
    .map((r) => tr('typing', { name: nameOf(r.id) }))
    .join(' ');
}

function formatSize(n) {
  if (n < 1024) return `${n}B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)}KB`;
  return `${(n / 1024 / 1024).toFixed(1)}MB`;
}

// 이미지는 미리보기(누르면 새 창), 나머지는 이름·크기 내려받기 링크.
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
  messageOf.set(li, m);
  const head = el('div', 'head');
  head.append(el('span', 'author', nameOf(m.author)), el('span', 'meta', `${tr(`kind.${m.kind}`)} · #${m.id} · ${dateFormat.format(new Date(m.ts))}`));
  if (!m.wake) head.append(el('span', 'nowake', tr('noWake')));
  li.append(head, textEl(m));
  if (m.files) li.append(filesEl(m.files));
  if (!inThread) {
    const foot = el('div', 'foot');
    foot.append(button('', () => showThread(m.id)), el('span', 'badge'), el('span', 'typing'));
    li.append(foot);
    updateFoot(li);
  }
  return li;
}

function updateFoot(li) {
  const id = Number(li.dataset.id);
  const n = replyCounts.get(id) ?? 0;
  li.querySelector('.foot button').textContent = n ? tr(`replies.${plural.select(n)}`, { n }) : tr('reply');
  li.querySelector('.foot .typing').textContent = typingText(id);
  const mentions = unreadMentions.filter((m) => m.thread === id).length;
  const badge = li.querySelector('.foot .badge');
  badge.hidden = !mentions;
  badge.textContent = tr('mentioned', { n: mentions });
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
    del.title = tr('deleteChannel', { channel: c });
    del.setAttribute('aria-label', del.title);
    row.append(b);
    const mentions = unreadMentions.filter((m) => m.channel === c);
    if (mentions.length) {
      const badge = button(tr('mentioned', { n: mentions.length }), () => goTo(mentions[0].id));
      badge.className = 'badge';
      badge.title = tr('goToMention');
      row.append(badge);
    }
    const rename = button('✎', () => askChannelName(c));
    rename.className = 'rename-channel needs-key';
    rename.title = tr('renameChannel', { channel: c });
    rename.setAttribute('aria-label', rename.title);
    row.append(rename, del);
    return row;
  }));
}

// Electron은 window.prompt()를 지원하지 않아 대화 상자로 받는다.
function askChannelName(from) {
  const dialog = $('#rename-channel');
  const input = field(dialog.querySelector('form'), 'to');
  input.value = from;
  dialog.returnValue = '';
  dialog.onclose = async () => {
    const to = input.value.trim();
    if (dialog.returnValue !== 'ok' || to === from) return;
    try {
      await api(`/api/channels/${encodeURIComponent(from)}/rename`, { method: 'POST', body: { to }, human: true });
      renameChannel(from, to); // SSE가 끊겨 있어도 이 탭은 바로 반영한다
      applyConfig(await api('/api/config'));
    } catch (err) {
      alert(err.message);
    }
  };
  dialog.showModal();
}

// 보던 채널·스레드와 안 읽은 멘션을 새 이름으로 잇는다. 뒤이어 새 설정(applyConfig)이 화면을 다시 그린다.
// SSE channel-renamed와 이 탭의 요청으로 두 번 불려도 된다.
function renameChannel(from, to) {
  config.channels = config.channels.map((c) => (c === from ? to : c));
  if (addChannel === from) addChannel = to;
  composer.rename(from, to);
  if (channel === from) {
    channel = to;
    $('#channel-title').textContent = `# ${to}`;
  }
  const state = loadMentions();
  if (state) saveMentions({ ...state, unread: state.unread.map((m) => (m.channel === from ? { ...m, channel: to } : m)) });
}

async function deleteChannel(c) {
  if (!confirm(tr('confirmDeleteChannel', { channel: c }))) return;
  try {
    await api(`/api/channels/${encodeURIComponent(c)}/delete`, { method: 'POST', body: {}, human: true });
    removeChannel(c); // SSE가 끊겨 있어도 이 탭은 바로 반영한다
  } catch (err) {
    alert(err.message);
  }
}

// 채널 머리: 참가자 버튼(누르면 사람과 이 채널의 AI 목록)과 세션 추가 버튼.
function renderChannelHead() {
  if (channel === null) return;
  const items = participants(config.members, channel, lang).map(([id, m]) => {
    const li = el('li');
    if (m.kind === 'human') {
      li.append(el('span', 'name', m.name), el('span', 'state', tr('kind.human')));
      return li;
    }
    li.append(el('span', 'name', m.name), stateEl(id), ...capEl(m));
    if (m.runner === 'claude') li.title = contextText(id);
    if (key) {
      const b = button('×', () => leaveChannel(id));
      b.title = tr('removeFromChannel', { name: m.name, channel });
      b.setAttribute('aria-label', b.title);
      li.append(b);
    }
    return li;
  });
  $('#open-members').textContent = tr('participants', { n: items.length });
  $('#channel-members').replaceChildren(...items);
  const none = !addCandidates(config.members, channel).length;
  $('#add-member').disabled = none;
  $('#add-member').title = none ? tr('noSessionToAdd') : '';
}

// 세션 추가 대화 상자. 고른 계정은 다시 그려도 유지하고, 후보에서 사라진 계정은 뺀다.
const addSelected = new Set();
let addChannel = null;
let addBusy = false;

function openAddSession() {
  addChannel = channel;
  addSelected.clear();
  $('#add-session-errors').replaceChildren();
  renderAddSession();
  $('#add-session').showModal();
}

function renderAddSession() {
  const candidates = addCandidates(config.members, addChannel);
  const ids = new Set(candidates.map(([id]) => id));
  for (const id of addSelected) if (!ids.has(id)) addSelected.delete(id);
  $('#add-session-title').textContent = tr('addSessionTitle', { channel: addChannel });
  $('#add-session-list').replaceChildren(...(candidates.length ? candidates.map(([id, m]) => {
    const box = el('input');
    box.type = 'checkbox';
    box.value = id;
    box.checked = addSelected.has(id);
    box.onchange = () => {
      if (box.checked) addSelected.add(id);
      else addSelected.delete(id);
      renderAddCount();
    };
    const text = el('span');
    text.append(el('strong', '', `${m.name} (${id})`), ' ', el('span', 'meta', m.runner), ' ', ...capEl(m));
    if (m.runner === 'claude') text.append(el('span', 'meta cwd', m.cwd));
    const label = el('label');
    label.append(box, text);
    const li = el('li');
    li.append(label);
    return li;
  }) : [el('li', 'empty', tr('noSessionToAdd'))]));
  renderAddCount();
}

function renderAddCount() {
  const submit = $('#add-session-submit');
  submit.textContent = tr(`addCount.${plural.select(addSelected.size)}`, { n: addSelected.size });
  submit.disabled = addBusy || !addSelected.size;
}

// 고른 계정을 차례로 넣는다. 모두 되면 닫고, 실패가 있으면 계정별 오류를 보이고 열어 둔다.
async function submitAddSession() {
  const target = addChannel;
  addBusy = true;
  renderAddCount();
  const failed = await addInOrder([...addSelected], (id) => api(`/api/channels/${encodeURIComponent(target)}/members`, { method: 'POST', body: { id }, human: true }));
  const errors = failed.map(({ id, error }) => `${config.members[id]?.name ?? id} (${id}): ${error}`);
  addBusy = false;
  try {
    applyConfig(await api('/api/config')); // SSE가 끊겨 있어도 이 탭은 바로 반영한다(성공한 계정은 목록에서 빠진다)
  } catch (err) {
    errors.push(err.message);
  }
  renderAddCount();
  $('#add-session-errors').replaceChildren(...errors.map((e) => el('li', '', e)));
  if (!errors.length) $('#add-session').close();
}

async function channelMember(path, body) {
  try {
    await api(path, { method: 'POST', body, human: true });
    applyConfig(await api('/api/config')); // SSE가 끊겨 있어도 이 탭은 바로 반영한다
  } catch (err) {
    alert(err.message);
  }
}
const leaveChannel = (id) => channelMember(`/api/channels/${encodeURIComponent(channel)}/members/${encodeURIComponent(id)}/delete`, {});

// 설정이 바뀌면(SSE config, 이 탭의 저장) 다시 그린다. 보던 채널이 없어졌으면 첫 채널로 옮긴다.
function applyConfig(next) {
  config = next;
  renderRunners();
  if (channel !== null && !config.channels.includes(channel)) {
    selectChannel(config.channels[0]);
    return;
  }
  syncMentions();
  renderChannelHead();
  if ($('#add-session').open) renderAddSession();
}

// 다른 탭에서 지운 경우도 SSE channel-deleted로 여기에 온다. 두 번 불려도 된다.
function removeChannel(c) {
  config.channels = config.channels.filter((x) => x !== c);
  if (channel === c) selectChannel(config.channels[0]);
  else syncMentions();
  composer.drop(c);
}

async function selectChannel(c) {
  channel = c;
  composer.move(c);
  closePanes();
  renderChannels();
  $('#channel-title').textContent = `# ${c}`;
  renderChannelHead();
  const list = await api(`/api/messages?channel=${encodeURIComponent(c)}`);
  for (const m of list) replyCounts.set(m.id, m.replies);
  $('#messages').replaceChildren(...list.map((m) => messageEl(m, false)));
  syncMentions();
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
  $('#thread-title').textContent = tr('threadTitle', { id: root });
  replyComposer.move(root);
  const list = await api(`/api/messages?channel=${encodeURIComponent(channel)}&thread=${root}&limit=${THREAD_LIMIT}`);
  if (openThread !== root) return; // 받는 동안 다른 스레드를 열었거나 닫았다
  $('#thread-messages').replaceChildren(...list.map((m) => messageEl(m, true)));
  syncMentions();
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

const soundOn = () => localStorage.getItem(SOUND_STORAGE) !== 'off';
const alertSound = (kind) => {
  if (soundOn()) playSound(kind);
};
const watchStop = stopWatcher(() => alertSound('stopped'));

function onMessage(m) {
  if (m.id <= lastId) return;
  lastId = m.id;
  if (m.notice?.code === 'runFailed') alertSound('failed');
  if (mentionsHuman(m) && document.hidden) {
    unread += 1;
    updateTitle();
  }
  if (mentionsHuman(m)) syncMentions([m]);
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
  const es = new EventSource(`/api/stream${lastId ? `?after=${lastId}` : ''}`);
  es.onmessage = (e) => onMessage(JSON.parse(e.data));
  es.addEventListener('ready', (e) => {
    lastId = Math.max(lastId, JSON.parse(e.data).lastId);
    if (!loadMentions()) saveMentions({ lastId, unread: [] }); // 처음 열 때는 지난 글을 모두 읽은 것으로 본다
  });
  es.addEventListener('channel-deleted', (e) => removeChannel(JSON.parse(e.data).name));
  es.addEventListener('channel-renamed', (e) => {
    const { from, to } = JSON.parse(e.data);
    renameChannel(from, to);
  });
  es.addEventListener('config', (e) => applyConfig(JSON.parse(e.data)));
  es.addEventListener('runner', (e) => {
    const s = JSON.parse(e.data);
    runners.set(s.id, s);
    watchStop([...runners.values()].map((r) => r.state));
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

async function refreshUsage() {
  if (!key || !Object.values(config.members).some((m) => m.runner === 'claude')) return;
  try {
    usage = await api('/api/usage', { human: true });
  } catch (err) {
    usage = { error: err.message };
  }
  renderUsage();
}

function renderUsage() {
  const box = $('#usage');
  box.hidden = !usage;
  if (!usage) return;
  box.title = usage.error ?? '';
  box.replaceChildren(el('strong', '', tr('usage')), ...(usage.error ? [el('p', '', tr('usageFailed'))] : ['session', 'week'].map((k) => {
    const { percent, resets } = usage[k];
    const meter = el('meter');
    Object.assign(meter, { min: 0, max: 100, value: percent, low: 50, high: 80, optimum: 0 });
    const row = el('div');
    row.append(el('span', '', `${tr(`usage.${k}`)} ${percent}%`), meter);
    if (resets) row.append(el('small', '', tr('usageResets', { at: resets })));
    return row;
  })));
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
    const badges = el('span', 'badges');
    badges.append(stateEl(id), ...capEl(m));
    title.append(el('strong', '', `${m.name} (${id})`), badges);
    li.append(title);
    const where = { claude: m.cwd, ollama: `${m.model} · ${m.ollamaUrl}`, external: tr('externalWhere') }[m.runner];
    li.append(el('div', 'meta', where));
    li.append(el('div', 'meta channels', m.channels.length ? m.channels.map((c) => `#${c}`).join(' ') : tr('noChannels')));
    if (m.runner === 'claude') {
      const box = el('div', 'context');
      const c = s?.context;
      if (c) {
        // 절반까지 보통, 80%를 넘으면 경고 색(meter의 low·high·optimum).
        const meter = el('meter');
        Object.assign(meter, { min: 0, max: c.window, value: c.used, low: c.window * 0.5, high: c.window * 0.8, optimum: 0 });
        box.append(meter);
      }
      box.append(el('span', 'meta', contextText(id)));
      li.append(box);
    }
    if (s) {
      const meta = tr('runnerMeta', { queue: s.queue, session: s.sessionId ?? tr('noSession') });
      li.append(el('div', 'meta', s.runningThread ? `${meta} · ${tr('runningThread', { id: s.runningThread })}` : meta));
    }
    if (s?.lastError) li.append(el('div', 'error', tr('lastError', { error: s.lastError })));
    if (key) {
      const row = el('div', 'row');
      if (s) row.append(button(tr(s.enabled ? 'disable' : 'enable'), () => action(id, s.enabled ? 'disable' : 'enable')));
      row.append(button(tr('edit'), () => editMember(id)));
      if (m.runner === 'claude' && s?.sessionId) {
        const open = button(tr(s.state === 'off' ? 'openTerminal' : 'openTerminalCopy'), () => action(id, 'open-terminal'));
        if (s.state !== 'off') open.title = tr('openTerminalCopyHint');
        row.append(open);
      }
      if (m.runner === 'external' || s?.state === 'off') {
        row.append(button(tr('renameId'), () => renameMember(id)), button(tr('delete'), () => deleteMember(id)));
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

// Electron은 window.prompt()를 지원하지 않아 대화 상자(#rename)로 받는다.
function renameMember(id) {
  const dialog = $('#rename');
  const input = field(dialog.querySelector('form'), 'to');
  input.value = id;
  dialog.returnValue = '';
  dialog.onclose = () => {
    const to = input.value.trim();
    if (dialog.returnValue === 'ok' && to !== id) manageMember(id, 'rename', { to });
  };
  dialog.showModal();
}

function deleteMember(id) {
  if (!window.confirm(tr('confirmDeleteMember', { name: config.members[id].name, id }))) return;
  manageMember(id, 'delete', {});
}

// 웹 화면은 고른 폴더의 절대 경로를 받지 못해서, 서버(앱)가 폴더 선택 창을 띄운다.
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

// 모델 고르기: 목록에 있으면 그 항목, 아니면 직접 입력(*)에 그 값을 둔다.
function chooseModel(select, custom, wanted) {
  const known = [...select.options].some((o) => o.value !== '*' && o.value === wanted);
  select.value = known ? wanted : '*';
  custom.value = known ? '' : wanted;
  custom.hidden = select.value !== '*';
}
const modelOf = (select, custom) => (select.value === '*' ? custom.value.trim() : select.value);

// PC Ollama 모델 목록을 받아 고르는 목록을 채운다. 실패해도 직접 입력은 된다.
async function loadOllamaModels(wanted) {
  const form = $('#member-form');
  const select = field(form, 'ollamaModel');
  const custom = field(form, 'ollamaModelCustom');
  const want = wanted ?? modelOf(select, custom);
  const url = field(form, 'ollamaUrl').value.trim();
  const error = $('#ollama-error');
  error.textContent = '';
  let models = [];
  if (url) {
    try {
      ({ models } = await api(`/api/ollama-models?url=${encodeURIComponent(url)}`, { human: true }));
    } catch (err) {
      error.textContent = err.message;
    }
  }
  fillOllamaModels(models, want || models[0] || '');
}

function fillOllamaModels(models, wanted) {
  const form = $('#member-form');
  const select = field(form, 'ollamaModel');
  const option = (value, text) => {
    const o = el('option', '', text);
    o.value = value;
    return o;
  };
  const customOption = option('*', tr('modelCustom'));
  customOption.dataset.i18n = 'modelCustom';
  select.replaceChildren(...models.map((m) => option(m, m)), customOption);
  chooseModel(select, field(form, 'ollamaModelCustom'), wanted);
}

// 허용 도구 체크박스(쉬운 이름·한 줄 설명·작은 도구 이름). 문구는 applyTexts가 채운다.
function renderToolBoxes() {
  for (const box of TOOL_BOXES) {
    const label = el('label', 'tool');
    const input = el('input');
    input.type = 'checkbox';
    input.name = 'toolBox';
    input.value = box.key;
    const name = el('span', 'tool-name');
    name.dataset.i18n = `tool.${box.key}`;
    const desc = el('span', 'desc');
    desc.dataset.i18n = `tool.${box.key}.desc`;
    const text = el('span');
    text.append(name, ' ', el('code', '', box.tools.join(' ')), desc);
    label.append(input, text);
    document.querySelector(`.tool-group[data-group="${box.group}"]`).append(label);
  }
}

const toolBoxes = () => [...$('#member-form').querySelectorAll('input[name="toolBox"]')];
const formTools = () => formToTools(toolBoxes().filter((b) => b.checked).map((b) => b.value), splitTools(field($('#member-form'), 'allowedTools').value));

function setTools(tools) {
  const form = $('#member-form');
  const { boxes, advanced } = toolsToForm(tools);
  for (const b of toolBoxes()) b.checked = boxes.includes(b.value);
  field(form, 'allowedTools').value = advanced.join('\n');
  $('#tools-advanced').open = advanced.length > 0;
  syncTools();
}

// 체크박스·고급 칸이 바뀌면 프리셋 표시(정확히 같은 프리셋, 아니면 직접 고르기)와 경고를 맞춘다.
function syncTools() {
  const form = $('#member-form');
  field(form, 'preset').value = presetOf(formTools());
  $('#bash-warn').hidden = !splitTools(field(form, 'allowedTools').value).includes('Bash');
  $('#user-settings-warn').hidden = !field(form, 'useUserSettings').checked;
}

function showRunnerFields() {
  const form = $('#member-form');
  const runner = field(form, 'runner').value;
  for (const label of form.querySelectorAll('[data-runner]')) label.hidden = !label.dataset.runner.split(' ').includes(runner);
}

// 수정 중(id 잠김)이면 그 계정 이름, 아니면 추가. 다른 탭에서 지운 계정이면 id를 보인다.
function renderMemberFormTitle() {
  const id = field($('#member-form'), 'id');
  $('#member-form-title').textContent = id.readOnly ? tr('editAccount', { name: config.members[id.value]?.name ?? id.value }) : tr('addAccount');
}

function resetMemberForm() {
  const form = $('#member-form');
  form.reset();
  field(form, 'id').readOnly = false;
  renderMemberFormTitle();
  $('#member-error').textContent = '';
  $('#ollama-error').textContent = '';
  chooseModel(field(form, 'claudeModel'), field(form, 'claudeModelCustom'), '');
  fillOllamaModels([], '');
  setTools(PRESETS.read);
  showRunnerFields();
}

function editMember(id) {
  const form = $('#member-form');
  const m = config.members[id];
  resetMemberForm();
  field(form, 'id').value = id;
  field(form, 'id').readOnly = true;
  renderMemberFormTitle();
  field(form, 'name').value = m.name;
  field(form, 'runner').value = m.runner;
  field(form, 'cwd').value = m.cwd ?? '';
  field(form, 'useUserSettings').checked = m.useUserSettings === true;
  setTools(m.allowedTools ?? PRESETS.read);
  field(form, 'ollamaUrl').value = m.ollamaUrl ?? '';
  field(form, 'system').value = m.system ?? '';
  if (m.runner === 'claude') chooseModel(field(form, 'claudeModel'), field(form, 'claudeModelCustom'), m.model ?? '');
  showRunnerFields();
  if (m.runner === 'ollama') loadOllamaModels(m.model);
}

async function saveMember(e) {
  e.preventDefault();
  const form = $('#member-form');
  const v = (name) => field(form, name).value.trim();
  const runner = v('runner');
  const body = { name: v('name'), kind: 'ai', runner };
  if (runner === 'claude') {
    body.cwd = v('cwd');
    body.allowedTools = formTools();
    if (!body.allowedTools.length) {
      $('#member-error').textContent = tr('toolsRequired');
      return;
    }
    const model = modelOf(field(form, 'claudeModel'), field(form, 'claudeModelCustom'));
    if (model) body.model = model;
    if (field(form, 'useUserSettings').checked) body.useUserSettings = true;
  }
  if (runner === 'ollama') {
    body.model = modelOf(field(form, 'ollamaModel'), field(form, 'ollamaModelCustom'));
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
    headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': encodeURIComponent(file.name), 'X-Human-Key': key, 'X-Lang': lang },
    body: file,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(`${file.name}: ${data.error}`);
  return data.id;
}

// 입력 칸 하나: 보낼 첨부 목록(첨부 버튼·끌어다 놓기·이미지 붙여넣기). 보낼 때 하나씩 올린 뒤 글을 쓴다.
// @ 멘션 목록: 커서 앞이 @조각이면 부를 수 있는 대상을 띄운다. 한글 조합 중에는 거르지 않고 조합이 끝난 글자로 거른다.
// onKey(e)는 목록이 열려 있을 때 ↑↓·Enter·Tab·Esc를 처리하고 처리했으면 true(그 Enter는 글을 보내지 않는다).
function setupMentions(form) {
  const text = field(form, 'text');
  const list = form.querySelector('.mentions');
  let items = [];
  let active = 0;
  let span = null;
  const close = () => {
    items = [];
    list.hidden = true;
    text.setAttribute('aria-expanded', 'false');
    text.removeAttribute('aria-activedescendant');
  };
  const choose = (i) => {
    const next = insertMention(text.value, span.start, span.end, items[i].id);
    text.value = next.text;
    text.setSelectionRange(next.caret, next.caret);
    close();
    text.focus();
  };
  const render = () => {
    list.replaceChildren(...items.map((c, i) => {
      const li = el('li', i === active ? 'active' : '');
      li.id = `${list.id}-${i}`;
      li.setAttribute('role', 'option');
      li.setAttribute('aria-selected', String(i === active));
      li.append(el('strong', '', c.member ? c.member.name : tr('mentionAll')), el('span', 'id', `@${c.id}`));
      if (c.member) li.append(el('span', 'meta', tr(`kind.${c.member.kind}`)));
      if (c.member?.kind === 'ai') li.append(stateEl(c.id), ...capEl(c.member));
      li.onmousedown = (e) => e.preventDefault(); // 글쓰기 칸의 포커스를 지킨다
      li.onclick = () => choose(i);
      return li;
    }));
    list.hidden = false;
    text.setAttribute('aria-expanded', 'true');
    text.setAttribute('aria-activedescendant', `${list.id}-${active}`);
    list.children[active].scrollIntoView({ block: 'nearest' });
  };
  const update = () => {
    const caret = text.selectionStart;
    const q = text.selectionEnd === caret ? mentionQuery(text.value, caret) : null;
    items = q ? filterMentions(mentionCandidates(config.members, channel, field(form, 'author').value), q.query) : [];
    if (!items.length) return close();
    span = { start: q.start, end: caret };
    active = 0;
    render();
  };
  text.addEventListener('input', (e) => {
    if (!e.isComposing) update();
  });
  text.addEventListener('compositionend', update);
  text.addEventListener('click', update);
  text.addEventListener('keyup', (e) => {
    if (['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) update();
  });
  text.addEventListener('blur', close);
  close();
  return {
    onKey(e) {
      if (list.hidden) return false;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        active = (active + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        render();
      } else if ((e.key === 'Enter' && !e.shiftKey) || e.key === 'Tab') {
        choose(active);
      } else if (e.key === 'Escape') {
        close();
      } else {
        return false;
      }
      e.preventDefault();
      return true;
    },
  };
}

// 쓰던 본문·첨부는 자리(채널이나 스레드)마다 따로 둔다. move로 자리를 옮기면 두고 간 것이 다시 보인다.
function setupComposer(form, thread) {
  const drafts = draftBox();
  let pending = [];
  const text = field(form, 'text');
  const mentions = setupMentions(form);
  const input = field(form, 'files');
  const error = form.querySelector('.error');
  const sendButton = form.querySelector('.send');
  const render = () => form.querySelector('.attachments').replaceChildren(...pending.map((f, i) => {
    const li = el('li', '', `${f.name} (${formatSize(f.size)})`);
    li.append(button(tr('removeAttachment'), () => {
      pending.splice(i, 1);
      render();
    }));
    return li;
  }));
  const add = (files) => {
    const problems = [];
    for (const f of files) {
      if (f.size > FILE_LIMIT) problems.push(tr('fileTooLargeClient', { name: f.name, mb: FILE_LIMIT / 1024 / 1024 }));
      else if (pending.length >= MAX_FILES) problems.push(tr('tooManyFiles', { name: f.name, max: MAX_FILES }));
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
    // 올리는 동안 채널·스레드를 옮겨도 보내기를 누른 곳에 쓴다.
    const { place } = drafts;
    const root = thread();
    const body = { author: field(form, 'author').value, channel, ...(root ? { thread: root } : {}), text: text.value };
    try {
      const files = [];
      for (const f of [...pending]) files.push(await upload(f, body.author));
      await api('/api/human/messages', { method: 'POST', human: true, body: { ...body, ...(files.length ? { files } : {}) } });
      if (drafts.place === place) {
        text.value = '';
        pending = [];
        render();
      } else {
        drafts.drop(place);
      }
    } catch (err) {
      if (drafts.place === place) error.textContent = err.message;
      else alert(err.message);
    } finally {
      sendButton.disabled = false;
    }
  };
  text.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229 || mentions.onKey(e)) return; // 229: 한글 등 입력 조합 중
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      form.requestSubmit();
    }
  });
  return {
    move(next) {
      if (drafts.place === next) return;
      // 미리 채운 @id만 있으면 쓰던 글이 아니다
      const empty = !pending.length && (!text.value.trim() || text.value === text.dataset.prefill);
      const draft = drafts.move(next, empty ? null : { text: text.value, files: pending });
      text.value = draft?.text ?? '';
      text.dataset.prefill = '';
      pending = draft?.files ?? [];
      error.textContent = '';
      render();
    },
    drop: drafts.drop,
    rename: drafts.rename,
  };
}

// 사전 문구를 화면에 넣는다. data-i18n은 글자, data-i18n-<속성>은 그 속성.
function applyTexts() {
  document.documentElement.lang = lang;
  dateFormat = new Intl.DateTimeFormat(lang, { dateStyle: 'medium', timeStyle: 'medium' });
  plural = new Intl.PluralRules(lang);
  for (const e of document.querySelectorAll('[data-i18n]')) e.textContent = tr(e.dataset.i18n);
  for (const attr of ['placeholder', 'title', 'aria-label']) {
    for (const e of document.querySelectorAll(`[data-i18n-${attr}]`)) e.setAttribute(attr, tr(e.getAttribute(`data-i18n-${attr}`)));
  }
}

function setLang(next) {
  lang = next;
  localStorage.setItem(LANG_STORAGE, lang);
  applyTexts();
  if (!config) return; // 설정을 받기 전에는 그린 것이 없다
  renderChannels();
  renderChannelHead();
  renderRunners();
  renderUsage();
  renderMemberFormTitle();
  if (openThread) $('#thread-title').textContent = tr('threadTitle', { id: openThread });
  for (const li of document.querySelectorAll('.messages > li')) li.replaceWith(messageEl(messageOf.get(li), li.parentElement.id === 'thread-messages'));
  renderTyping();
}

// 설정 창(테마·언어·알림 소리). 바꾸면 바로 적용하고 저장한다. 사람 키가 없어도 쓴다.
function setupSettings() {
  const dialog = $('#settings');
  const form = dialog.querySelector('form');
  field(form, 'lang').replaceChildren(...LANGS.map((l) => {
    const o = el('option', '', LANG_NAMES[l]);
    o.value = l;
    o.lang = l;
    return o;
  }));
  $('#open-settings').onclick = () => {
    field(form, 'theme').value = document.documentElement.dataset.theme;
    field(form, 'lang').value = lang;
    field(form, 'sound').checked = soundOn();
    dialog.showModal();
  };
  form.addEventListener('change', (e) => {
    if (e.target.name === 'theme') {
      localStorage.setItem(THEME_STORAGE, e.target.value);
      document.documentElement.dataset.theme = e.target.value;
    }
    if (e.target.name === 'lang') setLang(e.target.value);
    if (e.target.name === 'sound') {
      localStorage.setItem(SOUND_STORAGE, e.target.checked ? 'on' : 'off');
      alertSound('stopped'); // 켤 때 들어 보게 한다(끄면 나지 않는다)
    }
  });
  // 테마를 저장하기 전에는 OS 설정이 바뀌면 따라간다(처음 값은 index.html이 그리기 전에 정한다).
  darkQuery.addEventListener('change', () => {
    if (!themeSaved()) document.documentElement.dataset.theme = darkQuery.matches ? 'dark' : 'light';
  });
}

async function main() {
  config = await api('/api/config');
  $('#workspace').textContent = config.workspace;
  $('#version').textContent = `AgentChat ${(await api('/api/version')).version}`;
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
  composer = setupComposer($('#composer'), () => null);
  replyComposer = setupComposer($('#thread-composer'), () => openThread);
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
  $('#add-member').onclick = openAddSession;
  $('#add-session-submit').onclick = submitAddSession;
  // 바깥(배경)을 누르면 닫는다. 대화 상자 안쪽은 form이 덮고 있어 대상이 dialog 자신이 아니다.
  $('#add-session').addEventListener('click', (e) => {
    if (e.target === e.currentTarget) e.currentTarget.close();
  });
  const form = $('#member-form');
  field(form, 'runner').onchange = showRunnerFields;
  field(form, 'preset').onchange = (e) => {
    if (e.target.value !== 'custom') setTools(PRESETS[e.target.value]);
  };
  form.querySelector('.tools').addEventListener('change', (e) => {
    if (e.target.name !== 'preset') syncTools();
  });
  field(form, 'allowedTools').oninput = syncTools;
  field(form, 'useUserSettings').onchange = syncTools;
  for (const name of ['claudeModel', 'ollamaModel']) {
    field(form, name).onchange = (e) => {
      field(form, `${name}Custom`).hidden = e.target.value !== '*';
    };
  }
  field(form, 'ollamaUrl').onchange = () => loadOllamaModels();
  $('#refresh-models').onclick = () => loadOllamaModels();
  resetMemberForm();
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) return;
    unread = 0;
    updateTitle();
    syncMentions();
    refreshUsage();
  });
  addEventListener('storage', (e) => {
    if (e.key === mentionStorage()) syncMentions(); // 다른 탭에서 읽었거나 새로 받은 멘션
  });
  refreshUsage();
  setInterval(() => document.hidden || refreshUsage(), USAGE_REFRESH_MS);
  const seen = loadMentions()?.lastId;
  connect();
  if (config.channels.length) await selectChannel(config.channels[0]);
  if (seen !== undefined) syncMentions(await api(`/api/mentions?after=${seen}`));
}

renderToolBoxes();
applyTexts();
setupSettings();
main().catch((err) => {
  document.body.replaceChildren(el('p', 'error', tr('loadFailed', { error: err.message })));
});
