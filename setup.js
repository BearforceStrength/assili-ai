// ClaudeMac first-run setup: find or install Claude Code and FreeLLMAPI on Windows, macOS
// and Linux, keep the FreeLLMAPI key and paid-account keys (encrypted with the system's
// keychain where it has one), and remember which models Smart pick may use.
// Nothing here installs anything by itself: every install starts from a button the person
// presses in the setup window, and the window shows the exact command first.
const { app, safeStorage, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawn, execFile } = require('child_process');

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';
const ROUTER_PORTS = ['http://127.0.0.1:31415', 'http://127.0.0.1:3001'];
const RELEASES = process.env.CLAUDEMAC_RELEASES_URL || 'https://api.github.com/repos/tashfeenahmed/freellmapi/releases/latest';
const RELEASES_PAGE = 'https://github.com/tashfeenahmed/freellmapi/releases/latest';
const STORE_PAGE = 'https://apps.microsoft.com/detail/9PBN6G8K2B7F';
const DOCKER_PAGE = 'https://docs.docker.com/engine/install/';

// ---------- config.json in the app's data folder ----------
const CFG = () => path.join(app.getPath('userData'), 'config.json');
let cfg = null;
function getConfig() {
  if (cfg) return cfg;
  try { cfg = JSON.parse(fs.readFileSync(CFG(), 'utf8')); } catch { cfg = null; }
  if (!cfg || typeof cfg !== 'object' || Array.isArray(cfg)) cfg = {};
  cfg.secrets = cfg.secrets && typeof cfg.secrets === 'object' ? cfg.secrets : {};
  return cfg;
}
function saveConfig(patch) {
  const c = getConfig();
  Object.assign(c, patch || {});
  const f = CFG();
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f + '.tmp', JSON.stringify(c, null, 2));
  fs.renameSync(f + '.tmp', f);
  return c;
}
function canEncrypt() { try { return safeStorage.isEncryptionAvailable(); } catch { return false; } }
function setSecret(name, value) {
  const c = getConfig();
  if (!value) delete c.secrets[name];
  else if (canEncrypt()) c.secrets[name] = { enc: 1, v: safeStorage.encryptString(String(value)).toString('base64') };
  else c.secrets[name] = { enc: 0, v: Buffer.from(String(value)).toString('base64') };
  saveConfig({});
}
function getSecret(name) {
  const s = getConfig().secrets[name];
  if (!s || typeof s.v !== 'string') return '';
  try { return s.enc ? safeStorage.decryptString(Buffer.from(s.v, 'base64')) : Buffer.from(s.v, 'base64').toString('utf8'); } catch { return ''; }
}
// What the setup window may see: never a whole key.
function mask(v) { return v ? v.slice(0, 4) + '…' + v.slice(-4) : ''; }

// ---------- small helpers ----------
function run(cmd, args, opts) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: 15000, windowsHide: true, ...(opts || {}) }, (err, stdout, stderr) =>
      resolve({ ok: !err, out: String(stdout || '').trim(), err: String(stderr || (err && err.message) || '').trim() }));
  });
}
async function which(name) {
  const r = await run(IS_WIN ? 'where' : 'which', [name]);
  return r.ok ? r.out.split(/\r?\n/)[0].trim() : '';
}

async function hasNode() { return !!(await which(IS_WIN ? 'npx.cmd' : 'npx')) || !!(await which('npx')); }

// ---------- Claude Code ----------
function claudeCandidates() {
  const home = os.homedir();
  const list = [path.join(home, '.local', 'bin', IS_WIN ? 'claude.exe' : 'claude')];
  if (IS_MAC) list.push('/opt/homebrew/bin/claude', '/usr/local/bin/claude');
  if (!IS_WIN) list.push(path.join(home, '.claude', 'local', 'claude'), path.join(home, '.npm-global', 'bin', 'claude'));
  if (IS_WIN && process.env.APPDATA) list.push(path.join(process.env.APPDATA, 'npm', 'claude.cmd'));
  return list;
}
function findClaudeSync() {
  if (process.env.CLAUDEMAC_CLAUDE_BIN) return process.env.CLAUDEMAC_CLAUDE_BIN;
  for (const p of claudeCandidates()) if (fs.existsSync(p)) return p;
  return 'claude';
}
async function claudeStatus() {
  let bin = findClaudeSync();
  if (bin === 'claude') bin = (await which('claude')) || '';
  if (!bin) return { found: false };
  const shellNeeded = IS_WIN && /\.(cmd|bat)$/i.test(bin);
  const r = await run(bin, ['--version'], shellNeeded ? { shell: true } : undefined);
  return { found: r.ok, path: bin, version: r.ok ? r.out.split(/\r?\n/)[0].slice(0, 60) : '' };
}
// Claude Code on Windows needs Git for Windows (it runs commands in Git Bash).
async function gitStatus() {
  if (!IS_WIN) return { needed: false, found: true };
  if (process.env.CLAUDE_CODE_GIT_BASH_PATH && fs.existsSync(process.env.CLAUDE_CODE_GIT_BASH_PATH)) return { needed: true, found: true };
  for (const p of ['C:\\Program Files\\Git\\bin\\bash.exe', 'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
    path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Git', 'bin', 'bash.exe')]) if (fs.existsSync(p)) return { needed: true, found: true };
  return { needed: true, found: !!(await which('git')) };
}
// Claude plan sign-in: Claude Code keeps it in ~/.claude/.credentials.json, except on a Mac,
// where it lives in the Keychain and can't be seen from here.
function claudePlanSignedIn() {
  if (IS_MAC) return null;
  return fs.existsSync(path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), '.credentials.json'));
}

