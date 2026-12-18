// ClaudeMac main process: the window, saved chats, the preview panel and
// running Claude Code (which talks to FreeLLMAPI through the user's own settings).
const { app, BrowserWindow, ipcMain, dialog, shell, nativeTheme, protocol, net } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn, execFile } = require('child_process');
const { pathToFileURL } = require('url');
const Router = require('./router');
const { NUDGE, EDITS_ON, EDITS_OFF } = require('./prompts');
const Setup = require('./setup');
const Plugins = require('./plugins');
const Mail = require('./mail');
let hasNode = null; // npx on this computer, for tool plugins
Setup.hasNode().then((v) => { hasNode = v; });

app.setName('Assili AI');
// The same id the installer puts on the Start menu and desktop shortcuts, so Windows
// treats the window and the shortcut as one app and it can be pinned to the taskbar.
if (process.platform === 'win32') app.setAppUserModelId('ai.assili.app');
// Data lives in %APPDATA%\Assili AI (or the Mac and Linux match). The app used to be
// called ClaudeMac: on the first run, copy that folder over so saved chats and settings stay.
{
  const appData = app.getPath('appData');
  const dir = path.join(appData, 'Assili AI');
  const old = path.join(appData, 'ClaudeMac');
  try {
    if (!fs.existsSync(dir) && fs.existsSync(old)) {
      fs.cpSync(old, dir, { recursive: true, filter: (src) => !/[\\/](Cache|Code Cache|GPUCache|Crashpad|blob_storage|Singleton\w*)$/.test(src) });
    }
  } catch (e) { console.error('Could not copy ClaudeMac data:', e.message); }
  app.setPath('userData', dir);
}
if (process.env.CLAUDEMAC_USER_DATA) app.setPath('userData', process.env.CLAUDEMAC_USER_DATA);

protocol.registerSchemesAsPrivileged([
  { scheme: 'preview', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

const IS_WIN = process.platform === 'win32';
const STORE = () => path.join(app.getPath('userData'), 'chats.json');
const DEFAULT_ROUTER = 'http://127.0.0.1:31415';

let win = null;
const runs = new Map(); // chatId -> { child, stopped }
const blocks = new Map(); // id -> { code, kind } for the preview panel (last 30)
const previewRoots = new Set();
const dir = (name) => { const d = path.join(app.getPath('userData'), name); fs.mkdirSync(d, { recursive: true }); return d; };
const IMAGES = () => dir('images');
const ATTACH = () => dir('attachments');
const IMAGE_EXT = /\.(png|jpe?g|webp|gif)$/i;

// ---------- saved chats ----------
function loadStore() {
  try { return JSON.parse(fs.readFileSync(STORE(), 'utf8')); } catch { return null; }
}
function saveStore(data) {
  const file = STORE();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data));
  fs.renameSync(tmp, file); // never leave a half-written file behind
}

// ---------- finding Claude Code and FreeLLMAPI ----------
function claudeBin() { return Setup.findClaudeSync(); }

function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }

// The router address and key come from the same place Claude Code reads them,
// so ClaudeMac never needs its own copy of the key.
function routerConfig() {
  const env = { ...process.env };
  for (const f of ['settings.json', 'settings.local.json']) {
    const s = readJson(path.join(os.homedir(), '.claude', f));
    if (s && s.env && typeof s.env === 'object') {
      for (const k of ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY']) {
        if (!process.env[k] && typeof s.env[k] === 'string') env[k] = s.env[k];
      }
    }
  }
  // ClaudeMac's own setup (config.json) comes first, then Claude Code's settings, then
  // the address FreeLLMAPI was last found at, then its usual address.
  const c = Setup.getConfig();
  const ownKey = Setup.getSecret('routerKey');
  const fromSettings = !!env.ANTHROPIC_BASE_URL;
  let base = (c.routerUrl || env.ANTHROPIC_BASE_URL || c.detectedUrl || DEFAULT_ROUTER).trim().replace(/\/+$/, '').replace(/\/v1$/, '');
  if (!/^https?:\/\//i.test(base)) base = DEFAULT_ROUTER;
  let origin = base;
  try { origin = new URL(base).origin; } catch {}
  const urls = process.env.CLAUDEMAC_MODELS_URL ? [process.env.CLAUDEMAC_MODELS_URL]
    : [...new Set([base + '/v1/models', origin + '/v1/models'])];
  const token = ownKey || env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY || '';
  // Claude Code needs the address and key passed in when they didn't come from its own settings.
  const childEnv = (c.routerUrl || ownKey || !fromSettings) ? { ANTHROPIC_BASE_URL: base, ...(token ? { ANTHROPIC_AUTH_TOKEN: token } : {}) } : {};
  return { base, origin, modelsUrls: urls, token, childEnv };
}

function authHeaders(token, extra) {
  const h = { accept: 'application/json', ...(extra || {}) };
  if (token) { h.authorization = 'Bearer ' + token; h['x-api-key'] = token; }
  return h;
}

let modelCache = { at: 0, list: null, error: '' };
async function listModels(force) {
  const now = Date.now();
  const fresh = modelCache.list ? 60000 : 10000;
  if (!force && now - modelCache.at < fresh) return modelCache;
  const { modelsUrls, token } = routerConfig();
  let error = '';
  for (const url of modelsUrls) {
    try {
      const res = await fetch(url, { headers: authHeaders(token), signal: AbortSignal.timeout(5000) });
      if (!res.ok) throw new Error('The model list answered ' + res.status);
      const body = await res.json();
      const list = Array.isArray(body) ? body : Array.isArray(body.data) ? body.data : [];
      modelCache = { at: now, list: list.filter((m) => m && typeof m.id === 'string'), error: '' };
      return modelCache;
    } catch (err) {
      error = err && err.message ? err.message : String(err);
    }
  }
  modelCache = { at: now, list: null, error };
  return modelCache;
}

// FreeLLMAPI's dashboard knows each model's intelligence and speed rank. It may need a
// dashboard login, so this is a bonus: if it can't be read, the built-in table decides.
let rankCache = { at: 0, ranks: null };
async function loadRanks() {
  if (Date.now() - rankCache.at < 10 * 60000) return rankCache.ranks;
  rankCache.at = Date.now();
  const { origin, token } = routerConfig();
  try {
    const res = await fetch(origin + '/api/models', { headers: authHeaders(token), signal: AbortSignal.timeout(3000) });
    if (res.ok) {
      const body = await res.json();
      const rows = Array.isArray(body) ? body : body && (body.data || body.models);
      const ranks = Router.normalizeRanks(rows);
      rankCache.ranks = Object.keys(ranks).length ? ranks : null;
    }
  } catch {}
  return rankCache.ranks;
}

// ---------- what this computer has learned about each model ----------
const STATS = () => path.join(app.getPath('userData'), 'model-stats.json');
let stats = null;
function getStats() {
  if (!stats) { stats = readJson(STATS()); if (!stats || typeof stats !== 'object' || Array.isArray(stats)) stats = {}; }
  return stats;
}
let statsTimer = null;
function saveStats() {
  clearTimeout(statsTimer);
  statsTimer = setTimeout(() => {
    try { const f = STATS(); fs.writeFileSync(f + '.tmp', JSON.stringify(stats)); fs.renameSync(f + '.tmp', f); } catch {}
  }, 300);
}
function statFor(model, task) {
  const all = getStats();
  const s = (all[model] = all[model] || { ok: 0, fail: 0, up: 0, down: 0, byTask: {} });
  s.byTask = s.byTask || {};
  const t = task ? (s.byTask[task] = s.byTask[task] || { ok: 0, fail: 0, up: 0, down: 0 }) : null;
  return { s, t };
}
function recordRun(model, task, ok, ms) {
  if (!model || Router.isRouterEntry(model) || !Router.validModelId(model)) return;
  const { s, t } = statFor(model, task);
  if (ok) {
    s.ok++; if (t) t.ok++;
    if (ms > 0) s.ms = s.ms ? Math.round(s.ms * 0.7 + ms * 0.3) : ms;
  } else {
    s.fail++; if (t) t.fail++;
    s.lastFail = Date.now();
  }
  saveStats();
}

// ---------- running Claude Code ----------
function killTree(child) {
  if (!child || child.exitCode !== null) return;
  if (IS_WIN) execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], () => {});
  else { try { process.kill(-child.pid, 'SIGTERM'); } catch { try { child.kill('SIGTERM'); } catch {} } }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function buildArgs({ sessionId, allowEdits, model, shellQuote, addDirs, extraPrompt }) {
  const args = ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
    '--permission-mode', allowEdits ? 'acceptEdits' : 'default'];
  if (model) args.push('--model', model);
  if (sessionId && UUID.test(sessionId)) args.push('--resume', sessionId);
  for (const d of addDirs || []) args.push('--add-dir', shellQuote ? `"${d}"` : d);
  const nudge = NUDGE + (allowEdits ? EDITS_ON : EDITS_OFF) + (extraPrompt ? ' ' + extraPrompt : '');
  args.push('--append-system-prompt', shellQuote ? `"${nudge}"` : nudge);
  return args;
}

