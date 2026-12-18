// Assili AI for phones and browsers.
// Everything stays in this browser: chats and keys live in localStorage, and
// each key is only ever sent to its own company's API.

const $ = (s) => document.querySelector(s);
const PREFIX = 'assili.';
const store = {
  get(k, d) { try { const v = localStorage.getItem(PREFIX + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem(PREFIX + k, JSON.stringify(v)); return true; } catch { return false; } },
};

// ---------- settings ----------
const PLUGINS = [
  { id: 'careful', name: 'Careful Coder', desc: 'Plans first, then checks the code for bugs before answering.', on: true,
    prompt: 'CAREFUL CODER: for anything longer than a few lines, think through the plan, write the code, then re-read it for bugs, edge cases and errors before answering.' },
  { id: 'games', name: 'Game Studio', desc: 'Complete games with levels, scores, sound and touch controls.', on: true,
    prompt: 'GAME STUDIO: plan the game loop, entities and states first. Add rising difficulty, a HUD, a start screen, game over with restart, a best score in localStorage, Web Audio sound effects, particles, and big on-screen touch controls that work on a phone as well as keyboard controls.' },
  { id: 'websites', name: 'Website Pro', desc: 'Polished, fast pages that look good on phones.', on: true,
    prompt: 'WEBSITE PRO: semantic HTML, a title and meta description, an inline SVG favicon, real specific copy, a clear hero with a call to action, good contrast, visible focus states, smooth tasteful animations, and a layout designed phone first.' },
  { id: 'simple', name: 'Explain Simply', desc: 'Plain words for people new to coding.', on: false,
    prompt: 'EXPLAIN SIMPLY: the user is new to coding. Use plain everyday words, define technical terms the first time, and after code say in two or three sentences what it does and how to use it.' },
  { id: 'tests', name: 'Test Writer', desc: 'Adds tests when it writes functions.', on: false,
    prompt: 'TEST WRITER: when you write a function, also write a small self-checking test for it covering normal cases, edge cases and errors.' },
];

const DEFAULTS = {
  theme: 'terminal', name: '', voice: false, greet: true, pick: 'auto', image: 'free',
  keys: { anthropic: '', openai: '', openrouter: '' },
  plugins: Object.fromEntries(PLUGINS.map((p) => [p.id, p.on])),
  phoneReady: false,
};
const S = Object.assign({}, DEFAULTS, store.get('settings', {}));
if (!['terminal', 'hacker', 'light'].includes(S.theme)) S.theme = 'terminal';
const icon = (name, label) => { const i = document.createElement('span'); i.className = `ic i-${name}`; if (label) i.setAttribute('aria-hidden', 'true'); return i; };
S.keys = Object.assign({}, DEFAULTS.keys, S.keys || {});
S.plugins = Object.assign({}, DEFAULTS.plugins, S.plugins || {});
const saveSettings = () => store.set('settings', S);

// ---------- chats ----------
let chats = store.get('chats', []);
let current = null;
function saveChats() {
  if (store.set('chats', chats)) return;
  // Out of room: drop pictures stored as data, then the oldest chats.
  for (const c of chats) for (const m of c.messages) if (m.image && m.image.startsWith('data:')) { m.image = ''; m.content = (m.content || '') + '\n\n(Picture removed to save space.)'; }
  while (!store.set('chats', chats) && chats.length > 1) chats.pop();
}
function newChat() {
  current = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), title: 'New chat', messages: [], updated: Date.now() };
  render();
}
function openChat(id) { current = chats.find((c) => c.id === id) || null; if (!current) newChat(); render(); closeDrawer(); }
function commitChat() {
  current.updated = Date.now();
  if (!chats.includes(current)) chats.unshift(current);
  chats.sort((a, b) => b.updated - a.updated);
  saveChats();
}

// ---------- text helpers ----------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function stripThink(t) { return t.replace(/<think>[\s\S]*?<\/think>\s*/g, '').replace(/<think>[\s\S]*$/, ''); }