// ---------- FreeLLMAPI ----------
// Any HTTP answer from /v1/models means FreeLLMAPI is there; 401 means it wants the key.
async function probeRouter(base, token) {
  try {
    const h = { accept: 'application/json' };
    if (token) { h.authorization = 'Bearer ' + token; h['x-api-key'] = token; }
    const res = await fetch(base.replace(/\/+$/, '') + '/v1/models', { headers: h, signal: AbortSignal.timeout(2500) });
    let count = 0;
    if (res.ok) { try { const b = await res.json(); count = (Array.isArray(b) ? b : b.data || []).length; } catch {} }
    return { up: true, status: res.status, keyOk: res.ok, count };
  } catch { return { up: false }; }
}
async function findRouter(preferred, token) {
  const tried = [];
  for (const base of [...new Set([preferred, ...ROUTER_PORTS].filter(Boolean))]) {
    tried.push(base);
    const r = await probeRouter(base, token);
    if (r.up) return { base, ...r, tried };
  }
  return { up: false, tried };
}
async function dockerStatus() {
  if (IS_WIN || IS_MAC) return { found: !!(await which('docker')) };
  const p = await which('docker');
  if (!p) return { found: false };
  const r = await run('docker', ['info', '--format', '{{.ServerVersion}}']);
  return { found: true, running: r.ok };
}

