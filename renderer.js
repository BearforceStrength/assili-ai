// ClaudeMac window: chat list, messages, composer, model picker and preview panel.
const $ = (id) => document.getElementById(id);
const bridge = window.api;

const state = { chats: [], current: null, allowEdits: false, model: 'smart', theme: 'terminal', modelV: 2, pvWidth: 0 };
const running = new Set();
let paintQueued = false, query = '', home = '', modelList = [];
let pv = { url: '', title: '', file: null, block: null }; // what the preview panel shows
let pvErrors = [];
let attachments = []; // files waiting to go with the next message: { path, name, url, image }
let imageMode = false; // the Make a picture button

const themes = { terminal: 'Terminal', light: 'Light', hacker: 'Hacker', system: 'System' };
const starters = [
  ['game', 'Make a fun space shooter game I can play'],
  ['globe', 'Build a modern website for a coffee shop'],
  ['image', 'Draw a picture of a cozy cabin in the snowy mountains at night'],
  ['folder', 'Explain what the files in this folder do'],
];

// ---------- small helpers ----------
function el(cls, text, tag) {
  const n = document.createElement(tag || 'div');
  if (cls) n.className = cls;
  if (text != null) n.textContent = text;
  return n;
}
// A line icon from icons.css. It takes the colour of the text around it.
function icon(name, extra) { const i = el('ic i-' + name + (extra ? ' ' + extra : ''), null, 'span'); i.setAttribute('aria-hidden', 'true'); return i; }
function btn(cls, text, onclick, title) {
  const b = el(cls, text, 'button');
  b.type = 'button';
  if (onclick) b.addEventListener('click', onclick);
  if (title) { b.title = title; b.setAttribute('aria-label', title); }
  return b;
}
const base = (p) => Lib.base(p);
const chat = () => state.chats.find((c) => c.id === state.current) || null;
const byId = (id) => state.chats.find((c) => c.id === id) || null;
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const isAbs = (p) => /^([a-zA-Z]:[\\/]|\\\\|\/)/.test(p);
const sep = () => (bridge.platform === 'win32' ? '\\' : '/');

function copyBtn(get) {
  const b = btn('copy', 'Copy', async () => {
    try { await navigator.clipboard.writeText(get() || ''); b.textContent = 'Copied'; }
    catch { b.textContent = 'Copy failed'; }
    setTimeout(() => (b.textContent = 'Copy'), 1200);
  }, 'Copy reply');
  b.textContent = 'Copy';
  return b;
}

function newChat(folder) {
  const c = { id: uid(), title: 'New chat', folder: folder || (chat() && chat().folder) || home, messages: [], sessionId: null, created: Date.now() };
  state.chats.unshift(c);
  state.current = c.id;
  closePreview();
  clearAttachments();
  save(); render();
  $('input').focus();
  return c;
}
function deleteChat(id) {
  const c = byId(id);
  if (!c) return;
  if (!confirm(`Delete "${c.title}"? This can't be undone.`)) return;
  if (running.has(id)) bridge.stop(id);
  state.chats = state.chats.filter((x) => x.id !== id);
  if (state.current === id) state.current = state.chats[0] ? state.chats[0].id : null;
  if (!state.current) newChat();
  save(); render();
}

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const data = { chats: state.chats.map((c) => ({ ...c, messages: c.messages.map((m) => { const x = { ...m }; delete x.pending; return x; }) })),
      current: state.current, allowEdits: state.allowEdits, model: state.model, theme: state.theme, modelV: state.modelV, pvWidth: state.pvWidth };
    bridge.save(data);
  }, 150);
}

// ---------- rendering one reply ----------
function renderMarkdown(text) {
  const box = el('md');
  box.innerHTML = Lib.md(text); // Lib.md escapes everything it is given
  box.querySelectorAll('a[data-ext]').forEach((a) => a.addEventListener('click', (e) => { e.preventDefault(); bridge.openExternal(a.getAttribute('href')); }));
  box.querySelectorAll('pre').forEach((pre) => {
    const code = pre.textContent;
    const kind = Lib.previewKind(pre.dataset.lang, code);
    const bar = el('code-bar');
    bar.append(el('lang', pre.dataset.lang || 'code', 'span'));
    if (kind) bar.append(btn('prev', 'Preview', () => previewCode(code, kind), kind === 'svg' ? 'Preview this SVG' : 'Preview this page'));
    const cb = btn('copy', 'Copy', async () => { try { await navigator.clipboard.writeText(code); cb.textContent = 'Copied'; } catch {} setTimeout(() => (cb.textContent = 'Copy'), 1200); }, 'Copy code');
    bar.append(cb);
    pre.before(bar);
    const wrap = el('codeblock');
    bar.before(wrap); wrap.append(bar, pre);
  });
  return box;
}