function inline(s) {
  let h = esc(s);
  const codes = [];
  h = h.replace(/`([^`\n]+)`/g, (_, c) => { codes.push(c); return `\u0000${codes.length - 1}\u0000`; });
  h = h.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, t, u) => `<a href="${u}" target="_blank" rel="noopener noreferrer">${t}</a>`);
  h = h.replace(/\*\*([^*\n]+)\*\*/g, '<b>$1</b>').replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, '$1<i>$2</i>');
  return h.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[i]}</code>`);
}
function blockText(t) {
  const out = []; let list = null;
  const flush = () => { if (list) { out.push(`<${list.tag}>${list.items.map((i) => `<li>${inline(i)}</li>`).join('')}</${list.tag}>`); list = null; } };
  let para = [];
  const flushPara = () => { if (para.length) { out.push(`<p>${para.map(inline).join('<br>')}</p>`); para = []; } };
  for (const line of t.split('\n')) {
    let m;
    if (!line.trim()) { flushPara(); flush(); continue; }
    if ((m = line.match(/^(#{1,4})\s+(.*)/))) { flushPara(); flush(); out.push(`<h${m[1].length + 1}>${inline(m[2])}</h${m[1].length + 1}>`); continue; }
    if ((m = line.match(/^\s*[-*•]\s+(.*)/))) { flushPara(); if (!list || list.tag !== 'ul') { flush(); list = { tag: 'ul', items: [] }; } list.items.push(m[1]); continue; }
    if ((m = line.match(/^\s*\d+[.)]\s+(.*)/))) { flushPara(); if (!list || list.tag !== 'ol') { flush(); list = { tag: 'ol', items: [] }; } list.items.push(m[1]); continue; }
    flush(); para.push(line);
  }
  flushPara(); flush();
  return out.join('');
}
const RUNNABLE = /^(html|htm|svg|xml|javascript|js)$/i;
function md(text) {
  const t = stripThink(text || '');
  const parts = t.split(/^```/m);
  let html = '';
  parts.forEach((p, i) => {
    if (i % 2 === 0) { html += blockText(p); return; }
    const nl = p.indexOf('\n');
    const lang = (nl === -1 ? p : p.slice(0, nl)).trim().split(/\s/)[0] || '';
    const code = nl === -1 ? '' : p.slice(nl + 1).replace(/\n$/, '');
    const looksHtml = /^\s*(<!doctype|<html|<svg)/i.test(code);
    const run = RUNNABLE.test(lang) || looksHtml;
    html += `<div class="codebox"><div class="code-bar"><span>${esc(lang || 'code')}</span>` +
      `<button type="button" data-act="copy">Copy</button>${run ? '<button type="button" class="run" data-act="run">Run</button>' : ''}</div>` +
      `<pre><code data-lang="${esc(lang)}">${esc(code)}</code></pre></div>`;
  });
  return html;
}

// ---------- system prompt ----------
function systemPrompt(small) {
  const base = [
    'You are Assili AI, a friendly expert assistant used on a phone or in a browser.',
    S.name ? `The user's name is ${S.name}.` : '',
    'Answer clearly and get to the point.',
    'WEB PAGES, APPS AND GAMES: reply with one complete self-contained HTML document in a single ```html code block with all CSS and JS inline. The user taps Run to try it right away on their phone, so make it responsive, touch friendly, and free of errors. Load libraries only from cdn.jsdelivr.net or unpkg.com. Never leave placeholders or TODOs. Always give the whole file.',
    'Pictures are made by the app itself when the user taps the picture button or asks to draw something.',
  ];
  if (!small) {
    base.push('Design like a top studio: clear hierarchy, a deliberate colour palette, strong typography, generous spacing, rounded corners, smooth hover and entrance animations. Draw icons with inline SVG. Forms and buttons should work and give feedback.');
    base.push('Before answering, check the code in your head for typos, undefined names, missing tags and anything that would throw in the console.');
    for (const p of PLUGINS) if (S.plugins[p.id]) base.push(p.prompt);
  }
  return base.filter(Boolean).join('\n');
}

// ---------- task sorting and model picking ----------
const CODE_RX = /\b(code|coding|html|css|javascript|js|python|java|c\+\+|typescript|react|function|bug|error|fix|script|website|web ?site|web ?page|landing page|app|game|api|sql|regex|program|compile|debug|component|loop|array|class)\b/i;
function kind(text) {
  if (CODE_RX.test(text) || /```/.test(text)) return 'code';
  if (text.length < 80) return 'quick';
  return 'general';
}
const PIC_RX = /^\s*(draw|paint|sketch|illustrate)\b|\b(make|create|generate|show|give)\s+(me\s+)?(a|an|some)?\s*(picture|image|photo|drawing|painting|logo|wallpaper|illustration|poster|artwork|portrait)\b|\b(picture|image|photo|drawing|wallpaper) of\b/i;
const wantsPicture = (t) => PIC_RX.test(t) && !/\b(html|website|web ?page|code|svg)\b/i.test(t);

const modelCache = store.get('models', {});
async function listModels(p) {
  const hit = modelCache[p];
  if (hit && Date.now() - hit.t < 12 * 3600e3) return hit.list;
  let list = [];
  try {
    if (p === 'anthropic') {
      const r = await fetch('https://api.anthropic.com/v1/models?limit=100', { headers: anthropicHeaders() });
      if (r.ok) list = (await r.json()).data.map((m) => ({ id: m.id, t: Date.parse(m.created_at) || 0 }));
    } else if (p === 'openai') {
      const r = await fetch('https://api.openai.com/v1/models', { headers: { Authorization: `Bearer ${S.keys.openai}` } });
      if (r.ok) list = (await r.json()).data.map((m) => ({ id: m.id, t: m.created || 0 }));
    } else if (p === 'openrouter') {
      const r = await fetch('https://openrouter.ai/api/v1/models');
      if (r.ok) list = (await r.json()).data.filter((m) => /:free$/.test(m.id)).map((m) => ({ id: m.id, t: m.created || 0, ctx: m.context_length || 0 }));
    } else if (p === 'free') {
      const r = await fetch('https://text.pollinations.ai/models');
      if (r.ok) { const j = await r.json(); list = (Array.isArray(j) ? j : j.data || []).map((m) => ({ id: typeof m === 'string' ? m : (m.name || m.id), t: 0 })).filter((m) => m.id); }
    }
  } catch { /* fall back to the defaults below */ }
  if (list.length) { modelCache[p] = { t: Date.now(), list }; store.set('models', modelCache); }
  return list;
}
const newest = (list) => [...list].sort((a, b) => b.t - a.t)[0];
async function pickModel(p, k) {
  const list = await listModels(p);
  if (p === 'anthropic') {
    const fam = k === 'quick' ? /haiku/ : /sonnet/;
    return (newest(list.filter((m) => fam.test(m.id))) || newest(list.filter((m) => /sonnet|opus/.test(m.id))) || { id: 'claude-sonnet-5-5' }).id;
  }
  if (p === 'openai') {
    const chat = list.filter((m) => /^(gpt-|o\d)/.test(m.id) && !/audio|realtime|tts|transcribe|image|search|embed|instruct|codex|vision|preview|-\d{4}-\d{2}-\d{2}$/.test(m.id));
    const small = chat.filter((m) => /mini|nano/.test(m.id));
    const big = chat.filter((m) => !/mini|nano/.test(m.id) && /^gpt-/.test(m.id));
    return (newest(k === 'quick' ? small : big) || newest(chat) || { id: 'gpt-4.1' }).id;
  }
  if (p === 'openrouter') {
    const prefer = k === 'code' ? [/coder/, /qwen3/, /deepseek/, /kimi|glm/, /llama/] : [/deepseek/, /qwen3/, /llama/, /gemma/, /mistral/];
    for (const rx of prefer) { const m = newest(list.filter((x) => rx.test(x.id))); if (m) return m.id; }
    return (newest(list) || { id: 'deepseek/deepseek-chat-v3-0324:free' }).id;
  }
  if (p === 'free') return (list[0] && list[0].id) || 'openai';
  return phoneModelId();
}
const NAMES = { anthropic: 'Claude', openai: 'GPT', openrouter: 'OpenRouter free', free: 'Free AI', phone: 'On this phone' };
function available(p) {
  if (p === 'anthropic' || p === 'openai' || p === 'openrouter') return !!S.keys[p];
  if (p === 'phone') return S.phoneReady && !!navigator.gpu;
  return true;
}
function order(k) {
  if (S.pick !== 'auto') return [S.pick];
  const all = k === 'quick' ? ['anthropic', 'openai', 'openrouter', 'free', 'phone'] : ['anthropic', 'openai', 'openrouter', 'free', 'phone'];
  return all.filter(available);
}

// ---------- streaming helpers ----------
async function* sse(res, signal) {
  const reader = res.body.getReader(); const dec = new TextDecoder(); let buf = '';
  while (true) {
    if (signal.aborted) { reader.cancel().catch(() => {}); return; }
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return;
      try { yield JSON.parse(data); } catch { /* skip keep-alives */ }
    }
  }
}
class ApiError extends Error { constructor(msg, status, retry) { super(msg); this.status = status; this.retry = retry; } }
async function failure(res, who) {
  let detail = '';
  try { const j = await res.json(); detail = (j.error && (j.error.message || j.error)) || j.message || ''; } catch { /* plain text */ }
  const retry = Number(res.headers.get('retry-after')) || 0;
  if (res.status === 401 || res.status === 403) return new ApiError(`${who} turned down the key. Check it in Settings.`, res.status);
  if (res.status === 402 || res.status === 429) return new ApiError(`${who} is at its limit for now${retry ? `, try again in ${retry} seconds` : ''}.`, res.status, retry);
  return new ApiError(`${who} had a problem (${res.status}${detail ? `: ${String(detail).slice(0, 140)}` : ''}).`, res.status);
}
function anthropicHeaders() {
  return { 'x-api-key': S.keys.anthropic, 'anthropic-version': '2023-06-01', 'anthropic-dangerous-direct-browser-access': 'true', 'content-type': 'application/json' };
}
function trimHistory(msgs, maxChars) {
  const out = []; let n = 0;
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i]; const c = m.content || '';
    if (n + c.length > maxChars && out.length) break;
    out.unshift({ role: m.role, content: c.length > maxChars ? c.slice(-maxChars) : c }); n += c.length;
  }
  while (out.length && out[0].role !== 'user') out.shift();
  return out;
}

// ---------- providers ----------
async function* chatAnthropic(model, msgs, signal) {
  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST', headers: anthropicHeaders(), signal,
    body: JSON.stringify({ model, max_tokens: 8000, system: systemPrompt(false), messages: trimHistory(msgs, 150000), stream: true }),
  });
  if (!res.ok) throw await failure(res, 'Claude');
  for await (const ev of sse(res, signal)) {
    if (ev.type === 'content_block_delta' && ev.delta && ev.delta.type === 'text_delta') yield ev.delta.text;
    if (ev.type === 'error') throw new ApiError(`Claude had a problem: ${ev.error && ev.error.message}`, 500);
  }
}
async function* chatOpenAICompat({ url, key, model, who, small, maxChars, maxTokens, extra }, msgs, signal) {
  const headers = { 'content-type': 'application/json' };
  if (key) headers.Authorization = `Bearer ${key}`;
  if (url.includes('openrouter.ai')) { headers['HTTP-Referer'] = location.origin; headers['X-Title'] = 'Assili AI'; }
  const body = { model, stream: true, messages: [{ role: 'system', content: systemPrompt(small) }, ...trimHistory(msgs, maxChars)], ...(extra || {}) };
  if (maxTokens) body.max_tokens = maxTokens;
  const res = await fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal });
  if (!res.ok) throw await failure(res, who);
  const type = res.headers.get('content-type') || '';
  if (!type.includes('event-stream')) {
    const txt = await res.text();
    try { const j = JSON.parse(txt); yield (j.choices && j.choices[0] && j.choices[0].message && j.choices[0].message.content) || ''; } catch { yield txt; }
    return;
  }
  for await (const ev of sse(res, signal)) {
    if (ev.error) throw new ApiError(`${who} had a problem: ${ev.error.message || ev.error}`, 500);
    const d = ev.choices && ev.choices[0] && ev.choices[0].delta;
    if (d && d.content) yield d.content;
  }
}

// Free AI with no key (Pollinations). It allows one message at a time,
// about every 30 seconds, from each network.
const FREE_GAP = 31000;
function freeWait() { return Math.max(0, store.get('freeLast', 0) + FREE_GAP - Date.now()); }
async function* chatFree(model, msgs, signal, onWait) {
  let wait = freeWait();
  while (wait > 0) {
    if (signal.aborted) return;
    onWait(Math.ceil(wait / 1000));
    await new Promise((r) => setTimeout(r, Math.min(wait, 1000)));
    wait = freeWait();
  }
  onWait(0);
  store.set('freeLast', Date.now());
  try {
    yield* chatOpenAICompat({ url: 'https://text.pollinations.ai/openai', model, who: 'The free AI', small: false, maxChars: 12000, maxTokens: 1500 }, msgs, signal);
  } finally { store.set('freeLast', Date.now()); }
}

// AI that runs on the phone itself (WebLLM, WebGPU).
let engine = null; let enginePromise = null;
function phoneModelId() { return S.phoneF32 ? 'Qwen3-0.6B-q4f32_1-MLC' : 'Qwen3-0.6B-q4f16_1-MLC'; }
async function loadPhone(progress) {
  if (engine) return engine;
  if (enginePromise) return enginePromise;
  if (!navigator.gpu) throw new ApiError("This browser can't run on-phone AI, because it doesn't support WebGPU. Try the newest Chrome on Android or Safari on iPhone.", 0);
  enginePromise = (async () => {
    const adapter = await navigator.gpu.requestAdapter();
    if (!adapter) throw new ApiError("This phone's graphics chip isn't available to the browser, so on-phone AI can't run here.", 0);
    S.phoneF32 = !adapter.features.has('shader-f16'); saveSettings();
    const webllm = await import('https://esm.run/@mlc-ai/web-llm@0.2.89');
    engine = await webllm.CreateMLCEngine(phoneModelId(), { initProgressCallback: (p) => progress && progress(p) });
    S.phoneReady = true; saveSettings();
    return engine;
  })();
  try { return await enginePromise; } catch (e) { enginePromise = null; throw e; }
}
async function* chatPhone(msgs, signal, onStatus) {
  const eng = await loadPhone((p) => onStatus(`Loading on-phone AI: ${Math.round((p.progress || 0) * 100)}%`));
  onStatus('');
  const stream = await eng.chat.completions.create({
    stream: true, max_tokens: 1024, temperature: 0.6,
    messages: [{ role: 'system', content: systemPrompt(true) }, ...trimHistory(msgs, 6000)],
    extra_body: { enable_thinking: false },
  });
  for await (const ch of stream) {
    if (signal.aborted) { eng.interruptGenerate(); return; }
    const d = ch.choices && ch.choices[0] && ch.choices[0].delta;
    if (d && d.content) yield d.content;
  }
}

function runProvider(p, model, msgs, signal, ui) {
  if (p === 'anthropic') return chatAnthropic(model, msgs, signal);
  if (p === 'openai') return chatOpenAICompat({ url: 'https://api.openai.com/v1/chat/completions', key: S.keys.openai, model, who: 'OpenAI' }, msgs, signal);
  if (p === 'openrouter') return chatOpenAICompat({ url: 'https://openrouter.ai/api/v1/chat/completions', key: S.keys.openrouter, model, who: 'OpenRouter', maxChars: 60000 }, msgs, signal);
  if (p === 'free') return chatFree(model, msgs, signal, (s) => ui.status(s ? `The free AI takes one message every 30 seconds. Sending in ${s}s…` : ''));
  return chatPhone(msgs, signal, ui.status);
}

// ---------- pictures ----------
const PIC_GAP = 46000;
async function makePicture(prompt, signal, ui) {
  if (S.image === 'openai' && S.keys.openai) {
    ui.status('Making your picture with OpenAI…');
    const res = await fetch('https://api.openai.com/v1/images/generations', {
      method: 'POST', signal, headers: { 'content-type': 'application/json', Authorization: `Bearer ${S.keys.openai}` },
      body: JSON.stringify({ model: 'gpt-image-1', prompt, size: '1024x1024', n: 1 }),
    });
    if (!res.ok) throw await failure(res, 'OpenAI pictures');
    const j = await res.json();
    const d = j.data && j.data[0];
    if (!d) throw new ApiError('OpenAI sent back no picture.', 500);
    return { src: d.b64_json ? `data:image/png;base64,${d.b64_json}` : d.url, by: 'OpenAI' };
  }
  let wait = Math.max(0, store.get('picLast', 0) + PIC_GAP - Date.now());
  while (wait > 0) {
    if (signal.aborted) throw new DOMException('stopped', 'AbortError');
    ui.status(`The free picture maker takes one picture every 45 seconds. Starting in ${Math.ceil(wait / 1000)}s…`);
    await new Promise((r) => setTimeout(r, Math.min(wait, 1000)));
    wait = Math.max(0, store.get('picLast', 0) + PIC_GAP - Date.now());
  }
  ui.status('Making your picture…');
  store.set('picLast', Date.now());
  const seed = Math.floor(Math.random() * 1e9);
  const src = `https://image.pollinations.ai/prompt/${encodeURIComponent(prompt.slice(0, 900))}?width=768&height=768&seed=${seed}`;
  await new Promise((resolve, reject) => {
    const img = new Image();
    const t = setTimeout(() => reject(new ApiError('The free picture maker took too long. Try again in a minute.', 504)), 120000);
    img.onload = () => { clearTimeout(t); resolve(); };
    img.onerror = () => { clearTimeout(t); reject(new ApiError(`The free picture maker is busy or at its limit. Try again in a minute${S.keys.openai ? ', or switch Pictures to OpenAI in Settings' : ''}.`, 429)); };
    signal.addEventListener('abort', () => { clearTimeout(t); img.src = ''; reject(new DOMException('stopped', 'AbortError')); });
    img.src = src;
  });
  return { src, by: 'Free picture maker' };
}

// ---------- voice ----------
let voice = null; let voiceUnlocked = false;
function pickVoice() {
  const vs = speechSynthesis.getVoices().filter((v) => /^en/i.test(v.lang));
  const male = /daniel|alex|fred|arthur|aaron|ralph|rishi|guy|david|james|male|george|oliver|reed|rocko|eddy|grandpa/i;
  voice = vs.find((v) => male.test(v.name) && /UK|GB/i.test(v.lang + v.name)) || vs.find((v) => male.test(v.name)) || vs[0] || null;
}
if ('speechSynthesis' in window) { pickVoice(); speechSynthesis.onvoiceschanged = pickVoice; }
function unlockVoice() {
  if (voiceUnlocked || !('speechSynthesis' in window)) return;
  voiceUnlocked = true;
  const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u);
}
function speakable(t) {
  return stripThink(t).replace(/```[\s\S]*?(```|$)/g, ' I put the code above. ').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/g, 'a link').replace(/[*_#`>|]/g, '').replace(/\s+/g, ' ').trim().slice(0, 700);
}
function speak(t) {
  if (!('speechSynthesis' in window) || !t) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(speakable(t));
  if (voice) u.voice = voice;
  u.pitch = 0.45; u.rate = 0.95;
  speechSynthesis.speak(u);
}
const stopSpeaking = () => { if ('speechSynthesis' in window) speechSynthesis.cancel(); };
function greeting() {
  const h = new Date().getHours();
  const part = h < 5 ? 'Working late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  return `${part}${S.name ? `, ${S.name}` : ''}. What are we building today?`;
}

// ---------- rendering ----------
const msgBox = $('#messages');
function bubbleFor(m) {
  const row = document.createElement('div');
  row.className = `msg ${m.role === 'user' ? 'user' : 'ai'}`;
  const b = document.createElement('div'); b.className = 'bubble';
  if (m.role === 'user') b.textContent = m.content;
  else {
    const who = document.createElement('div'); who.className = 'who';
    who.innerHTML = `<span>${esc(m.model || 'Assili AI')}</span>`;
    if (m.content) {
      const sp = document.createElement('button'); sp.type = 'button'; sp.append(icon('speaker', true)); sp.title = 'Read out loud'; sp.setAttribute('aria-label', 'Read out loud');
      sp.onclick = () => { unlockVoice(); speak(m.content); }; who.append(sp);
    }
    b.append(who);
    const body = document.createElement('div'); body.className = 'body';
    body.innerHTML = md(m.content);
    if (m.image) {
      const img = document.createElement('img'); img.className = 'pic'; img.alt = m.prompt || 'Picture'; img.src = m.image; img.loading = 'lazy';
      body.prepend(img);
    }
    for (const n of m.notes || []) { const d = document.createElement('div'); d.className = 'note'; d.textContent = n; body.append(d); }
    b.append(body);
  }
  row.append(b);
  return row;
}
function render() {
  msgBox.querySelectorAll('.msg').forEach((n) => n.remove());
  $('#empty').hidden = !!(current && current.messages.length);
  if (current) for (const m of current.messages) msgBox.append(bubbleFor(m));
  msgBox.scrollTop = msgBox.scrollHeight;
  renderChatList();
}
function renderChatList() {
  const ul = $('#chatList'); ul.innerHTML = '';
  for (const c of chats) {
    const li = document.createElement('li'); if (current && c.id === current.id) li.className = 'on';
    const o = document.createElement('button'); o.className = 'open'; o.textContent = c.title; o.onclick = () => openChat(c.id);
    const d = document.createElement('button'); d.className = 'del'; d.append(icon('x', true)); d.setAttribute('aria-label', `Delete ${c.title}`);
    d.onclick = () => { chats = chats.filter((x) => x.id !== c.id); saveChats(); if (current && current.id === c.id) newChat(); else renderChatList(); };
    li.append(o, d); ul.append(li);
  }
}
function setChip(t) { $('#modelName').textContent = t; const sa = $('#statusAi'); if (sa) sa.textContent = S.pick === 'auto' ? 'auto pick' : t; }

// ---------- sending ----------
let busy = null;
const input = $('#input'); const sendBtn = $('#sendBtn'); const picBtn = $('#picBtn');
function setBusy(ctrl) {
  busy = ctrl;
  sendBtn.classList.toggle('stop', !!ctrl); sendBtn.dataset.state = ctrl ? 'stop' : 'send';
  sendBtn.replaceChildren(icon(ctrl ? 'stop' : 'up', true));
  sendBtn.setAttribute('aria-label', ctrl ? 'Stop' : 'Send');
}
async function send(text, opts = {}) {
  text = text.trim(); if (!text || busy) return;
  unlockVoice(); stopSpeaking();
  if (!current) newChat();
  const picture = opts.picture || picBtn.getAttribute('aria-pressed') === 'true' || wantsPicture(text);
  current.messages.push({ role: 'user', content: text });
  if (current.title === 'New chat') current.title = text.slice(0, 48);
  const ai = { role: 'assistant', content: '', model: '', notes: [] };
  current.messages.push(ai);
  commitChat(); render();
  [...msgBox.querySelectorAll('.msg')].slice(-2).forEach((n) => n.classList.add('fresh'));
  input.value = ''; autosize(); picBtn.setAttribute('aria-pressed', 'false');

  const row = msgBox.lastElementChild; const body = row.querySelector('.body'); const whoName = row.querySelector('.who span');
  const statusEl = document.createElement('div'); statusEl.className = 'note'; statusEl.hidden = true; body.after(statusEl);
  const ui = { status: (s) => { statusEl.hidden = !s; statusEl.textContent = s || ''; } };
  const ctrl = new AbortController(); setBusy(ctrl);
  body.classList.add('typing');

  try {
    if (picture) {
      whoName.textContent = 'Making a picture';
      const pic = await makePicture(text.replace(/^\s*(please\s+)?(draw|paint|sketch|make|create|generate)\s+(me\s+)?(a\s+)?(picture|image|photo|drawing)?\s*(of\s+)?/i, '') || text, ctrl.signal, ui);
      ai.image = pic.src; ai.prompt = text; ai.model = pic.by;
      ai.content = 'Here it is. Press and hold the picture to save it.';
    } else {
      const k = kind(text);
      const tries = order(k);
      if (!tries.length) throw new ApiError('No AI is set up. Pick one in Settings.', 0);
      const history = current.messages.slice(0, -1);
      let done = false; let lastErr = null;
      for (const p of tries) {
        if (ctrl.signal.aborted) break;
        if (p === 'phone' && !available('phone') && S.pick !== 'phone') continue;
        let model = '';
        try {
          model = await pickModel(p, k);
          const label = `${NAMES[p]}${p === 'phone' || p === 'free' ? '' : ` · ${model.replace(/:free$/, '')}`}`;
          whoName.textContent = label; setChip(label); ai.model = label;
          let got = false;
          for await (const piece of runProvider(p, model, history, ctrl.signal, ui)) {
            if (!got) { got = true; ui.status(''); }
            ai.content += piece;
            body.innerHTML = md(ai.content);
            if (msgBox.scrollHeight - msgBox.scrollTop - msgBox.clientHeight < 160) msgBox.scrollTop = msgBox.scrollHeight;
          }
          if (!ai.content.trim() && !ctrl.signal.aborted) throw new ApiError(`${NAMES[p]} sent back an empty answer.`, 500);
          done = true; break;
        } catch (e) {
          if (e.name === 'AbortError' || ctrl.signal.aborted) break;
          lastErr = e;
          if (ai.content.trim()) { ai.notes.push(`${NAMES[p]} stopped partway: ${e.message}`); done = true; break; }
          const next = tries[tries.indexOf(p) + 1];
          if (next) ai.notes.push(`${e.message} Switched to ${NAMES[next]}.`);
          ui.status('');
        }
      }
      if (!done && !ctrl.signal.aborted) {
        let tip = '';
        if (!S.keys.openrouter && !S.keys.anthropic && !S.keys.openai) tip = ' For no waiting, add a free OpenRouter key in Settings, or download the on-phone AI.';
        throw new ApiError(`${lastErr ? lastErr.message : 'No AI answered.'}${tip}`, lastErr ? lastErr.status : 0);
      }
    }
  } catch (e) {
    if (!(e.name === 'AbortError' || ctrl.signal.aborted)) ai.notes.push(e.message || String(e));
  } finally {
    if (ctrl.signal.aborted) ai.notes.push('Stopped.');
    ai.content = stripThink(ai.content);
    if (!ai.content && !ai.image && !ai.notes.length) ai.notes.push('No answer came back.');
    body.classList.remove('typing'); setBusy(null);
    commitChat(); render();
    if (S.voice && ai.content && !ctrl.signal.aborted) speak(ai.content);
  }
}

// ---------- preview (Run) ----------
const preview = $('#preview'); const frame = $('#prevFrame');
let previewCode = '';
function wrapForRun(code, lang) {
  if (/^(javascript|js)$/i.test(lang) && !/^\s*</.test(code)) return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="font-family:system-ui;padding:12px"><script>${code.replace(/<\/script/gi, '<\\/script')}<\/script>`;
  if (/^\s*<svg/i.test(code)) return `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><body style="margin:0;display:grid;place-items:center;min-height:100vh;background:#fff">${code}`;
  return code;
}
function runCode(code, lang) {
  previewCode = code;
  $('#prevErr').hidden = true; $('#prevFix').hidden = true;
  preview.hidden = false;
  const html = wrapForRun(code, lang);
  frame.onload = () => frame.contentWindow.postMessage({ assiliRun: html }, '*');
  frame.src = `run.html?${Date.now()}`;
}
window.addEventListener('message', (e) => {
  if (e.source !== frame.contentWindow || !e.data || typeof e.data.assiliError !== 'string') return;
  const el = $('#prevErr'); el.textContent = e.data.assiliError.slice(0, 300); el.hidden = false; $('#prevFix').hidden = false;
});
$('#prevClose').onclick = () => { preview.hidden = true; frame.src = 'about:blank'; };
$('#prevFix').onclick = () => {
  const err = $('#prevErr').textContent;
  preview.hidden = true; frame.src = 'about:blank';
  send(`The preview shows this error: ${err}\nPlease find the cause and give me the whole fixed file.`);
};
msgBox.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-act]'); if (!btn) return;
  const codeEl = btn.closest('.codebox').querySelector('code');
  if (btn.dataset.act === 'copy') {
    try { await navigator.clipboard.writeText(codeEl.textContent); btn.textContent = 'Copied'; } catch { btn.textContent = 'Press and hold to copy'; }
    setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
  } else if (btn.dataset.act === 'run') runCode(codeEl.textContent, codeEl.dataset.lang || '');
});

// ---------- composer ----------
function autosize() { input.style.height = 'auto'; input.style.height = `${Math.min(input.scrollHeight, window.innerHeight * 0.4)}px`; }
input.addEventListener('input', autosize);
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && matchMedia('(pointer: fine)').matches) { e.preventDefault(); $('#composer').requestSubmit(); }
});
$('#composer').addEventListener('submit', (e) => { e.preventDefault(); if (busy) busy.abort(); else send(input.value); });
picBtn.onclick = () => { picBtn.setAttribute('aria-pressed', picBtn.getAttribute('aria-pressed') === 'true' ? 'false' : 'true'); input.focus(); };
document.querySelectorAll('.idea').forEach((b) => { b.onclick = () => send(b.dataset.prompt || b.textContent.trim()); });

// ---------- drawer ----------
const drawer = $('#drawer');
function closeDrawer() { drawer.hidden = true; }
$('#menuBtn').onclick = () => { renderChatList(); drawer.hidden = false; };
$('#closeDrawer').onclick = closeDrawer;
drawer.addEventListener('click', (e) => { if (e.target === drawer) closeDrawer(); });
$('#newBtn').onclick = () => { if (!busy) newChat(); };
$('#newBtn2').onclick = () => { if (!busy) { newChat(); closeDrawer(); } };

// ---------- settings ----------
const dlg = $('#settings');
function applyTheme() { document.documentElement.dataset.theme = S.theme; document.querySelector('meta[name="theme-color"]').content = S.theme === 'light' ? '#f8faf9' : S.theme === 'hacker' ? '#020604' : '#0b0d0c'; }
function fillSettings() {
  $('#sName').value = S.name; $('#sVoice').checked = S.voice; $('#sGreet').checked = S.greet;
  $('#sTheme').value = S.theme; $('#sPick').value = S.pick; $('#sImage').value = S.image;
  $('#kAnthropic').value = S.keys.anthropic; $('#kOpenai').value = S.keys.openai; $('#kOpenrouter').value = S.keys.openrouter;
  const box = $('#plugins'); box.innerHTML = '';
  for (const p of PLUGINS) {
    const l = document.createElement('label'); l.className = 'plug';
    l.innerHTML = `<input type="checkbox" data-plug="${p.id}" ${S.plugins[p.id] ? 'checked' : ''}><span><b>${esc(p.name)}</b><small>${esc(p.desc)}</small></span>`;
    box.append(l);
  }
  $('#phoneBtn').textContent = S.phoneReady ? 'On-phone AI is downloaded ✓' : 'Download on-phone AI';
  if (!navigator.gpu) { $('#phoneBtn').disabled = true; $('#phoneInfo').textContent = "This browser can't run on-phone AI, because it doesn't support WebGPU. The newest Chrome on Android or Safari on iPhone can."; }
}
function readSettings() {
  S.name = $('#sName').value.trim().slice(0, 40); S.voice = $('#sVoice').checked; S.greet = $('#sGreet').checked;
  S.theme = $('#sTheme').value; S.pick = $('#sPick').value; S.image = $('#sImage').value;
  const keysBefore = JSON.stringify(S.keys);
  S.keys.anthropic = $('#kAnthropic').value.trim(); S.keys.openai = $('#kOpenai').value.trim(); S.keys.openrouter = $('#kOpenrouter').value.trim();
  if (JSON.stringify(S.keys) !== keysBefore) { for (const k of Object.keys(modelCache)) delete modelCache[k]; store.set('models', modelCache); }
  document.querySelectorAll('[data-plug]').forEach((c) => { S.plugins[c.dataset.plug] = c.checked; });
  saveSettings(); applyTheme(); setChip(S.pick === 'auto' ? 'Auto' : NAMES[S.pick]);
  $('#hello').textContent = greeting();
}
$('#setBtn').onclick = () => { fillSettings(); dlg.showModal(); };
dlg.addEventListener('change', readSettings);
dlg.addEventListener('close', readSettings);
$('#testVoice').onclick = () => { unlockVoice(); readSettings(); speak(greeting()); };
$('#checkKeys').onclick = async () => {
  readSettings();
  for (const box of document.querySelectorAll('.key')) {
    const p = box.dataset.p; const st = box.querySelector('.kstat');
    if (!S.keys[p]) { st.textContent = ''; continue; }
    st.textContent = 'Checking…';
    delete modelCache[p];
    try {
      let ok = false;
      if (p === 'openrouter') { const r = await fetch('https://openrouter.ai/api/v1/key', { headers: { Authorization: `Bearer ${S.keys.openrouter}` } }); ok = r.ok; }
      else ok = (await listModels(p)).length > 0;
      st.textContent = ok ? 'Works ✓' : "That key didn't work. Check it and try again.";
    } catch { st.textContent = "Couldn't reach the company to check. Try again on a better connection."; }
  }
};
$('#wipe').onclick = () => {
  if (!confirm('Delete every chat saved on this phone? This can’t be undone.')) return;
  chats = []; saveChats(); newChat();
};
$('#phoneBtn').onclick = async () => {
  const prog = $('#phoneProg'); const bar = prog.querySelector('div'); const txt = prog.querySelector('span');
  prog.hidden = false; $('#phoneBtn').disabled = true;
  try {
    await loadPhone((p) => { bar.style.width = `${Math.round((p.progress || 0) * 100)}%`; txt.textContent = (p.text || '').slice(0, 80); });
    bar.style.width = '100%'; txt.textContent = 'Ready. It now works with no internet.';
    $('#phoneBtn').textContent = 'On-phone AI is downloaded ✓';
  } catch (e) {
    txt.textContent = e.message || 'The download stopped. Try again on Wi-Fi.'; $('#phoneBtn').disabled = false;
  }
};

// ---------- install ----------
let installEvt = null;
const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
const ios = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); installEvt = e; $('#installBtn').hidden = false; });
$('#installBtn').onclick = async () => { if (!installEvt) return; installEvt.prompt(); await installEvt.userChoice; installEvt = null; $('#installBtn').hidden = true; };
if (!standalone) {
  const how = ios ? 'On iPhone: tap the Share button in Safari, then Add to Home Screen.' : 'On Android: open the browser menu (⋮), then Add to Home screen or Install app.';
  $('#installHow').textContent = how; const tip = $('#installTip'); tip.textContent = `Tip: ${how}`; tip.hidden = false;
} else $('#installHow').textContent = 'Assili AI is on your home screen ✓';
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

// ---------- start ----------
applyTheme();
setChip(S.pick === 'auto' ? 'Auto' : NAMES[S.pick]);
$('#hello').textContent = greeting();
newChat();
if (chats.length && Date.now() - chats[0].updated < 6 * 3600e3) openChat(chats[0].id);
// On the start screen the big greeting already says hello, so the banner only shows over a reopened chat.
if (S.greet && !$('#empty').hidden) {
  $('#hello').classList.add('sayable'); $('#hello').title = 'Say it out loud'; $('#hello').onclick = () => { unlockVoice(); speak(greeting()); };
} else if (S.greet) {
  const ban = $('#banner');
  ban.innerHTML = `<span class="ic i-mic"></span><span class="ban-text">${esc(greeting())}</span><button type="button" class="icon-btn" id="sayHi" aria-label="Say it out loud"><span class="ic i-speaker"></span></button><button type="button" class="icon-btn" id="byeBan" aria-label="Close"><span class="ic i-x"></span></button>`;
  ban.hidden = false;
  $('#sayHi').onclick = () => { unlockVoice(); speak(greeting()); };
  $('#byeBan').onclick = () => { ban.hidden = true; };
  setTimeout(() => { ban.hidden = true; }, 12000);
}

// Hooks for the automatic checks.
window.__assili = { md, kind, wantsPicture, order, pickModel, send, S, get current() { return current; }, speakable, trimHistory };