// Pick the FreeLLMAPI desktop download for this computer from the latest release.
function pickAsset(assets, platform, arch) {
  const list = (Array.isArray(assets) ? assets : []).filter((a) => a && typeof a.name === 'string' && typeof a.browser_download_url === 'string'
    && /^https:\/\//.test(a.browser_download_url));
  const by = (re) => list.filter((a) => re.test(a.name));
  if (platform === 'win32') {
    return by(/setup[^/]*\.exe$/i)[0] || by(/\.exe$/i).filter((a) => !/blockmap/i.test(a.name))[0] || by(/win[^/]*\.zip$/i)[0] || null;
  }
  if (platform === 'darwin') {
    const dmg = by(/\.dmg$/i);
    const want = arch === 'arm64' ? /arm64|aarch64|apple|silicon/i : /x64|x86_64|intel|amd64/i;
    const other = arch === 'arm64' ? /x64|x86_64|intel|amd64/i : /arm64|aarch64|apple|silicon/i;
    return dmg.find((a) => want.test(a.name)) || dmg.find((a) => !other.test(a.name)) || null;
  }
  return null;
}

// ---------- installs, each started by a button ----------
const COMMANDS = {
  claude: IS_WIN
    ? { cmd: 'powershell.exe', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', 'irm https://claude.ai/install.ps1 | iex'], show: 'irm https://claude.ai/install.ps1 | iex' }
    : { cmd: '/bin/bash', args: ['-lc', 'curl -fsSL https://claude.ai/install.sh | bash'], show: 'curl -fsSL https://claude.ai/install.sh | bash' },
  git: { cmd: 'winget', args: ['install', '--id', 'Git.Git', '-e', '--source', 'winget', '--accept-package-agreements', '--accept-source-agreements'],
    show: 'winget install --id Git.Git -e --source winget' },
  ollama: { cmd: 'powershell.exe', args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', 'irm https://ollama.com/install.ps1 | iex'],
    show: IS_WIN ? 'irm https://ollama.com/install.ps1 | iex' : 'curl -fsSL https://ollama.com/install.sh | sh' },
  freellmapi: { cmd: '/bin/bash', args: ['-lc', 'curl -fsSL https://freellmapi.co/install.sh | bash'], show: 'curl -fsSL https://freellmapi.co/install.sh | bash' },
};
function commandFor(kind) {
  const o = process.env['CLAUDEMAC_INSTALL_' + kind.toUpperCase()]; // tests replace the real command
  if (o) return { cmd: process.execPath, args: [o], show: COMMANDS[kind] ? COMMANDS[kind].show : kind, env: { ELECTRON_RUN_AS_NODE: '1' } };
  return COMMANDS[kind] || null;
}
let installing = null;
function install(kind, log) {
  return new Promise((resolve) => {
    const c = commandFor(kind);
    if (!c) return resolve({ ok: false, error: 'Unknown install.' });
    if (kind === 'git' && !IS_WIN) return resolve({ ok: false, error: 'Git is only needed on Windows.' });
    if (installing) return resolve({ ok: false, error: 'Another install is still running.' });
    log('$ ' + c.show);
    let child;
    try { child = spawn(c.cmd, c.args, { env: { ...process.env, ...(c.env || {}) }, windowsHide: true }); }
    catch (err) { return resolve({ ok: false, error: String(err.message || err) }); }
    installing = child;
    const timer = setTimeout(() => { try { child.kill(); } catch {} }, 15 * 60000);
    const feed = (d) => { for (const line of String(d).split(/\r?\n/)) if (line.trim()) log(line.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '').slice(0, 300)); };
    child.stdout.on('data', feed);
    child.stderr.on('data', feed);
    child.on('error', (err) => { clearTimeout(timer); installing = null; resolve({ ok: false, error: /ENOENT/.test(err.message) ? c.cmd + ' isn\'t on this computer.' : err.message }); });
    child.on('close', (code) => { clearTimeout(timer); installing = null; resolve({ ok: code === 0, error: code === 0 ? '' : 'The installer stopped with code ' + code + '.' }); });
  });
}

// Download the FreeLLMAPI desktop app (Windows and Mac) and open the installer.
async function downloadRouter(log, progress) {
  if (!IS_WIN && !IS_MAC) return { ok: false, error: 'On Linux FreeLLMAPI runs in Docker. Use the Docker install.' };
  let rel;
  try {
    const res = await fetch(RELEASES, { headers: { accept: 'application/vnd.github+json', 'user-agent': 'AssiliAI' }, signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error('GitHub answered ' + res.status);
    rel = await res.json();
  } catch (err) {
    return { ok: false, error: 'Couldn\'t look up the latest FreeLLMAPI release (' + (err.message || err) + ').', page: RELEASES_PAGE };
  }
  const asset = pickAsset(rel && rel.assets, process.platform, process.arch);
  if (!asset) return { ok: false, error: 'The latest FreeLLMAPI release has no download for this computer.', page: RELEASES_PAGE };
  const name = path.basename(asset.name).replace(/[^\w.\-]+/g, '_');
  const dest = path.join(app.getPath('downloads'), name);
  log('Downloading ' + name + ' from GitHub…');
  try {
    const res = await fetch(asset.browser_download_url, { headers: { 'user-agent': 'AssiliAI' }, redirect: 'follow' });
    if (!res.ok || !res.body) throw new Error('GitHub answered ' + res.status);
    const total = +res.headers.get('content-length') || asset.size || 0;
    const tmp = dest + '.part';
    const out = fs.createWriteStream(tmp);
    let got = 0, last = 0;
    for await (const chunk of res.body) {
      got += chunk.length;
      if (!out.write(chunk)) await new Promise((ok) => out.once('drain', ok));
      if (total && Date.now() - last > 250) { last = Date.now(); progress(Math.round(got / total * 100)); }
    }
    await new Promise((ok, bad) => out.end((e) => (e ? bad(e) : ok())));
    if (total && got !== total) throw new Error('the download stopped early');
    fs.renameSync(tmp, dest);
    progress(100);
  } catch (err) {
    return { ok: false, error: 'The download failed (' + (err.message || err) + ').', page: RELEASES_PAGE };
  }
  log('Saved to ' + dest);
  const opened = process.env.CLAUDEMAC_NO_OPEN ? '' : await shell.openPath(dest);
  if (opened) return { ok: false, error: 'Downloaded, but it couldn\'t be opened: ' + opened, file: dest };
  log(IS_MAC ? 'Opened the disk image. Drag FreeLLMAPI into Applications, then open it.' : 'Opened the installer. Follow its steps, then FreeLLMAPI starts in the tray.');
  return { ok: true, file: dest, version: rel.tag_name || '' };
}

// ---------- the Claude plan sign-in, in a terminal window ----------
// Opens a terminal window that runs one command, for steps that need the person to type
// (a sign-in, or a password for an install on Mac and Linux).
async function openTerminal(cmdline, title) {
  if (IS_WIN) {
    spawn('cmd.exe', ['/c', 'start', `"${title || 'Assili AI'}"`, 'cmd.exe', '/k', cmdline], { windowsHide: false, detached: true, shell: false, windowsVerbatimArguments: true }).unref();
    return { ok: true };
  }
  if (IS_MAC) {
    const r = await run('osascript', ['-e', `tell application "Terminal" to do script ${JSON.stringify(cmdline)}`, '-e', 'tell application "Terminal" to activate']);
    return { ok: r.ok, error: r.err };
  }
  const sh = ['bash', '-lc', cmdline + '; echo; read -p "Press Enter to close this window. "'];
  for (const [t, a] of [['x-terminal-emulator', ['-e', ...sh]], ['gnome-terminal', ['--', ...sh]], ['konsole', ['-e', ...sh]], ['xfce4-terminal', ['-x', ...sh]], ['xterm', ['-e', ...sh]]]) {
    if (await which(t)) { spawn(t, a, { detached: true, stdio: 'ignore' }).unref(); return { ok: true }; }
  }
  return { ok: false, error: 'No terminal app was found. Open a terminal and run: ' + cmdline };
}
async function openClaudeSignIn(bin) {
  const b = bin || findClaudeSync();
  const r = await openTerminal(IS_WIN ? `"${b}"` : `'${String(b).replace(/'/g, "'\\''")}'`, 'Claude sign-in');
  if (!r.ok && /No terminal/.test(r.error || '')) r.error = 'No terminal app was found. Open a terminal, type claude, then type /login.';
  return r;
}

// ---------- free AI on this computer (Ollama), no key and no account ----------
const OLLAMA = (process.env.CLAUDEMAC_OLLAMA_URL || 'http://127.0.0.1:11434').replace(/\/+$/, '');
// Models that can use tools, which Claude Code needs. ram is the computer memory, in GB,
// each needs to run with the long instructions Claude Code sends.
const LOCAL_MODELS = [
  { id: 'qwen3:4b', name: 'Qwen3 4B', size: '2.5 GB', ram: 8, ctx: 32768, about: 'Small and quick to download. Good for questions and simple pages, slower at big jobs.' },
  { id: 'qwen3:8b', name: 'Qwen3 8B', size: '5.2 GB', ram: 16, ctx: 32768, about: 'Better at code. Needs about 16 GB of memory.' },
  { id: 'gpt-oss:20b', name: 'gpt-oss 20B', size: '14 GB', ram: 24, ctx: 65536, about: 'A strong coder. Needs about 24 GB of memory.' },
  { id: 'qwen3-coder:30b', name: 'Qwen3 Coder 30B', size: '19 GB', ram: 40, ctx: 65536, about: 'The best at code here. Needs 40 GB of memory or more.' },
];
function recommendLocal(totalBytes) {
  const gb = (totalBytes || os.totalmem()) / 2 ** 30;
  let pick = LOCAL_MODELS[0];
  for (const m of LOCAL_MODELS) if (gb + 0.5 >= m.ram) pick = m;
  return pick.id;
}
const localName = (tag) => 'assili-' + String(tag).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
function ollamaPaths() {
  if (IS_WIN) return [path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Ollama', 'ollama.exe')];
  if (IS_MAC) return ['/Applications/Ollama.app', '/usr/local/bin/ollama', '/opt/homebrew/bin/ollama'];
  return ['/usr/local/bin/ollama', '/usr/bin/ollama'];
}
async function ollamaStatus() {
  const out = { up: false, version: '', models: [], ready: [], installed: false, url: OLLAMA };
  try {
    const r = await fetch(OLLAMA + '/api/version', { signal: AbortSignal.timeout(1500) });
    if (r.ok) { out.up = true; out.version = String((await r.json()).version || ''); }
  } catch {}
  if (out.up) {
    try {
      const j = await (await fetch(OLLAMA + '/api/tags', { signal: AbortSignal.timeout(4000) })).json();
      out.models = (j.models || []).map((m) => m && (m.name || m.model)).filter((n) => typeof n === 'string');
    } catch {}
  }
  out.ready = out.models.filter((n) => /^assili-[a-z0-9-]+(:latest)?$/.test(n)).map((n) => n.replace(/:latest$/, ''));
  out.installed = out.up || ollamaPaths().some((p) => p && fs.existsSync(p)) || !!(await which('ollama'));
  return out;
}
let pulling = false;
// Downloads a model through Ollama, then saves a copy set up with room for Claude Code's
// long instructions (Ollama's own default is too short for them).
async function pullLocal(tag, log, progress) {
  const m = LOCAL_MODELS.find((x) => x.id === tag);
  if (!m) return { ok: false, error: 'Unknown model.' };
  if (pulling) return { ok: false, error: 'A download is already running.' };
  pulling = true;
  try {
    log(`Downloading ${m.name} (${m.size}) with Ollama…`);
    const res = await fetch(OLLAMA + '/api/pull', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ model: tag, stream: true }) });
    if (!res.ok || !res.body) return { ok: false, error: 'Ollama answered ' + res.status + '. Is it running?' };
    const reader = res.body.getReader();
    const dec = new TextDecoder();
    let buf = '', last = '', failed = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += dec.decode(value, { stream: true });
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
        if (!line) continue;
        let ev; try { ev = JSON.parse(line); } catch { continue; }
        if (ev.error) failed = String(ev.error).slice(0, 300);
        if (ev.total && ev.completed != null) progress(Math.min(100, Math.round((ev.completed / ev.total) * 100)));
        const st = String(ev.status || '').replace(/ [0-9a-f]{12,}$/, '');
        if (st && st !== last) { last = st; log(st.slice(0, 200)); }
      }
    }
    if (failed) return { ok: false, error: 'Ollama couldn\'t download it: ' + failed };
    const name = localName(tag);
    log('Setting it up for coding…');
    const cr = await fetch(OLLAMA + '/api/create', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: name, from: tag, parameters: { num_ctx: m.ctx }, stream: false }) });
    if (!cr.ok) return { ok: false, error: 'Ollama couldn\'t set up the model (' + cr.status + ').' };
    saveConfig({ localModel: name });
    return { ok: true, model: name };
  } catch (err) {
    return { ok: false, error: 'Couldn\'t reach Ollama (' + (err.message || err) + ').' };
  } finally { pulling = false; }
}
// The settings file a run on this computer uses: Claude Code talks to Ollama, which speaks
// the same language as Anthropic's API, with no key.
function localSettingsFile(model) {
  const env = {
    ANTHROPIC_BASE_URL: OLLAMA, ANTHROPIC_AUTH_TOKEN: 'ollama', ANTHROPIC_API_KEY: '', ANTHROPIC_MODEL: model, ANTHROPIC_SMALL_FAST_MODEL: model,
    ANTHROPIC_DEFAULT_OPUS_MODEL: model, ANTHROPIC_DEFAULT_SONNET_MODEL: model, ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
  };
  const f = path.join(app.getPath('userData'), 'claude-local-settings.json');
  fs.writeFileSync(f, JSON.stringify({ env }));
  return f;
}