function partEl(p, live) {
  if (p.type === 'text') return renderMarkdown(p.text);
  if (p.type === 'thinking') {
    const d = el('thinking', null, 'details');
    const s = el('', live ? 'Thinking…' : 'Thought process', 'summary');
    d.append(s, el('thinking-body', p.text));
    return d;
  }
  if (p.type === 'tool') {
    const d = el('step' + (p.error ? ' failed' : '') + (p.result == null ? ' busy' : ''), null, 'details');
    const s = el('', null, 'summary');
    s.append(el('step-dot', null, 'span'), el('step-label', p.label || 'Tool', 'span'));
    if (p.error) s.append(el('step-flag', 'failed', 'span'));
    d.append(s);
    if (p.input) { d.append(el('step-h', 'Input'), el('step-io', p.input, 'pre')); }
    if (p.result != null) { d.append(el('step-h', 'Output'), el('step-io' + (p.error ? ' err' : ''), p.result || '(no output)', 'pre')); }
    return d;
  }
  return el('');
}

const ROUTER_NAMES = { auto: 'FreeLLMAPI Auto', 'auto:smart': 'FreeLLMAPI Auto (smart)', 'auto:fast': 'FreeLLMAPI Auto (fast)' };
const modelName = (id) => ROUTER_NAMES[id] || id;
function routeEl(m) {
  const r = m.route;
  const line = el('route');
  if (r.task === 'image') {
    line.textContent = (m.images || []).length ? `Picture made by ${m.model || 'an image model'}`
      : m.pending ? (r.note || (r.label === 'editing your picture' ? 'Editing your picture with an image model…' : 'Making a picture with an image model…'))
      : 'Tried to make a picture';
    return line;
  }
  if (r.model) line.textContent = `Picked for ${r.label || r.task}: ${modelName(r.model)}`;
  else line.textContent = r.note || `Smart pick: ${r.label || r.task}`;
  if (r.candidates && r.candidates.length > 1) line.title = 'Backups if it fails: ' + r.candidates.slice(1).map(modelName).join(', ');
  for (const f of m.fallbacks || []) {
    const x = el('fallback', `${f.from ? modelName(f.from) : 'The first model'} didn't answer, so I switched to ${f.to ? modelName(f.to) : 'FreeLLMAPI Auto'}.`);
    if (f.reason) x.title = f.reason;
    line.append(x);
  }
  return line;
}

function messageEl(m, i, all) {
  const row = el('row ' + m.role);
  if (m.role === 'user') {
    if (m.files && m.files.length) row.append(filesEl(m.files));
    row.append(el('bubble', m.text));
    return row;
  }
  if (m.route) row.append(routeEl(m));
  const body = el('reply');
  for (const t of m.tools || []) body.append(el('tool', t)); // chats saved by older versions
  const parts = m.parts || [];
  const last = parts.length - 1;
  parts.forEach((p, k) => {
    body.append(partEl(p, m.pending && k === last));
    if (p.file && p.result != null && !p.error) {
      const web = !!Lib.fileKind(p.file);
      const a = btn('artifact' + (web ? ' web' : ''), null, () => previewFile(p.file), 'Preview ' + p.file);
      a.append(icon(web ? 'globe' : 'file'), el('', base(p.file), 'span'));
      body.append(a);
    }
  });
  for (const img of m.images || []) body.append(pictureEl(img));
  if (!parts.length && m.text) body.append(renderMarkdown(m.text));
  if (m.pending) {
    const w = el('working');
    w.innerHTML = '<span class="typing"><i></i><i></i><i></i></span>';
    body.append(w);
  }
  row.append(body);
  if (m.error) row.append(el('error', m.error));
  if (m.denied && all && i === all.length - 1) row.append(deniedEl(m.denied));
  if (!m.pending) {
    const meta = el('meta');
    const bits = [];
    if (m.stopped) bits.push('Stopped');
    if (m.model) bits.push(m.model);
    if (m.ms) bits.push((m.ms / 1000).toFixed(1) + 's');
    if (bits.length) meta.append(el('', bits.join(' · '), 'span'));
    if (m.text && !(m.images || []).length) meta.append(copyBtn(() => m.text));
    const isLast = all && i === all.length - 1;
    if ((m.error || m.stopped) && isLast) meta.append(btn('copy', 'Retry', () => retry(), 'Send the last message again'));
    if (m.route && m.route.task === 'image' && isLast && !m.forced) meta.append(btn('copy', 'Answer in chat instead', () => retry('chat'), 'Have Claude answer in words or code instead of making a picture'));
    if (m.route && m.route.task !== 'image' && m.route.model && !m.route.model.startsWith('auto') && !m.error) meta.append(voteEl(m));
    row.append(meta);
  }
  return row;
}