// One try with one model. Resolves with how it ended.
function attempt(chatId, run, opts) {
  return new Promise((resolve) => {
    const bin = claudeBin();
    const useShell = IS_WIN && bin === 'claude'; // PATH fallback (npm installs a .cmd); args are fixed flags, validated ids and NUDGE
    const plug = Plugins.forRun(Setup.getConfig().plugins, !!hasNode);
    const args = buildArgs({ ...opts, shellQuote: useShell, extraPrompt: plug.prompt });
    if (plug.servers) {
      const f = path.join(app.getPath('userData'), 'plugins-mcp.json');
      fs.writeFileSync(f, JSON.stringify({ mcpServers: plug.servers }));
      args.push('--mcp-config', useShell ? `"${f}"` : f, '--allowedTools', plug.allowedTools.join(','));
    }
    const env = { ...process.env };
    if (opts.local) {
      // Free AI on this computer through Ollama: no key, nothing leaves the computer.
      const f = Setup.localSettingsFile(opts.local);
      args.push('--settings', useShell ? `"${f}"` : f);
      Object.assign(env, { ANTHROPIC_BASE_URL: Setup.OLLAMA, ANTHROPIC_AUTH_TOKEN: 'ollama', ANTHROPIC_API_KEY: '' });
    } else if (opts.direct) {
      // The person's own Claude account: straight to Anthropic, not through FreeLLMAPI.
      const f = Setup.directSettingsFile(opts.direct);
      args.push('--settings', useShell ? `"${f}"` : f);
      for (const k of ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_MODEL']) delete env[k];
      if (opts.direct === 'key') env.ANTHROPIC_API_KEY = Setup.getSecret('anthropicKey');
      else delete env.ANTHROPIC_API_KEY;
    } else Object.assign(env, routerConfig().childEnv);
    // In Smart pick, fail fast so the next model gets a turn instead of waiting on retries.
    if (opts.fastFail && !process.env.CLAUDE_CODE_MAX_RETRIES) env.CLAUDE_CODE_MAX_RETRIES = '1';
    let child;
    try {
      child = spawn(bin, args, { cwd: opts.folder, env, shell: useShell, windowsHide: true, detached: !IS_WIN });
    } catch (err) {
      return resolve({ code: -1, stderr: String(err.message || err), result: null, visible: false });
    }
    run.child = child;
    let buf = '', stderr = '', result = null, visible = false, spawnError = '', firstAt = 0;
    const started = Date.now();
    const send = (ev) => { if (win && !win.isDestroyed()) win.webContents.send('event', chatId, ev); };
    const onLine = (line) => {
      line = line.trim();
      if (!line) return;
      let ev;
      try { ev = JSON.parse(line); } catch { return; }
      if (ev.type === 'stream_event') {
        const e = ev.event || {};
        if (e.type === 'content_block_delta' || (e.type === 'content_block_start' && e.content_block && e.content_block.type === 'tool_use')) visible = true;
      } else if (ev.type === 'assistant' && ev.message && ev.message.model !== '<synthetic>' && (ev.message.content || []).length) visible = true;
      else if (ev.type === 'user') visible = true;
      if (visible && !firstAt) firstAt = Date.now();
      if (ev.type === 'result') {
        result = ev;
        // Hold back an error that the next model may fix; the caller decides.
        if (ev.is_error && opts.canFallBack && !visible && !run.stopped) return;
      }
      send(ev);
    };
    child.stdout.on('data', (d) => {
      buf += d.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1); }
    });
    child.stderr.on('data', (d) => { stderr = (stderr + d.toString('utf8')).slice(-4000); });
    child.on('error', (err) => { spawnError = err.code === 'ENOENT' ? 'ENOENT' : String(err.message || err); });
    child.stdin.on('error', () => {});
    child.stdin.end(opts.prompt);
    child.on('close', (code) => {
      if (buf.trim()) onLine(buf);
      run.child = null;
      if (!spawnError && code !== 0 && /is not recognized as an internal or external command|command not found/i.test(stderr)) spawnError = 'ENOENT';
      resolve({ code: spawnError ? -1 : code, stderr: spawnError || stderr, result, visible, ms: firstAt ? firstAt - started : 0 });
    });
  });
}