// The settings file a run with a person's own Claude account uses: it points Claude Code
// straight at Anthropic and clears any FreeLLMAPI address or model names from their settings.
function directSettingsFile(kind) {
  const env = {
    ANTHROPIC_BASE_URL: 'https://api.anthropic.com', ANTHROPIC_AUTH_TOKEN: '', ANTHROPIC_MODEL: '', ANTHROPIC_SMALL_FAST_MODEL: '',
    ANTHROPIC_DEFAULT_OPUS_MODEL: '', ANTHROPIC_DEFAULT_SONNET_MODEL: '', ANTHROPIC_DEFAULT_HAIKU_MODEL: '',
  };
  if (kind === 'plan') env.ANTHROPIC_API_KEY = '';
  const f = path.join(app.getPath('userData'), 'claude-' + kind + '-settings.json');
  fs.writeFileSync(f, JSON.stringify({ env }));
  return f;
}

module.exports = {
  getConfig, saveConfig, setSecret, getSecret, mask, canEncrypt,
  claudeStatus, findClaudeSync, gitStatus, claudePlanSignedIn,
  probeRouter, findRouter, dockerStatus, pickAsset, install, commandFor, downloadRouter, openClaudeSignIn, openTerminal, directSettingsFile,
  hasNode, ollamaStatus, pullLocal, localSettingsFile, recommendLocal, localName, LOCAL_MODELS, OLLAMA,
  ROUTER_PORTS, RELEASES_PAGE, STORE_PAGE, DOCKER_PAGE, IS_WIN, IS_MAC,
};