function voteEl(m) {
  const box = el('vote');
  const cast = (v) => {
    const prev = m.vote || null;
    const next = prev === v ? null : v;
    m.vote = next;
    bridge.feedback(m.route.model, m.route.task, next, prev);
    save(); paintAll();
  };
  const up = btn('vote-btn' + (m.vote === 'up' ? ' on' : ''), null, () => cast('up'), 'Good answer. Smart pick will use this model more for ' + (m.route.label || 'this'));
  const down = btn('vote-btn' + (m.vote === 'down' ? ' on' : ''), null, () => cast('down'), 'Poor answer. Smart pick will use this model less for ' + (m.route.label || 'this'));
  up.dataset.v = 'up'; down.dataset.v = 'down';
  up.append(icon('thumb')); down.append(icon('thumb', 'down'));
  box.append(up, down);
  return box;
}

function filesEl(files) {
  const box = el('sent-files');
  for (const f of files) {
    if (f.image && f.url) {
      const img = el('sent-thumb', null, 'img');
      img.src = f.url; img.alt = f.name; img.title = f.name;
      img.addEventListener('click', () => openPreview({ url: f.url, title: f.name }));
      box.append(img);
    } else box.append(el('sent-file', '📄 ' + f.name));
  }
  return box;
}

function pictureEl(img) {
  const url = 'preview://image/' + encodeURIComponent(img.name);
  const fig = el('picture', null, 'figure');
  const pic = el('', null, 'img');
  pic.src = url; pic.alt = 'Picture made by ' + (img.model || 'an image model');
  pic.addEventListener('click', () => openPreview({ url, title: 'Picture' }));
  pic.addEventListener('error', () => { fig.replaceWith(el('error', 'This picture was moved or deleted from your computer.')); }, { once: true });
  const bar = el('picture-bar');
  bar.append(
    btn('pill', 'Save as…', () => bridge.saveImage(img.name), 'Save this picture somewhere'),
    btn('pill', 'Use this picture', async () => { const f = await bridge.imageAttachment(img.name); if (f) addAttachment(f); $('input').focus(); }, 'Attach it to your next message, to edit it or build with it'),
    btn('pill', 'Show in folder', () => bridge.showImage(img.name)),
  );
  fig.append(pic, bar);
  return fig;
}

function deniedEl(tools) {
  const box = el('denied');
  const edits = tools.some((t) => /^(Write|Edit|MultiEdit|NotebookEdit)$/.test(t));
  if (!state.allowEdits && edits) {
    box.append(el('denied-text', 'Claude needs permission to change files, and Edit files is off.'));
    box.append(btn('denied-go', 'Allow edits and continue', () => {
      state.allowEdits = true;
      save();
      $('input').value = 'Edit files is on now. Please go ahead.';
      send();
    }));
  } else {
    box.append(el('denied-text', `Assili AI blocked: ${tools.join(', ')}. Claude can read files and edit them in the working folder, but can't run commands that change things.`));
  }
  return box;
}