// ---------- pictures through FreeLLMAPI's image models ----------
function sniffExt(buf) {
  if (buf.length > 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length > 12 && buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WEBP') return 'webp';
  if (buf.length > 6 && buf.toString('ascii', 0, 3) === 'GIF') return 'gif';
  return null;
}
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif' };

function imageError(status, text, base, editing) {
  let detail = '';
  try { const j = JSON.parse(text); detail = (j.error && (j.error.message || j.error)) || j.message || ''; } catch { detail = text; }
  detail = short(typeof detail === 'string' ? detail : JSON.stringify(detail));
  if (status === 503 || /no image (model|provider)|no usable key/i.test(detail))
    return 'None of your image models can run right now. In FreeLLMAPI, turn on an image model (for example Cloudflare FLUX or AI Horde) and add its key, then try again.' + (detail ? ' FreeLLMAPI said: ' + detail : '');
  if (status === 404 || status === 405)
    return 'This copy of FreeLLMAPI has no image making. Update FreeLLMAPI, then try again.';
  if (status === 401 || status === 403)
    return 'FreeLLMAPI turned down the key in your Claude Code settings, so no picture was made.' + (detail ? ' (' + detail + ')' : '');
  if (status === 400 && editing)
    return 'That picture couldn\'t be used. Pictures to edit must be PNG, JPEG or WebP and under 8 MB, and editing needs Cloudflare FLUX.2 or AI Horde turned on.' + (detail ? ' FreeLLMAPI said: ' + detail : '');
  if (status === 429) return 'The image models are busy or out of free uses for now. Try again in a minute.' + (detail ? ' (' + detail + ')' : '');
  return 'The picture couldn\'t be made' + (status ? ' (FreeLLMAPI answered ' + status + ')' : '') + '.' + (detail ? ' ' + detail : '') + (base ? '' : '');
}

// ---------- picture models: which ones exist, and which are resting after a free limit ----------
let mediaCache = { at: 0, ids: [] };
async function knownImageModels() {
  const ids = [];
  const add = (list) => { for (const id of Router.imageModelIds(list)) if (!ids.includes(id)) ids.push(id); };
  // Models that made a picture before.
  add(Object.keys(imageRecord()));
  // FreeLLMAPI's model list, when it includes picture models.
  try { const { list } = await listModels(false); if (list) add(list); } catch {}
  // The dashboard's media list, when this copy of FreeLLMAPI has one (checked at most every 10 minutes).
  if (Date.now() - mediaCache.at > 10 * 60000) {
    mediaCache = { at: Date.now(), ids: [] };
    const { origin, token } = routerConfig();
    for (const p of ['/api/media/models?modality=image', '/api/media/models', '/api/media']) {
      try {
        const res = await fetch(origin + p, { headers: authHeaders(token), signal: AbortSignal.timeout(3000) });
        if (!res.ok) continue;
        const body = await res.json();
        const rows = Array.isArray(body) ? body : body && (body.data || body.models || body.image || body.images);
        const found = Router.imageModelIds(rows);
        if (found.length) { mediaCache.ids = found; break; }
      } catch {}
    }
  }
  add(mediaCache.ids);
  return ids;
}
function imageRecord() {
  const all = getStats();
  const r = all.__images;
  if (!r || typeof r !== 'object' || Array.isArray(r)) all.__images = {};
  return all.__images;
}
function noteImage(model, ok, limited) {
  if (!model || !Router.validModelId(model) || Router.isRouterEntry(model)) return;
  const r = imageRecord();
  const s = (r[model] = r[model] || { ok: 0, fail: 0 });
  if (ok) { s.ok++; s.lastOk = Date.now(); delete s.until; }
  else { s.fail++; if (limited) s.until = Date.now() + 30 * 60000; }
  saveStats();
}
function routedId(res, j) {
  // The id to pin next time: the response's own model field, else the router's header.
  const m = j && typeof j.model === 'string' && j.model ? j.model : '';
  if (m) return m;
  const h = res && res.headers.get('x-routed-via') || '';
  return h;
}
function niceList(names) {
  const n = names.map((x) => String(x).split('/').pop());
  return n.length <= 1 ? n.join('') : n.slice(0, -1).join(', ') + ' and ' + n[n.length - 1];
}

// One request to /v1/images/generations.
async function imageRequest(run, base, token, body, deadline) {
  const ctrl = new AbortController();
  run.abort = () => ctrl.abort();
  const wait = Math.max(1000, Math.min(180000, deadline - Date.now()));
  const timer = setTimeout(() => ctrl.abort(), wait);
  try {
    let res;
    try {
      res = await fetch(base + '/v1/images/generations', {
        method: 'POST', headers: authHeaders(token, { 'content-type': 'application/json' }), body: JSON.stringify(body), signal: ctrl.signal,
      });
    } catch (err) {
      if (run.stopped) return { stopped: true };
      if (err && err.name === 'AbortError') return { timeout: true };
      return { unreachable: true };
    }
    const text = await res.text();
    if (!res.ok) return { status: res.status, text, res };
    let j;
    try { j = JSON.parse(text); } catch { return { status: 502, text: 'FreeLLMAPI sent back something that isn\'t a picture.', res }; }
    const item = j && Array.isArray(j.data) && j.data[0];
    if (!item) return { status: 502, text: 'FreeLLMAPI answered, but with no picture in it.', res };
    let bytes = null;
    if (typeof item.b64_json === 'string' && item.b64_json) bytes = Buffer.from(item.b64_json, 'base64');
    else if (typeof item.url === 'string' && /^data:image\/[\w.+-]+;base64,/i.test(item.url)) bytes = Buffer.from(item.url.split(',')[1], 'base64');
    else if (typeof item.url === 'string' && /^https:\/\//i.test(item.url)) {
      const r = await fetch(item.url, { signal: ctrl.signal });
      if (!r.ok) return { status: 502, text: 'The picture was made but couldn\'t be downloaded (' + r.status + ').', res };
      bytes = Buffer.from(await r.arrayBuffer());
    }
    const ext = bytes && sniffExt(bytes);
    if (!ext) return { status: 502, text: 'FreeLLMAPI answered, but what came back isn\'t a picture.', res };
    return { ok: true, bytes, ext, j, res, item };
  } catch (err) {
    if (run.stopped) return { stopped: true };
    if (err && err.name === 'AbortError') return { timeout: true };
    return { status: 502, text: short(err && err.message || err) };
  } finally {
    clearTimeout(timer);
    run.abort = null;
  }
}

// Make a picture. If an image model is at its free limit or busy, switch to the next one by itself.
async function makeImage(run, prompt, editPaths, onSwitch) {
  const { base, token } = routerConfig();
  const body = { model: 'auto', prompt, n: 1, response_format: 'b64_json' };
  const editing = editPaths.length > 0;
  if (editing) {
    const imgs = [];
    for (const p of editPaths.slice(0, 4)) {
      const data = await fs.promises.readFile(p);
      const ext = sniffExt(data);
      if (!ext || ext === 'gif') return { error: 'Only PNG, JPEG or WebP pictures can be edited, and ' + path.basename(p) + ' isn\'t one.' };
      if (data.length > 8 * 1024 * 1024) return { error: path.basename(p) + ' is over 8 MB, which is too big to edit.' };
      imgs.push(`data:${MIME[ext]};base64,${data.toString('base64')}`);
    }
    body.image = imgs.length === 1 ? imgs[0] : imgs;
  }
  const deadline = Date.now() + 5 * 60000;
  const tried = [];          // models that were at a limit or broke
  let firstError = null;     // the first real answer, for the message if nothing works
  let limitedCount = 0;
  let queue = null;          // picture models to switch to, found on the first limit
  let current = 'auto';
  for (let attempt = 0; attempt < 8; attempt++) {
    if (Date.now() > deadline - 2000) break;
    const r = await imageRequest(run, base, token, Object.assign({}, body, { model: current }), deadline);
    if (r.stopped || run.stopped) return { stopped: true };
    if (r.ok) {
      const model = routedId(r.res, r.j) || (current === 'auto' ? '' : current);
      noteImage(model, true);
      const name = `img-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${r.ext}`;
      const file = path.join(IMAGES(), name);
      await fs.promises.writeFile(file, r.bytes);
      return { name, file, model, switched: limitedCount > 0, tried: tried.slice(),
        revised: typeof r.item.revised_prompt === 'string' ? r.item.revised_prompt : '' };
    }
    if (r.unreachable) return { error: 'Couldn\'t reach FreeLLMAPI at ' + base + '. Is it running?' };
    const status = r.timeout ? 504 : r.status;
    const text = r.timeout ? 'took longer than 3 minutes' : r.text;
    const limited = r.timeout || Router.imageLimited(status, text);
    // A model we picked ourselves that can't do this job (for example can't edit) is skipped, not fatal.
    const skip = current !== 'auto' && (status === 400 || status === 404 || status === 422);
    if (!limited && !skip) {
      return { error: firstError || imageError(status, text, base, editing) };
    }
    if (!firstError && !skip) firstError = r.timeout ? 'The image model took longer than 3 minutes.' : imageError(status, text, base, editing);
    if (limited) {
      limitedCount++;
      if (current !== 'auto') { noteImage(current, false, true); tried.push(current); }
      else {
        // The router names the model it tried in its header even on a failure, when it can.
        const via = r.res && r.res.headers.get('x-routed-via');
        if (via) { noteImage(via, false, true); tried.push(via); }
      }
    }
    if (!queue) {
      let ids = await knownImageModels();
      if (editing) ids = ids.filter((id) => /flux-?2|horde/i.test(id));
      queue = Router.imageOrder(ids, imageRecord(), Date.now(), tried);
    } else {
      queue = queue.filter((id) => !tried.includes(id) && id !== current);
    }
    if (current !== 'auto') queue = queue.filter((id) => id !== current);
    const next = queue.shift();
    if (!next) {
      // Nothing else to switch to. If only the router was tried, give it one more go after a short wait.
      if (current === 'auto' && attempt === 0 && status === 429) {
        if (onSwitch) onSwitch('', 'wait');
        await new Promise((ok) => setTimeout(ok, 6000));
        if (run.stopped) return { stopped: true };
        continue;
      }
      break;
    }
    current = next;
    if (onSwitch) onSwitch(next, 'switch');
  }
  if (limitedCount === 0) return { error: firstError || 'The picture couldn\'t be made.' };
  const names = tried.length ? ' I tried ' + niceList(tried) + '.' : '';
  return { error: 'All your image models are at their free limit or busy right now.' + names +
    ' Free limits usually come back within the hour. You can also turn on another image model in FreeLLMAPI (Models, then Image) and add its key.' };
}

// ---------- attachments ----------
function insideDir(file, d) {
  const rel = path.relative(d, path.resolve(file));
  return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}
function cleanAttachments(list) {
  const ok = [];
  for (const p of Array.isArray(list) ? list.slice(0, 10) : []) {
    if (typeof p !== 'string' || !path.isAbsolute(p)) continue;
    if (!(insideDir(p, ATTACH()) || insideDir(p, IMAGES()))) continue;
    if (fs.existsSync(p) && !ok.includes(p)) ok.push(path.resolve(p));
  }
  return ok;
}
function safeName(name) {
  const n = String(name || 'file').replace(/[\\/:*?"<>|%\x00-\x1f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
  return n || 'file';
}
async function storeAttachment(name, bytes) {
  const file = path.join(ATTACH(), `${Date.now()}-${Math.random().toString(36).slice(2, 7)}-${safeName(name)}`);
  await fs.promises.writeFile(file, bytes);
  return describeFile(file);
}
function describeFile(file) {
  const inImages = insideDir(file, IMAGES());
  const name = path.basename(file);
  const image = IMAGE_EXT.test(file);
  return { path: file, name: inImages ? name : name.replace(/^\d+-[a-z0-9]+-/, ''), image,
    url: image ? `preview://${inImages ? 'image' : 'attach'}/${encodeURIComponent(name)}` : '' };
}
ipcMain.handle('saveAttachment', async (e, name, b64) => {
  if (typeof b64 !== 'string') return { error: 'That file couldn\'t be read.' };
  const bytes = Buffer.from(b64, 'base64');
  if (bytes.length > 20 * 1024 * 1024) return { error: safeName(name) + ' is over 20 MB, which is too big to attach.' };
  try { return await storeAttachment(name, bytes); } catch (err) { return { error: String(err.message || err) }; }
});
ipcMain.handle('pickAttachments', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'] });
  if (r.canceled) return [];
  const out = [];
  for (const f of r.filePaths.slice(0, 10)) {
    try {
      const st = await fs.promises.stat(f);
      if (st.size > 20 * 1024 * 1024) { out.push({ error: path.basename(f) + ' is over 20 MB, which is too big to attach.' }); continue; }
      out.push(await storeAttachment(path.basename(f), await fs.promises.readFile(f)));
    } catch (err) { out.push({ error: String(err.message || err) }); }
  }
  return out;
});
ipcMain.handle('imageAttachment', (e, name) => {
  if (typeof name !== 'string' || !/^img-[\w-]+\.(png|jpe?g|webp|gif)$/i.test(name)) return null;
  const f = path.join(IMAGES(), name);
  return fs.existsSync(f) ? describeFile(f) : null;
});

// ---------- one message ----------
ipcMain.handle('send', async (e, payload) => {
  const { chatId, prompt, folder, sessionId, allowEdits, model, prevTask, mode } = payload || {};
  if (typeof chatId !== 'string' || typeof prompt !== 'string') return;
  if (runs.has(chatId)) return;
  const run = { child: null, stopped: false, abort: null };
  runs.set(chatId, run);
  const send = (ev) => { if (win && !win.isDestroyed()) win.webContents.send('event', chatId, ev); };
  const cwd = folder && fs.existsSync(folder) ? folder : os.homedir();
  const files = cleanAttachments(payload && payload.attachments);
  const pictures = files.filter((f) => IMAGE_EXT.test(f));
  let code = 0, stderr = '';
  try {
    // A picture request goes straight to FreeLLMAPI's image models.
    const intent = mode === 'chat' ? null
      : mode === 'image' ? (pictures.length ? 'image-edit' : 'image')
      : Router.imageIntent(prompt, pictures.length > 0);
    if (intent) {
      const editing = intent === 'image-edit';
      send({ type: 'claudemac_route', task: 'image', label: editing ? 'editing your picture' : Router.LABELS.image, model: '', candidates: [] });
      const label = editing ? 'editing your picture' : Router.LABELS.image;
      const r = await makeImage(run, prompt, editing ? pictures : [], (next, why) => {
        const note = why === 'wait' ? 'The image models are busy, trying again in a few seconds…'
          : 'That image model is at its free limit, so I\'m switching to ' + String(next).split('/').pop() + '…';
        send({ type: 'claudemac_route', task: 'image', label, model: '', candidates: [], note });
      });
      if (r.stopped || run.stopped) return;
      if (r.error) {
        code = 1;
        send({ type: 'result', is_error: true, result: r.error });
      } else {
        send({ type: 'claudemac_image', name: r.name, url: 'preview://image/' + encodeURIComponent(r.name), model: r.model, prompt });
        let msg = 'Here\'s your picture.';
        if (r.switched) msg += ' The first image model was at its free limit, so I switched to ' + (r.model ? String(r.model).split('/').pop() : 'another one') + '.';
        if (r.revised) msg += ' The model read your idea as: ' + r.revised;
        send({ type: 'result', is_error: false, result: msg });
      }
      return;
    }

    let fullPrompt = prompt;
    const addDirs = [];
    if (files.length) {
      fullPrompt += '\n\nAttached files (open each with the Read tool before answering):\n' + files.map((f) => '- ' + f).join('\n');
      for (const f of files) { const d = path.dirname(f); if (!addDirs.includes(d)) addDirs.push(d); }
    }

    let candidates = [''];
    let task = null;
    const smart = model === 'smart';
    const direct = model === 'claude-key' ? 'key' : model === 'claude-plan' ? 'plan' : null;
    const LOCAL_ID = /^local:(assili-[a-z0-9-]{1,60})$/;
    const localPick = () => { const n = Setup.getConfig().localModel; return typeof n === 'string' && /^assili-[a-z0-9-]{1,60}$/.test(n) ? 'local:' + n : null; };
    const localOf = (m) => { const x = LOCAL_ID.exec(m || ''); return x ? x[1] : null; };
    // The chosen model on this computer, only if Ollama is running and has it.
    const localReady = async () => { const p = localPick(); if (!p) return null; const st = await Setup.ollamaStatus(); return st.up && st.ready.includes(localOf(p)) ? p : null; };
    if (direct === 'key' && !Setup.getSecret('anthropicKey')) {
      code = 1; send({ type: 'result', is_error: true, result: 'Add your Anthropic API key in Setup (the ⚙ button) to use Claude with your own key.' }); return;
    }
    if (smart) {
      const [{ list, error }, ranks] = await Promise.all([listModels(false), loadRanks()]);
      task = Router.taskFor(prompt, sessionId ? prevTask : null, pictures.length > 0);
      const allowed = Setup.getConfig().allowedModels;
      const pool = list && Array.isArray(allowed) && allowed.length ? list.filter((m) => allowed.includes(m.id)) : list;
      if (pool && pool.length) {
        candidates = Router.rankModels(pool, task, 3, { stats: getStats(), ranks });
        send({ type: 'claudemac_route', task, label: Router.LABELS[task], model: candidates[0], candidates });
      } else if (await localReady()) {
        candidates = [localPick()];
        send({ type: 'claudemac_route', task, label: Router.LABELS[task], model: '', candidates: [],
          note: 'Free AI on this computer (' + localOf(candidates[0]).replace(/^assili-/, '') + '), no key needed' });
      } else {
        send({ type: 'claudemac_route', task, label: Router.LABELS[task], model: '', candidates: [],
          note: 'Couldn\'t read the model list' + (error ? ` (${error})` : '') + ', so FreeLLMAPI picks.' });
      }
    } else if (direct) {
      send({ type: 'claudemac_route', task: 'direct', label: '', model: '', candidates: [],
        note: direct === 'key' ? 'Claude, with your Anthropic API key' : 'Claude, with your Claude plan' });
    } else if (localOf(model)) {
      candidates = [model];
      send({ type: 'claudemac_route', task: 'local', label: '', model: '', candidates: [],
        note: 'Free AI on this computer (' + localOf(model).replace(/^assili-/, '') + '), no key needed' });
    } else if (model && Router.validModelId(model)) candidates = [model];

    for (let k = 0; k < candidates.length && !run.stopped; k++) {
      const m = candidates[k];
      const res = await attempt(chatId, run, { prompt: fullPrompt, folder: cwd, sessionId, allowEdits: !!allowEdits, addDirs,
        model: localOf(m) || m, local: localOf(m), direct, fastFail: smart && candidates.length > 1, canFallBack: smart && k < candidates.length - 1 });
      code = res.code; stderr = res.stderr;
      if (run.stopped) break;
      const failed = res.result ? !!res.result.is_error : res.code !== 0;
      if (smart && task && !localOf(m)) recordRun(m, task, !failed, res.ms);
      if (!failed) break;
      const why = res.result ? [res.result.result, res.result.api_error_status].filter(Boolean).join(' ') : res.stderr;
      const plan = res.code === -1 && res.stderr === 'ENOENT' ? 'stop' : Router.retryPlan(why);
      // FreeLLMAPI is off or turned the key down: the free AI on this computer can still answer.
      if (smart && plan === 'stop' && res.stderr !== 'ENOENT' && !res.visible && localPick() && !candidates.includes(localPick()) && await localReady()) {
        candidates.push(localPick());
        send({ type: 'claudemac_fallback', from: m, to: localPick(), reason: short(why), restore_session: sessionId || null });
        k = candidates.length - 2;
        continue;
      }
      const last = k >= candidates.length - 1;
      if (!smart || res.visible || plan === 'stop' || last) {
        // Show the held-back error now that no other model will try.
        if (res.result && res.result.is_error && smart && !res.visible && !last) send(res.result);
        break;
      }
      let next = k + 1;
      if (plan === 'router') next = candidates.length - 1; // FreeLLMAPI's own router can reach other providers
      send({ type: 'claudemac_fallback', from: m, to: candidates[next], reason: short(why), restore_session: sessionId || null });
      k = next - 1;
    }
  } catch (err) {
    code = -1; stderr = String(err && err.message || err);
  } finally {
    runs.delete(chatId);
    if (win && !win.isDestroyed()) {
      const msg = stderr === 'ENOENT'
        ? 'Couldn\'t find Claude Code. Open Setup (the ⚙ button) to install it.'
        : stderr;
      win.webContents.send('done', chatId, run.stopped ? null : code, msg);
    }
  }
});

ipcMain.handle('feedback', (e, model, task, vote, prev) => {
  if (typeof model !== 'string' || !Router.validModelId(model) || Router.isRouterEntry(model)) return false;
  if (!Router.TASKS.includes(task)) task = null;
  const { s, t } = statFor(model, task);
  const bump = (v, d) => { if (v === 'up') { s.up = Math.max(0, (s.up || 0) + d); if (t) t.up = Math.max(0, (t.up || 0) + d); }
    if (v === 'down') { s.down = Math.max(0, (s.down || 0) + d); if (t) t.down = Math.max(0, (t.down || 0) + d); } };
  bump(prev, -1); bump(vote, 1);
  saveStats();
  return true;
});

function short(s) { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > 160 ? s.slice(0, 159) + '…' : s; }

ipcMain.handle('stop', (e, chatId) => {
  const run = runs.get(chatId);
  if (!run) return;
  run.stopped = true;
  killTree(run.child);
  if (run.abort) run.abort();
});

ipcMain.handle('models', async (e, force) => {
  const { list, error } = await listModels(!!force);
  if (!list) return { ok: false, error, models: [] };
  const models = list.filter((m) => !Router.isRouterEntry(m.id))
    .map((m) => ({ id: m.id, name: typeof m.name === 'string' ? m.name : m.id, ready: Router.usable(m) }));
  return { ok: true, models };
});

// ---------- setup window ----------
const setupLog = (line) => { if (win && !win.isDestroyed()) win.webContents.send('setupLog', String(line)); };
async function setupStatus() {
  const c = Setup.getConfig();
  const rc = routerConfig();
  const [claude, git, docker, local] = await Promise.all([Setup.claudeStatus(), Setup.gitStatus(), Setup.dockerStatus(), Setup.ollamaStatus()]);
  let router = await Setup.probeRouter(rc.base, rc.token);
  let base = rc.base;
  if (!router.up && !c.routerUrl) {
    const f = await Setup.findRouter(null, rc.token);
    if (f.up) { base = f.base; router = f; Setup.saveConfig({ detectedUrl: f.base }); modelCache.at = 0; }
  }
  const key = rc.token;
  return {
    platform: process.platform, arch: process.arch,
    claude, git, docker,
    router: { up: router.up, base, keyOk: !!router.keyOk, needsKey: router.status === 401 || router.status === 403, count: router.count || 0,
      keyShown: Setup.mask(key), keyFrom: Setup.getSecret('routerKey') ? 'Assili AI' : key ? 'Claude Code settings' : '' },
    accounts: { anthropicKey: Setup.mask(Setup.getSecret('anthropicKey')), plan: !!c.usePlan, planSignedIn: Setup.claudePlanSignedIn() },
    allowedModels: Array.isArray(c.allowedModels) ? c.allowedModels : null,
    local: { ...local, chosen: local.ready.includes(c.localModel) ? c.localModel : local.ready[0] || '', memoryGB: Math.round(os.totalmem() / 2 ** 30),
      recommended: Setup.recommendLocal(), options: Setup.LOCAL_MODELS.map((m) => ({ ...m, name: m.name, local: Setup.localName(m.id) })) },
    encrypted: Setup.canEncrypt(),
    commands: { claude: (Setup.commandFor('claude') || {}).show, git: (Setup.commandFor('git') || {}).show, freellmapi: (Setup.commandFor('freellmapi') || {}).show, ollama: (Setup.commandFor('ollama') || {}).show },
    pages: { releases: Setup.RELEASES_PAGE, store: Setup.STORE_PAGE, docker: Setup.DOCKER_PAGE, dashboard: (() => { try { return new URL(base).origin; } catch { return base; } })() },
    done: !!c.setupDone,
  };
}
ipcMain.handle('setupStatus', () => setupStatus());
ipcMain.handle('setupSaveRouter', async (e, url, key) => {
  url = String(url || '').trim().replace(/\/+$/, '').replace(/\/v1$/, '');
  key = String(key || '').trim();
  if (url && !/^https?:\/\/[^\s]+$/i.test(url)) return { ok: false, error: 'The address should start with http:// or https://.' };
  if (key.length > 400 || /\s/.test(key)) return { ok: false, error: 'That doesn\'t look like a FreeLLMAPI key.' };
  const base = url || routerConfig().base;
  const p = await Setup.probeRouter(base, key || routerConfig().token);
  if (!p.up) return { ok: false, error: 'Nothing answered at ' + base + '. Is FreeLLMAPI running?' };
  if (!p.keyOk) return { ok: false, error: 'FreeLLMAPI is running but turned that key down (' + p.status + '). Copy the key from FreeLLMAPI again.' };
  Setup.saveConfig({ routerUrl: url || Setup.getConfig().routerUrl || '' });
  if (key) Setup.setSecret('routerKey', key);
  modelCache.at = 0; rankCache.at = 0;
  return { ok: true, count: p.count };
});
ipcMain.handle('setupInstall', async (e, kind) => {
  if (!['claude', 'git', 'freellmapi', 'ollama'].includes(kind)) return { ok: false, error: 'Unknown install.' };
  if (kind === 'ollama') {
    // Ollama's installer may ask for a password on Mac and Linux, so it runs in a terminal window.
    if (process.env.CLAUDEMAC_INSTALL_OLLAMA) return Setup.install('ollama', setupLog);
    const cmd = Setup.IS_WIN ? 'powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://ollama.com/install.ps1 | iex"' : 'curl -fsSL https://ollama.com/install.sh | sh';
    setupLog('$ ' + (Setup.commandFor('ollama') || {}).show);
    const r = await Setup.openTerminal(cmd, 'Install Ollama');
    return r.ok ? { ok: true, terminal: true } : r;
  }
  if (kind === 'freellmapi' && (Setup.IS_WIN || Setup.IS_MAC) && !process.env.CLAUDEMAC_INSTALL_FREELLMAPI) {
    return Setup.downloadRouter(setupLog, (pct) => { if (win && !win.isDestroyed()) win.webContents.send('setupProgress', pct); });
  }
  return Setup.install(kind, setupLog);
});
ipcMain.handle('setupOpen', (e, which) => {
  const pages = { releases: Setup.RELEASES_PAGE, store: Setup.STORE_PAGE, docker: Setup.DOCKER_PAGE };
  if (which === 'dashboard') { const { origin } = routerConfig(); if (/^https?:\/\//.test(origin)) shell.openExternal(origin); return true; }
  if (pages[which]) { shell.openExternal(pages[which]); return true; }
  return false;
});
ipcMain.handle('setupAnthropicKey', async (e, key) => {
  key = String(key || '').trim();
  if (!key) { Setup.setSecret('anthropicKey', ''); return { ok: true, removed: true }; }
  if (!/^sk-ant-[\w-]{20,}$/.test(key)) return { ok: false, error: 'Anthropic API keys start with sk-ant-. Make one at console.anthropic.com.' };
  try {
    const url = process.env.CLAUDEMAC_ANTHROPIC_URL || 'https://api.anthropic.com/v1/models';
    const res = await fetch(url, { headers: { 'x-api-key': key, 'anthropic-version': '2023-06-01' }, signal: AbortSignal.timeout(10000) });
    if (res.status === 401 || res.status === 403) return { ok: false, error: 'Anthropic turned that key down.' };
  } catch {} // offline: keep it, the first chat will say if it's wrong
  Setup.setSecret('anthropicKey', key);
  return { ok: true };
});
ipcMain.handle('setupPlan', async (e, on, signIn) => {
  Setup.saveConfig({ usePlan: !!on });
  if (signIn) return Setup.openClaudeSignIn(claudeBin());
  return { ok: true };
});
ipcMain.handle('setupModels', (e, ids) => {
  const list = Array.isArray(ids) ? ids.filter((id) => typeof id === 'string' && Router.validModelId(id)).slice(0, 500) : null;
  Setup.saveConfig({ allowedModels: list && list.length ? list : null });
  return true;
});
ipcMain.handle('setupPullLocal', async (e, tag) => {
  const r = await Setup.pullLocal(String(tag || ''), setupLog, (pct) => { if (win && !win.isDestroyed()) win.webContents.send('setupProgress', pct); });
  return r;
});
ipcMain.handle('setupUseLocal', (e, name) => {
  if (typeof name !== 'string' || !/^assili-[a-z0-9-]{1,60}$/.test(name)) return false;
  Setup.saveConfig({ localModel: name });
  return true;
});
ipcMain.handle('pluginsStatus', async () => {
  if (hasNode === null) hasNode = await Setup.hasNode();
  const on = new Set(Plugins.enabled(Setup.getConfig().plugins).map((p) => p.id));
  return { hasNode: !!hasNode, plugins: Plugins.PLUGINS.map((p) => ({ id: p.id, name: p.name, about: p.about, needs: p.needs || '', on: on.has(p.id) })) };
});
ipcMain.handle('pluginsSet', (e, id, on) => {
  if (!Plugins.PLUGINS.some((p) => p.id === id)) return false;
  const cur = { ...(Setup.getConfig().plugins || {}) };
  cur[id] = !!on;
  Setup.saveConfig({ plugins: cur });
  return true;
});
ipcMain.handle('pluginsRecheckNode', async () => { hasNode = await Setup.hasNode(); return hasNode; });
ipcMain.handle('setupDone', () => { Setup.saveConfig({ setupDone: true }); return true; });

ipcMain.handle('load', () => loadStore());
ipcMain.handle('save', (e, data) => { try { saveStore(data); return true; } catch { return false; } });

// ---------- preview panel ----------
// Every page shown in the preview gets this small script first. The preview runs in a
// locked-down frame, where localStorage and cookies throw; games that keep a best score
// would crash, so they get a working in-memory copy instead. Errors are passed to the app
// so it can offer to have Claude fix them.
const SHIM = `<script>(function(){
function post(kind,message,where){try{parent.postMessage({claudemacPreview:1,kind:kind,message:String(message).slice(0,1500),where:String(where||'').slice(0,200)},'*')}catch(e){}}
function mem(){var d=Object.create(null);return{getItem:function(k){k=String(k);return k in d?d[k]:null},setItem:function(k,v){d[String(k)]=String(v)},removeItem:function(k){delete d[String(k)]},clear:function(){d=Object.create(null)},key:function(i){return Object.keys(d)[i]||null},get length(){return Object.keys(d).length}}}
['localStorage','sessionStorage'].forEach(function(n){try{window[n].getItem('x')}catch(e){try{Object.defineProperty(window,n,{value:mem(),configurable:true})}catch(e2){}}});
try{void document.cookie}catch(e){try{var jar='';Object.defineProperty(document,'cookie',{get:function(){return jar},set:function(v){jar=String(v).split(';')[0]},configurable:true})}catch(e2){}}
addEventListener('error',function(e){var t=e.target;if(t&&t!==window&&t.tagName){if(t.tagName==='SCRIPT'||t.tagName==='LINK')post('resource','Could not load '+(t.src||t.href),'');return}post('error',e.message||'Script error',((e.filename||'').split('/').pop()||'page')+(e.lineno?':'+e.lineno:''))},true);
addEventListener('unhandledrejection',function(e){var r=e.reason;post('error',(r&&(r.stack||r.message))||String(r),'promise')});
var ce=console.error;console.error=function(){try{post('console',Array.prototype.map.call(arguments,function(a){return a&&a.message?a.message:typeof a==='object'?JSON.stringify(a):String(a)}).join(' '),'')}catch(e){}return ce.apply(console,arguments)};
})();</script>`;

function withShim(html) {
  const m = /<head[^>]*>/i.exec(html);
  if (m) return html.slice(0, m.index + m[0].length) + SHIM + html.slice(m.index + m[0].length);
  const d = /<!doctype[^>]*>/i.exec(html);
  if (d) return html.slice(0, d.index + d[0].length) + SHIM + html.slice(d.index + d[0].length);
  return SHIM + html;
}

ipcMain.handle('setBlock', (e, code, kind) => {
  const id = Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  blocks.set(id, { code: String(code || ''), kind: kind === 'svg' ? 'svg' : 'html' });
  while (blocks.size > 30) blocks.delete(blocks.keys().next().value);
  return id;
});
ipcMain.handle('allowPreview', (e, file) => {
  if (typeof file !== 'string' || !path.isAbsolute(file)) return false;
  previewRoots.add(path.dirname(path.resolve(file)));
  return true;
});

const TYPES = { '.html': 'text/html', '.htm': 'text/html', '.svg': 'image/svg+xml', '.css': 'text/css', '.js': 'text/javascript',
  '.mjs': 'text/javascript', '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.mp4': 'video/mp4', '.webm': 'video/webm', '.txt': 'text/plain',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.wasm': 'application/wasm' };

function urlToFile(u) {
  const segs = u.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (!IS_WIN) return '/' + segs.join('/');
  // C:/x/y, or a network share written as UNC/server/share/x
  if (segs[0] === 'UNC') return '\\\\' + segs.slice(1).join('\\');
  return segs.join('\\');
}
function fileToUrl(file) {
  let p = path.resolve(file);
  if (IS_WIN && p.startsWith('\\\\')) p = 'UNC\\' + p.slice(2);
  const segs = p.split(/[\\/]+/).filter(Boolean).map(encodeURIComponent);
  return 'preview://file/' + segs.join('/');
}
function insideRoots(file) {
  for (const r of previewRoots) if (insideDir(file, r)) return true;
  return false;
}
function blockFromUrl(u) {
  const id = u.pathname.replace(/^\/+/, '').split('/')[0];
  return blocks.get(id) || null;
}

function registerPreview() {
  protocol.handle('preview', async (req) => {
    const u = new URL(req.url);
    const headers = (type) => ({ 'content-type': type, 'cache-control': 'no-store' });
    if (u.hostname === 'block') {
      const b = blockFromUrl(u);
      if (!b) return new Response('This preview has expired. Click Preview on the code again.', { status: 404, headers: headers('text/plain; charset=utf-8') });
      if (b.kind === 'svg') return new Response(b.code, { headers: headers('image/svg+xml; charset=utf-8') });
      return new Response(withShim(b.code), { headers: headers('text/html; charset=utf-8') });
    }
    if (u.hostname === 'image' || u.hostname === 'attach') {
      const name = decodeURIComponent(u.pathname.replace(/^\/+/, ''));
      const d = u.hostname === 'image' ? IMAGES() : ATTACH();
      const file = path.join(d, name);
      if (name.includes('/') || name.includes('\\') || !insideDir(file, d) || !IMAGE_EXT.test(name)) return new Response('Not allowed', { status: 403 });
      try {
        return new Response(await fs.promises.readFile(file), { headers: headers(TYPES[path.extname(name).toLowerCase()] || 'image/png') });
      } catch { return new Response('Not found', { status: 404 }); }
    }
    if (u.hostname === 'file') {
      const file = urlToFile(u);
      if (!insideRoots(file)) return new Response('Not allowed', { status: 403 });
      try {
        const data = await fs.promises.readFile(file);
        const ext = path.extname(file).toLowerCase();
        const type = TYPES[ext] || 'application/octet-stream';
        if (ext === '.html' || ext === '.htm') return new Response(withShim(data.toString('utf8')), { headers: headers('text/html; charset=utf-8') });
        return new Response(data, { headers: headers(type) });
      } catch { return new Response('Not found', { status: 404 }); }
    }
    return new Response('Not found', { status: 404 });
  });
}

ipcMain.handle('fileUrl', (e, file) => (typeof file === 'string' && path.isAbsolute(file) ? fileToUrl(file) : ''));

ipcMain.handle('openFile', (e, file) => {
  if (typeof file !== 'string' || !path.isAbsolute(file)) return;
  if (/\.(html?|svg)$/i.test(file)) shell.openExternal(pathToFileURL(file).href);
  else shell.showItemInFolder(file);
});

const PREVIEW_URL = /^preview:\/\/(block|file|image|attach)\//;
// Opens the preview in its own big window, still locked down: no app access, links go to the browser.
ipcMain.handle('popOut', (e, url, title) => {
  if (typeof url !== 'string' || !PREVIEW_URL.test(url)) return false;
  const w = new BrowserWindow({ width: 1100, height: 760, title: String(title || 'Preview').slice(0, 80), backgroundColor: '#ffffff',
    icon: path.join(__dirname, 'icon.png'), autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } });
  w.webContents.setWindowOpenHandler(({ url: to }) => { if (/^https?:\/\//i.test(to)) shell.openExternal(to); return { action: 'deny' }; });
  w.webContents.on('will-navigate', (ev, to) => { if (!PREVIEW_URL.test(to)) { ev.preventDefault(); if (/^https?:\/\//i.test(to)) shell.openExternal(to); } });
  w.loadURL(url);
  return true;
});

async function blockToFile(id) {
  const b = blocks.get(String(id));
  if (!b) return null;
  return { b, ext: b.kind === 'svg' ? 'svg' : 'html' };
}
ipcMain.handle('saveBlock', async (e, id, title) => {
  const r0 = await blockToFile(id);
  if (!r0) return false;
  const name = safeName(title || 'page').replace(/\.(html?|svg)$/i, '');
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('documents'), name + '.' + r0.ext),
    filters: [{ name: r0.ext === 'svg' ? 'SVG picture' : 'Web page', extensions: [r0.ext] }] });
  if (r.canceled || !r.filePath) return false;
  await fs.promises.writeFile(r.filePath, r0.b.code);
  return r.filePath;
});
ipcMain.handle('openBlockInBrowser', async (e, id) => {
  const r0 = await blockToFile(id);
  if (!r0) return false;
  const file = path.join(dir('previews'), `preview-${String(id).replace(/\W/g, '')}.${r0.ext}`);
  await fs.promises.writeFile(file, r0.b.code);
  shell.openExternal(pathToFileURL(file).href);
  return true;
});

// ---------- made pictures ----------
function imagePath(name) {
  if (typeof name !== 'string' || !/^img-[\w-]+\.(png|jpe?g|webp|gif)$/i.test(name)) return null;
  const f = path.join(IMAGES(), name);
  return fs.existsSync(f) ? f : null;
}
ipcMain.handle('saveImage', async (e, name) => {
  const f = imagePath(name);
  if (!f) return false;
  const ext = path.extname(f).slice(1);
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('pictures'), 'Assili AI picture.' + ext),
    filters: [{ name: 'Picture', extensions: [ext] }] });
  if (r.canceled || !r.filePath) return false;
  await fs.promises.copyFile(f, r.filePath);
  return r.filePath;
});
ipcMain.handle('showImage', (e, name) => { const f = imagePath(name); if (f) shell.showItemInFolder(f); });
ipcMain.handle('openImage', (e, name) => { const f = imagePath(name); if (f) shell.openPath(f); });

// ---------- folders, export, theme, window ----------
ipcMain.handle('pickFolder', async (e, current) => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: current || os.homedir() });
  return r.canceled || !r.filePaths.length ? null : r.filePaths[0];
});
ipcMain.handle('openFolder', (e, folder) => { if (typeof folder === 'string' && fs.existsSync(folder)) shell.openPath(folder); });
ipcMain.handle('home', () => os.homedir());
ipcMain.handle('exportChat', async (e, title, text) => {
  const name = String(title || 'Chat').replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 80) || 'Chat';
  const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('documents'), name + '.md'), filters: [{ name: 'Markdown', extensions: ['md'] }] });
  if (r.canceled || !r.filePath) return false;
  fs.writeFileSync(r.filePath, String(text || ''));
  return true;
});
ipcMain.handle('theme', (e, t) => { nativeTheme.themeSource = t === 'hacker' || t === 'terminal' ? 'dark' : ['light', 'dark'].includes(t) ? t : 'system'; });
// Jarvis: the person's own name and inbox, read with their own app password.
ipcMain.handle('jarvisGet', () => Mail.settings());
ipcMain.handle('jarvisSave', (e, patch) => Mail.save(patch && typeof patch === 'object' ? patch : {}));
ipcMain.handle('jarvisProvider', (e, email) => Mail.provider(email));
ipcMain.handle('jarvisBrief', async (e, withMail) => {
  const s = Mail.settings();
  const res = withMail && s.email ? await Mail.check() : null;
  return { text: Mail.greeting(s.name, res), mail: res };
});
ipcMain.handle('openExternal', (e, url) => { if (/^https?:\/\//i.test(String(url))) shell.openExternal(url); });
ipcMain.handle('win', (e, action) => {
  if (!win) return;
  if (action === 'close') win.close();
  else if (action === 'min') win.minimize();
  else if (action === 'max') win.isMaximized() ? win.unmaximize() : win.maximize();
});

function createWindow() {
  win = new BrowserWindow({
    width: 1180, height: 780, minWidth: 720, minHeight: 480,
    frame: false, backgroundColor: nativeTheme.shouldUseDarkColors ? '#1e1e1e' : '#ffffff',
    title: 'Assili AI', show: false,
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.loadFile(path.join(__dirname, 'index.html'));
  win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('closed', () => { win = null; });
}

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.show(); win.focus(); } });

app.whenReady().then(() => {
  registerPreview();
  createWindow();
  listModels(false); // warm the list so the first Smart pick is quick
});
app.on('window-all-closed', () => {
  for (const run of runs.values()) { run.stopped = true; killTree(run.child); }
  app.quit();
});