// ---------- preview panel ----------
function openPreview(p) {
  pv = { url: p.url, title: p.title || 'Preview', file: p.file || null, block: p.block || null };
  pvErrors = [];
  showErrors();
  $('pvTitle').textContent = pv.title;
  $('pvTitle').title = pv.file || pv.title;
  $('pvOpen').hidden = !(pv.file || pv.block);
  $('pvOpen').textContent = pv.file && !Lib.fileKind(pv.file) ? 'Show in folder' : 'Open in browser';
  $('pvSave').hidden = !pv.block;
  $('pvFrame').src = pv.url;
  $('preview').hidden = false;
  document.body.classList.add('previewing');
  applyPvWidth();
}
async function previewCode(code, kind) {
  const id = await bridge.setBlock(code, kind);
  openPreview({ url: `preview://block/${id}/${kind === 'svg' ? 'picture.svg' : 'index.html'}`, title: kind === 'svg' ? 'SVG preview' : 'Page preview', block: id });
}
async function previewFile(p) {
  const c = chat();
  const f = isAbs(p) ? p : (c ? c.folder : home).replace(/[\\/]+$/, '') + sep() + p;
  await bridge.allowPreview(f);
  if (!Lib.fileKind(f)) { bridge.openFile(f); return; }
  openPreview({ url: await bridge.fileUrl(f), title: base(f), file: f });
}
function closePreview() {
  $('preview').hidden = true;
  $('pvFrame').src = 'about:blank';
  document.body.classList.remove('previewing');
  pv = { url: '', title: '', file: null, block: null };
  pvErrors = [];
  showErrors();
}
function reloadPreview() {
  if (!pv.url) return;
  pvErrors = []; showErrors();
  $('pvFrame').src = 'about:blank';
  setTimeout(() => { $('pvFrame').src = pv.url; }, 30);
}
function showErrors() {
  const bar = $('pvErrors');
  bar.textContent = '';
  bar.hidden = !pvErrors.length;
  if (!pvErrors.length) return;
  const first = pvErrors[0];
  const text = el('pv-err-text', (pvErrors.length > 1 ? pvErrors.length + ' problems. ' : '') + first.message + (first.where ? ' (' + first.where + ')' : ''));
  text.title = pvErrors.map((e) => e.message + (e.where ? ' (' + e.where + ')' : '')).join('\n');
  const c = chat();
  const fix = btn('pv-fix', 'Ask Claude to fix it', () => {
    const list = pvErrors.slice(0, 5).map((e) => '- ' + e.message + (e.where ? ' (at ' + e.where + ')' : '')).join('\n');
    $('input').value = 'The preview of ' + (pv.title || 'the page') + ' shows ' + (pvErrors.length > 1 ? 'these errors' : 'this error') + ':\n' + list + '\nPlease find the cause and send the whole fixed file.';
    pvErrors = []; showErrors();
    send();
  }, 'Send the error to Claude');
  fix.disabled = !!(c && running.has(c.id));
  bar.append(el('pv-err-icon', '!', 'span'), text, fix, btn('pv-err-x', '×', () => { pvErrors = []; showErrors(); }, 'Hide'));
}
window.addEventListener('message', (e) => {
  if (e.source !== $('pvFrame').contentWindow) return; // only the page in the preview
  const d = e.data;
  if (!d || d.claudemacPreview !== 1 || typeof d.message !== 'string') return;
  if (pvErrors.length >= 20 || pvErrors.some((x) => x.message === d.message)) return;
  pvErrors.push({ kind: String(d.kind || ''), message: d.message.slice(0, 500), where: String(d.where || '').slice(0, 120) });
  showErrors();
});
function applyPvWidth() {
  const w = state.pvWidth;
  document.documentElement.style.setProperty('--pv-width', w ? Math.max(320, Math.min(w, window.innerWidth - 420)) + 'px' : '46%');
}
(function splitter() {
  const h = $('pvResize');
  let dragging = false;
  h.addEventListener('pointerdown', (e) => { dragging = true; h.setPointerCapture(e.pointerId); document.body.classList.add('resizing'); });
  h.addEventListener('pointermove', (e) => { if (!dragging) return; state.pvWidth = Math.round(window.innerWidth - e.clientX); applyPvWidth(); });
  const end = () => { if (!dragging) return; dragging = false; document.body.classList.remove('resizing'); save(); };
  h.addEventListener('pointerup', end); h.addEventListener('pointercancel', end);
  h.addEventListener('dblclick', () => { state.pvWidth = 0; applyPvWidth(); save(); });
  window.addEventListener('resize', applyPvWidth);
})();

// ---------- attachments ----------
function addAttachment(f) {
  if (!f) return;
  if (f.error) { flash(f.error); return; }
  if (attachments.some((a) => a.path === f.path)) return;
  if (attachments.length >= 10) { flash('You can attach up to 10 files to one message.'); return; }
  attachments.push(f);
  renderAttachments();
}
function clearAttachments() { attachments = []; renderAttachments(); }
function renderAttachments() {
  const box = $('attachments');
  box.textContent = '';
  box.hidden = !attachments.length;
  attachments.forEach((f, k) => {
    const chip = el('att');
    if (f.image && f.url) { const i = el('att-thumb', null, 'img'); i.src = f.url; i.alt = ''; chip.append(i); }
    else chip.append(el('att-icon', '📄', 'span'));
    chip.append(el('att-name', f.name, 'span'), btn('att-x', '×', () => { attachments.splice(k, 1); renderAttachments(); }, 'Remove ' + f.name));
    box.append(chip);
  });
  updateImageHint();
}
function toBase64(buf) {
  const bytes = new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
async function attachFiles(fileList) {
  for (const file of [...fileList].slice(0, 10)) {
    if (file.size > 20 * 1024 * 1024) { flash(file.name + ' is over 20 MB, which is too big to attach.'); continue; }
    try {
      const name = file.name || (file.type.startsWith('image/') ? 'pasted picture.' + (file.type.split('/')[1] || 'png').replace('jpeg', 'jpg') : 'pasted file');
      addAttachment(await bridge.saveAttachment(name, toBase64(await file.arrayBuffer())));
    } catch { flash('That file couldn\'t be attached.'); }
  }
}
let flashTimer = null;
function flash(text) {
  const f = $('flash');
  f.textContent = text; f.hidden = false;
  clearTimeout(flashTimer);
  flashTimer = setTimeout(() => { f.hidden = true; }, 5000);
}
function updateImageHint() {
  $('imgMode').classList.toggle('on', imageMode);
  $('imgMode').setAttribute('aria-pressed', imageMode ? 'true' : 'false');
  const pics = attachments.some((a) => a.image);
  $('input').placeholder = imageMode ? (pics ? 'Say how to change the picture' : 'Describe the picture you want') : 'Ask anything, or describe what to build';
}

// ---------- lists and layout ----------
function retry(mode) {
  const c = chat();
  if (!c || running.has(c.id) || c.messages.length < 2) return;
  const reply = c.messages[c.messages.length - 1], ask = c.messages[c.messages.length - 2];
  if (reply.role !== 'assistant' || ask.role !== 'user') return;
  c.messages.splice(-2, 2);
  $('input').value = ask.text;
  attachments = (ask.files || []).filter((f) => f.path);
  renderAttachments();
  send(mode || ask.mode || null);
}

function renderMessages() {
  const box = $('messages');
  box.textContent = '';
  const c = chat();
  if (!c || !c.messages.length) {
    const empty = el('empty');
    const h = new Date().getHours();
    const part = h < 5 ? 'Up late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
    const who = window.Jarvis && Jarvis.cfg && Jarvis.cfg.name ? ', ' + Jarvis.cfg.name : '';
    const status = el('status-line');
    status.append(el('dot', null, 'span'), el('', 'ready', 'span'), el('sep', '·', 'span'), el('', base(c ? c.folder : home) || (c ? c.folder : home), 'span'));
    empty.append(status, el('', part + who + '. What are we building?', 'h2'), el('', 'Games, websites, pictures and code. Chats stay on this device.', 'p'));
    const chips = el('chips');
    for (const [name, s] of starters) { const b = btn('chip', null, () => { $('input').value = s; send(); }); b.append(icon(name), el('chip-text', s, 'span'), icon('chevron', 'chip-go')); chips.append(b); }
    empty.append(chips);
    box.append(empty);
    return;
  }
  c.messages.forEach((m, i, all) => box.append(messageEl(m, i, all)));
  box.scrollTop = box.scrollHeight;
}

function renderList() {
  const nav = $('chats');
  nav.textContent = '';
  const q = query.trim().toLowerCase();
  const list = state.chats.filter((c) => !q || c.title.toLowerCase().includes(q) || c.messages.some((m) => (m.text || '').toLowerCase().includes(q)));
  if (!list.length) nav.append(el('none', q ? 'No chats match.' : 'No chats yet.'));
  for (const c of list) {
    const item = el('chat-item' + (c.id === state.current ? ' active' : '') + (running.has(c.id) ? ' busy' : ''));
    const open = btn('chat-open', c.title, () => { if (state.current !== c.id) { closePreview(); clearAttachments(); } state.current = c.id; save(); render(); });
    open.title = c.folder;
    const del = btn('del', null, () => deleteChat(c.id), 'Delete chat ' + c.title);
    del.append(icon('x'));
    item.append(open, del);
    nav.append(item);
  }
}

function renderModels() {
  const sel = $('model');
  const keep = state.model;
  sel.textContent = '';
  const add = (value, text, parent) => { const o = document.createElement('option'); o.value = value; o.textContent = text; (parent || sel).append(o); };
  add('smart', 'Smart pick (best model per task)');
  add('', 'FreeLLMAPI Auto');
  const acc = window.accounts || {};
  if (acc.plan || acc.key || keep === 'claude-plan' || keep === 'claude-key') {
    const g = document.createElement('optgroup');
    g.label = 'Your own Claude account';
    if (acc.plan || keep === 'claude-plan') add('claude-plan', 'Claude (my Claude plan)', g);
    if (acc.key || keep === 'claude-key') add('claude-key', 'Claude (my API key)', g);
    sel.append(g);
  }
  const locals = window.localModels || [];
  if (locals.length || /^local:/.test(keep || '')) {
    const g = document.createElement('optgroup');
    g.label = 'On this computer (free, no key)';
    for (const n of locals) add('local:' + n, n.replace(/^assili-/, '') + ' (on this computer)', g);
    if (/^local:/.test(keep || '') && !locals.includes(keep.slice(6))) add(keep, keep.slice(6).replace(/^assili-/, '') + ' (not found right now)', g);
    sel.append(g);
  }
  const ready = modelList.filter((m) => m.ready);
  if (ready.length) {
    const g = document.createElement('optgroup');
    g.label = 'Always use one model';
    for (const m of ready) add(m.id, m.name && m.name !== m.id ? `${m.name} (${m.id})` : m.id, g);
    sel.append(g);
  }
  if (keep && !['smart', 'claude-plan', 'claude-key'].includes(keep) && !/^local:/.test(keep) && !ready.some((m) => m.id === keep)) add(keep, keep + ' (not listed right now)');
  sel.value = keep;
}

function render() {
  const c = chat();
  $('title').textContent = c ? c.title : 'New chat';
  const folder = c ? c.folder : home;
  $('folderName').textContent = base(folder) || folder;
  $('folder').title = 'Working folder: ' + folder + '\nClick to change · Right-click to open it';
  $('edits').checked = !!state.allowEdits;
  const busy = c && running.has(c.id);
  if ($('send').dataset.state !== (busy ? 'stop' : 'send')) { $('send').dataset.state = busy ? 'stop' : 'send'; $('send').replaceChildren(icon(busy ? 'stop' : 'up')); }
  $('send').classList.toggle('stop', !!busy);
  $('send').setAttribute('aria-label', busy ? 'Stop' : 'Send');
  renderList();
  renderMessages();
}

function paintAll() { const box = $('messages'); const top = box.scrollTop; renderMessages(); box.scrollTop = top; }

function paintLast() {
  if (paintQueued) return;
  paintQueued = true;
  requestAnimationFrame(() => {
    paintQueued = false;
    const c = chat();
    const box = $('messages');
    if (!c || !c.messages.length || !box.lastElementChild || box.querySelector('.empty')) { render(); return; }
    const near = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
    const i = c.messages.length - 1;
    box.lastElementChild.replaceWith(messageEl(c.messages[i], i, c.messages));
    if (near) box.scrollTop = box.scrollHeight;
  });
}

// ---------- sending ----------
function send(forceMode) {
  if (window.stopSpeaking) window.stopSpeaking();
  const c = chat() || newChat();
  if (running.has(c.id)) {
    const last = c.messages[c.messages.length - 1];
    if (last) last.stopped = true;
    bridge.stop(c.id);
    return;
  }
  const input = $('input');
  const prompt = input.value.trim();
  if (!prompt) {
    if (attachments.length) flash('Say what you want done with the attached file.');
    return;
  }
  const mode = forceMode === 'chat' || forceMode === 'image' ? forceMode : imageMode ? 'image' : null;
  const files = attachments.slice();
  input.value = '';
  imageMode = false;
  clearAttachments();
  autosize();
  if (!c.messages.length && c.title === 'New chat') c.title = prompt.replace(/\s+/g, ' ').slice(0, 40);
  const prev = [...c.messages].reverse().find((m) => m.role === 'assistant' && m.route && m.route.task && m.route.task !== 'image');
  const ask = { role: 'user', text: prompt };
  if (files.length) ask.files = files;
  if (mode) ask.mode = mode;
  c.messages.push(ask);
  const reply = { role: 'assistant', text: '', parts: [], pending: true };
  if (mode === 'chat') reply.forced = true;
  c.messages.push(reply);
  running.add(c.id);
  save(); render();
  bridge.send({ chatId: c.id, prompt, folder: c.folder, sessionId: c.sessionId, allowEdits: !!state.allowEdits, model: state.model,
    prevTask: prev ? prev.route.task : null, attachments: files.map((f) => f.path), mode: mode || 'auto' });
}

bridge.onEvent((chatId, ev) => {
  const c = byId(chatId);
  if (!c) return;
  const m = c.messages[c.messages.length - 1];
  if (!m || m.role !== 'assistant') return;
  const r = Lib.applyEvent(m, ev);
  if (r.reset) c.sessionId = r.sessionId || null;
  else if (r.sessionId && r.sessionId !== c.sessionId) { c.sessionId = r.sessionId; save(); }
  if (chatId === state.current) paintLast();
});

bridge.onDone((chatId, code, err) => {
  running.delete(chatId);
  const c = byId(chatId);
  if (c) {
    const m = c.messages[c.messages.length - 1];
    if (m && m.role === 'assistant') {
      delete m.pending;
      if (code === null) m.stopped = true;
      if (!m.text && !m.error && !m.stopped && !(m.parts || []).length) {
        const clean = String(err || '').split('\n').filter((l) => !l.includes('unrecognized_model')).join('\n').trim();
        m.error = clean || 'No reply came back. Is FreeLLMAPI running?';
      }
    }
    save();
  }
  render();
  if (c && chatId === state.current && code === 0 && window.speakReply) {
    const last = c.messages[c.messages.length - 1];
    if (last && last.role === 'assistant' && last.text && !last.error) window.speakReply(last.text);
  }
  if (c && chatId === state.current && code !== null) {
    const rows = $('messages').querySelectorAll('.row.assistant');
    const lastRow = rows[rows.length - 1];
    const auto = lastRow && [...lastRow.querySelectorAll('.artifact.web, .prev')].pop();
    if (auto) auto.click(); // show the newest page or picture right away
  }
});

// ---------- controls ----------
function autosize() {
  const t = $('input');
  t.style.height = 'auto';
  t.style.height = Math.min(t.scrollHeight, 220) + 'px';
}
$('input').addEventListener('input', autosize);
$('input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); send(); }
});
$('send').addEventListener('click', send);
$('new').addEventListener('click', () => newChat());
document.addEventListener('keydown', (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') { e.preventDefault(); newChat(); } });
$('edits').addEventListener('change', (e) => { state.allowEdits = e.target.checked; save(); });
$('model').addEventListener('change', (e) => { state.model = e.target.value; save(); });
$('model').addEventListener('focus', () => refreshModels(false));
$('search').addEventListener('input', (e) => { query = e.target.value; renderList(); });
$('export').addEventListener('click', () => { const c = chat(); if (c) bridge.exportChat(c.title, Lib.toMarkdown(c)); });
$('themeBtn').addEventListener('click', () => {
  const keys = Object.keys(themes);
  setTheme(keys[(keys.indexOf(state.theme) + 1) % keys.length]);
  save();
});
function setTheme(t) {
  if (t === 'dark') t = 'terminal'; // the old Dark theme became Terminal
  state.theme = themes[t] ? t : 'terminal';
  bridge.theme(state.theme);
  document.documentElement.dataset.theme = state.theme;
  $('theme').textContent = themes[state.theme];
  $('themeBtn').title = 'Theme: ' + themes[state.theme] + ' (click to change)';
}
$('folder').addEventListener('click', async () => {
  const c = chat();
  const p = await bridge.pickFolder(c ? c.folder : home);
  if (!p) return;
  if (c && c.messages.length) newChat(p); // --resume only works from the folder a chat started in
  else if (c) { c.folder = p; save(); render(); }
  else newChat(p);
});
$('folder').addEventListener('contextmenu', (e) => { e.preventDefault(); const c = chat(); bridge.openFolder(c ? c.folder : home); });
$('title').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); }
  if (e.key === 'Escape') { const c = chat(); e.target.textContent = c ? c.title : 'New chat'; e.target.blur(); }
});
$('title').addEventListener('blur', (e) => {
  const c = chat();
  const t = e.target.textContent.replace(/\s+/g, ' ').trim().slice(0, 120);
  if (c && t) { c.title = t; save(); renderList(); } else e.target.textContent = c ? c.title : 'New chat';
});
$('pvClose').addEventListener('click', closePreview);
$('pvOpen').addEventListener('click', () => { if (pv.file) bridge.openFile(pv.file); else if (pv.block) bridge.openBlockInBrowser(pv.block); });
$('pvReload').addEventListener('click', reloadPreview);
$('pvPop').addEventListener('click', () => { if (pv.url) bridge.popOut(pv.url, pv.title); });
$('pvSave').addEventListener('click', () => { if (pv.block) bridge.saveBlock(pv.block, chat() ? chat().title : 'page'); });
$('attach').addEventListener('click', async () => { for (const f of await bridge.pickAttachments()) addAttachment(f); $('input').focus(); });
$('imgMode').addEventListener('click', () => { imageMode = !imageMode; updateImageHint(); $('input').focus(); });
$('input').addEventListener('paste', (e) => {
  const files = e.clipboardData && e.clipboardData.files;
  if (files && files.length) { e.preventDefault(); attachFiles(files); }
});
document.addEventListener('dragover', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) { e.preventDefault(); document.body.classList.add('dropping'); } });
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('dropping'); });
document.addEventListener('drop', (e) => {
  e.preventDefault();
  document.body.classList.remove('dropping');
  if (e.dataTransfer && e.dataTransfer.files.length) attachFiles(e.dataTransfer.files);
});
document.querySelectorAll('[data-win]').forEach((b) => b.addEventListener('click', () => bridge.win(b.dataset.win)));

async function refreshModels(force) {
  try {
    const r = await bridge.models(force);
    if (r && r.ok) { modelList = r.models; renderModels(); }
  } catch {}
}

// ---------- start ----------
(async function start() {
  home = await bridge.home();
  const saved = await bridge.load();
  if (saved && Array.isArray(saved.chats)) {
    state.chats = saved.chats.filter((c) => c && c.id && Array.isArray(c.messages));
    for (const c of state.chats) {
      c.title = c.title || 'Chat';
      c.folder = c.folder || home;
      for (const m of c.messages) { if (m.pending) { delete m.pending; if (!m.text && !m.error) m.stopped = true; } }
    }
    state.current = saved.current;
    state.allowEdits = !!saved.allowEdits;
    state.theme = saved.theme || 'terminal';
    state.model = typeof saved.model === 'string' ? saved.model : 'smart';
    // Chats from before Smart pick used FreeLLMAPI Auto; switch them over once.
    if (saved.modelV !== 2 && state.model === '') state.model = 'smart';
    state.pvWidth = Number(saved.pvWidth) > 0 ? Number(saved.pvWidth) : 0;
  }
  state.modelV = 2;
  if (!byId(state.current)) state.current = state.chats[0] ? state.chats[0].id : null;
  if (!state.current) newChat(home);
  setTheme(state.theme);
  renderModels();
  render();
  autosize();
  $('input').focus();
  document.body.dataset.ready = '1';
  refreshModels(false);
})();
