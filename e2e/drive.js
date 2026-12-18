// End-to-end test: runs the real Electron app against a mock FreeLLMAPI and a mock
// Claude Code, then drives the window over the Chrome DevTools Protocol.
// Usage: xvfb-run -a node e2e/drive.js
const { spawn } = require('child_process');
// Errors must be blue in every theme: lots of blue, little red.
function assertBlue(c, msg) { const m = String(c).match(/rgba?\((\d+), (\d+), (\d+)/); require('assert')(m && +m[3] > 180 && +m[1] < 120, (msg || 'error should be blue') + ': ' + c); }
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('assert');

const ROOT = path.resolve(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'cm-e2e-'));
const HOME = path.join(TMP, 'home'), DATA = path.join(TMP, 'data'), WORK = path.join(HOME, 'Projects');
const SHOTS = path.join(ROOT, 'e2e', 'shots');
fs.mkdirSync(path.join(HOME, '.claude'), { recursive: true });
fs.mkdirSync(DATA, { recursive: true }); fs.mkdirSync(WORK, { recursive: true }); fs.mkdirSync(SHOTS, { recursive: true });
const IMGCTRL = path.join(TMP, 'imgctrl.json');
const setImg = (c) => fs.writeFileSync(IMGCTRL, JSON.stringify(c));
const serverLog = () => fs.readFileSync(SLOG, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse);
const CTRL = path.join(TMP, 'ctrl.json'), LOG = path.join(TMP, 'claude.log'), SLOG = path.join(TMP, 'server.log');
const PORT = 31500 + Math.floor(Math.random() * 400), DBG = 9300 + Math.floor(Math.random() * 400);
const setCtrl = (c) => fs.writeFileSync(CTRL, JSON.stringify(c));
const calls = () => (fs.existsSync(LOG) ? fs.readFileSync(LOG, 'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : []);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The router address and key come from Claude Code's own settings file, as on his PC.
fs.writeFileSync(path.join(HOME, '.claude', 'settings.json'), JSON.stringify({ env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${PORT}`, ANTHROPIC_AUTH_TOKEN: 'freellmapi-testkey' } }));
// A chat saved by the old version (model '' = FreeLLMAPI Auto, no modelV) with an old red error.
fs.writeFileSync(path.join(DATA, 'chats.json'), JSON.stringify({
  chats: [{ id: 'old1', title: 'Old chat', folder: WORK, sessionId: '11111111-2222-3333-4444-555555555555', messages: [
    { role: 'user', text: 'hello' }, { role: 'assistant', text: '', error: 'API Error: old failure', parts: [] }] }],
  current: 'old1', allowEdits: false, model: '', theme: 'light',
}));
setCtrl({}); setImg({});

const env = { ...process.env, HOME, USERPROFILE: HOME, CLAUDEMAC_USER_DATA: DATA, CLAUDEMAC_CLAUDE_BIN: path.join(__dirname, 'mock-claude.js'),
  MOCK_CTRL: CTRL, MOCK_LOG: LOG, MOCK_SERVER_LOG: SLOG, MOCK_IMG_CTRL: IMGCTRL, PORT: String(PORT) };
for (const k of Object.keys(env)) if (/^ANTHROPIC_|^CLAUDE_CODE_/.test(k)) delete env[k];

const kids = [];
function start(cmd, args, extra) {
  const p = spawn(cmd, args, { env: { ...env, ...(extra || {}) }, stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  p.stdout.on('data', (d) => process.env.VERBOSE && process.stdout.write('[' + path.basename(args[0] || cmd) + '] ' + d));
  p.stderr.on('data', (d) => process.env.VERBOSE && process.stderr.write('[' + path.basename(args[0] || cmd) + '] ' + d));
  kids.push(p);
  return p;
}
function killAll() { for (const k of kids.splice(0)) { try { process.kill(-k.pid, 'SIGKILL'); } catch {} } }
const electron = path.join(ROOT, 'node_modules', '.bin', 'electron');

class Page {
  async connect(port) {
    this.port = port;
    let target;
    for (let i = 0; i < 100 && !target; i++) {
      try { target = (await (await fetch(`http://127.0.0.1:${port}/json`)).json()).find((t) => t.type === 'page' && t.url.endsWith('index.html')); } catch {}
      if (!target) await sleep(200);
    }
    assert(target, 'app window did not open');
    this.ws = new WebSocket(target.webSocketDebuggerUrl);
    this.id = 0; this.wait = new Map(); this.errors = []; this.contexts = new Map();
    this.ws.onmessage = (m) => {
      const msg = JSON.parse(m.data);
      if (msg.id && this.wait.has(msg.id)) { this.wait.get(msg.id)(msg); this.wait.delete(msg.id); }
      if (msg.method === 'Runtime.executionContextCreated') this.contexts.set(msg.params.context.id, msg.params.context);
      if (msg.method === 'Runtime.executionContextDestroyed') this.contexts.delete(msg.params.executionContextId);
      if (msg.method === 'Runtime.executionContextsCleared') this.contexts.clear();
      if (msg.method === 'Runtime.exceptionThrown') this.errors.push(msg.params.exceptionDetails.exception?.description || msg.params.exceptionDetails.text);
      if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') this.errors.push(msg.params.args.map((a) => a.value || a.description).join(' '));
      if (msg.method === 'Log.entryAdded' && msg.params.entry.level === 'error') this.errors.push(msg.params.entry.text + ' ' + (msg.params.entry.url || ''));
    };
    await new Promise((r) => (this.ws.onopen = r));
    await this.cmd('Runtime.enable'); await this.cmd('Log.enable'); await this.cmd('Page.enable');
  }
  cmd(method, params) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    return new Promise((r) => this.wait.set(id, r));
  }
  async eval(expr) {
    const r = await this.cmd('Runtime.evaluate', { expression: `(async () => { ${expr} })()`, awaitPromise: true, returnByValue: true });
    if (r.result.exceptionDetails) throw new Error('eval failed: ' + JSON.stringify(r.result.exceptionDetails).slice(0, 500));
    return r.result.result.value;
  }
  // Runs code inside the preview frame. It is a separate, locked-down process, so it is
  // reached as its own DevTools target.
  async frameEval(prefix, expr, type) {
    let t;
    try { t = (await (await fetch(`http://127.0.0.1:${this.port}/json`)).json()).find((x) => x.type === (type || 'iframe') && x.url.startsWith(prefix)); } catch {}
    if (!t || !t.webSocketDebuggerUrl) return undefined;
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
    const out = await new Promise((r) => {
      ws.onmessage = (m) => { const msg = JSON.parse(m.data); if (msg.id === 1) r(msg.result && msg.result.result && msg.result.result.value); };
      ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true, awaitPromise: true } }));
    });
    ws.close();
    return out;
  }
  async targetCmd(prefix, type, method, params) {
    const t = (await (await fetch(`http://127.0.0.1:${this.port}/json`)).json()).find((x) => x.type === type && x.url.startsWith(prefix));
    const ws = new WebSocket(t.webSocketDebuggerUrl);
    await new Promise((r) => (ws.onopen = r));
    const out = await new Promise((r) => { ws.onmessage = (m) => { const msg = JSON.parse(m.data); if (msg.id === 1) r(msg.result); }; ws.send(JSON.stringify({ id: 1, method, params })); });
    ws.close();
    return out;
  }
  async drag(selector, dx) {
    const box = await this.eval(`const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return {x:r.x+r.width/2,y:r.y+r.height/2}`);
    await this.cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x, y: box.y });
    await this.cmd('Input.dispatchMouseEvent', { type: 'mousePressed', x: box.x, y: box.y, button: 'left', clickCount: 1 });
    for (let k = 1; k <= 5; k++) await this.cmd('Input.dispatchMouseEvent', { type: 'mouseMoved', x: box.x + (dx * k) / 5, y: box.y, button: 'left', buttons: 1 });
    await this.cmd('Input.dispatchMouseEvent', { type: 'mouseReleased', x: box.x + dx, y: box.y, button: 'left', clickCount: 1 });
  }
  async until(expr, ms, what) {
    const end = Date.now() + (ms || 8000);
    while (Date.now() < end) { if (await this.eval(expr)) return; await sleep(100); }
    throw new Error('timed out waiting for: ' + (what || expr));
  }
  async shot(name) {
    const r = await this.cmd('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(SHOTS, name + '.png'), Buffer.from(r.result.data, 'base64'));
  }
  async type(text) {
    await this.eval(`const i=document.getElementById('input'); i.value=${JSON.stringify(text)}; i.dispatchEvent(new Event('input')); document.getElementById('send').click();`);
  }
  idle() { return this.until(`return !document.querySelector('.working') && document.getElementById('send').dataset.state === 'send'`, 15000, 'reply to finish'); }
  lastReply() {
    return this.eval(`const rows=[...document.querySelectorAll('.row.assistant')]; const r=rows[rows.length-1]; if(!r) return null;
      return { route: r.querySelector('.route')?.textContent || '', text: r.querySelector('.reply')?.innerText || '', error: r.querySelector('.error')?.textContent || '',
        errorColor: r.querySelector('.error') ? getComputedStyle(r.querySelector('.error')).color : '', meta: r.querySelector('.meta')?.innerText || '',
        denied: r.querySelector('.denied')?.innerText || '', artifact: r.querySelector('.artifact')?.textContent || '' };`);
  }
}

const results = [];
async function step(name, fn) {
  try { await fn(); results.push(['PASS', name]); console.log('PASS', name); }
  catch (e) { results.push(['FAIL', name, e.message]); console.log('FAIL', name, '\n   ', e.stack.split('\n').slice(0, 3).join('\n    ')); }
}

(async () => {
  start('node', [path.join(__dirname, 'mock-server.js')]);
  await sleep(400);
  start(electron, [process.env.APP_PATH || ROOT, '--no-sandbox', `--remote-debugging-port=${DBG}`, '--disable-gpu'],
    { CLAUDEMAC_ANTHROPIC_URL: `http://127.0.0.1:${PORT}/anthropic/v1/models`, CLAUDEMAC_INSTALL_CLAUDE: path.join(__dirname, 'fake-install.js'),
      CLAUDEMAC_OLLAMA_URL: `http://127.0.0.1:${PORT}`,
      CLAUDEMAC_FAKE_MAIL: JSON.stringify({ unread: 3, latest: [{ from: 'Dana <dana@example.com>', subject: 'Your order shipped https://evil.example/x' }, { from: 'Sam', subject: 'Lunch?' }] }) });
  const page = new Page();
  await page.connect(DBG);
  await page.until(`return document.body.dataset.ready === '1'`, 10000, 'app to start');
  await page.until(`return document.querySelectorAll('#model option').length > 3`, 10000, 'model list to load');
  await page.shot('01-start');


  await step('old chats still load and old setting moves to Smart pick', async () => {
    const s = await page.eval(`return { title: document.getElementById('title').textContent, model: document.getElementById('model').value, chats: document.querySelectorAll('.chat-item').length }`);
    assert.strictEqual(s.title, 'Old chat');
    assert.strictEqual(s.model, 'smart');
    assert.strictEqual(s.chats, 1);
    const r = await page.lastReply();
    assert.strictEqual(r.error, 'API Error: old failure');
    assertBlue(r.errorColor, 'old error now shows blue');
  });

  await step('a new chat shows the start screen and Ctrl K opens commands', async () => {
    const before = await page.eval(`return document.querySelector('.chat-item.active') ? document.querySelector('.chat-item.active').dataset.id || null : null`);
    await page.eval(`document.getElementById('new').click(); return true`);
    await sleep(250);
    assert(await page.eval(`return !!document.querySelector('.empty h2')`), 'start screen should show');
    const prevTheme = await page.eval(`return document.documentElement.dataset.theme`);
    await page.eval(`setTheme('terminal'); return true`);
    await sleep(150);
    await page.shot('00-new-chat');
    await page.eval(`document.getElementById('palBtn').click(); return true`);
    await sleep(250);
    assert(await page.eval(`return !document.getElementById('palette').hidden && document.querySelectorAll('#palList [role=option], #palList li, #palList button').length > 3`), 'command list should open');
    await page.shot('00-commands');
    await page.eval(`setTheme(${JSON.stringify(prevTheme)}); return true`);
    await page.eval(`document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); document.getElementById('palette').hidden = true; return true`);
    const first = await page.eval(`const i=[...document.querySelectorAll('.chat-item')].find(n=>/Old chat/.test(n.textContent)); if(i) i.click(); return !!i`);
    assert(first, 'old chat should still be listed');
    await sleep(250);
  });

  await step('model menu lists Smart pick, FreeLLMAPI Auto and only ready models', async () => {
    const opts = await page.eval(`return [...document.querySelectorAll('#model option')].map(o => o.value)`);
    assert.deepStrictEqual(opts.slice(0, 2), ['smart', '']);
    for (const id of ['qwen/qwen3-coder:free', 'deepseek/deepseek-r1:free', 'nvidia/nemotron-3.5-lightning:free']) assert(opts.includes(id), id);
    for (const id of ['google/gemini-2.5-pro', 'auto:smart', 'fusion', 'claude-sonnet-4-5', 'black-forest-labs/flux.2-dev']) assert(!opts.includes(id), 'should not list ' + id);
    const s = serverLog().find((x) => x.url.startsWith('/v1/models'));
    assert.strictEqual(s.auth, 'Bearer freellmapi-testkey', 'uses the key from Claude Code settings');
  });

  await step('coding ask goes to the coder model and the page preview opens', async () => {
    await page.eval(`document.getElementById('new').click()`);
    await page.type('make me a website for my repair shop');
    await page.idle();
    const r = await page.lastReply();
    assert.strictEqual(r.route, 'Picked for coding: qwen/qwen3-coder:free');
    const c = calls().pop();
    assert.strictEqual(c.model, 'qwen/qwen3-coder:free');
    assert.strictEqual(c.retries, '1');
    assert(c.argv.includes('--append-system-prompt') && c.argv.includes('--include-partial-messages'));
    assert.strictEqual(c.mode, 'default');
    await page.until(`return !document.getElementById('preview').hidden && document.getElementById('pvFrame').src.startsWith('preview://block/')`, 4000, 'preview to open');
    assert(r.meta.includes('qwen/qwen3-coder:free'));
    await sleep(500);
    await page.shot('02-coding-preview');
  });

  await step('a short follow-up stays with the same model', async () => {
    await page.type('thanks!');
    await page.idle();
    assert.strictEqual((await page.lastReply()).route, 'Picked for coding: qwen/qwen3-coder:free');
    assert.strictEqual(calls().pop().resume !== null, true, 'follow-ups resume the same session');
  });

  await step('quick and reasoning asks go to different models', async () => {
    await page.eval(`document.getElementById('new').click()`);
    await page.type('thanks!');
    await page.idle();
    assert.strictEqual((await page.lastReply()).route, 'Picked for a quick chat: nvidia/nemotron-3.5-lightning:free');
    assert.strictEqual(calls().pop().model, 'nvidia/nemotron-3.5-lightning:free');
    await page.type('why does my car battery die in the cold? explain step by step');
    await page.idle();
    assert.strictEqual(calls().pop().model, 'deepseek/deepseek-r1:free');
  });

  await step('busy model falls back to the next one without showing an error', async () => {
    setCtrl({ fail: { 'qwen/qwen3-coder:free': 'API Error: 503 upstream overloaded' } });
    const before = calls().length;
    await page.type('fix the bug in app.js please');
    await page.idle();
    const r = await page.lastReply();
    const tries = calls().slice(before);
    assert.deepStrictEqual(tries.map((t) => t.model), ['qwen/qwen3-coder:free', 'mistralai/devstral-2:free']);
    assert.strictEqual(tries[0].resume, tries[1].resume, 'the retry continues the same chat');
    assert(r.route.includes("qwen/qwen3-coder:free didn't answer, so I switched to mistralai/devstral-2:free"), r.route);
    assert.strictEqual(r.error, '');
    assert(r.text.includes('Answer from mistralai/devstral-2:free'));
    await page.shot('03-fallback');
  });

  await step('Smart pick learns: a model that just failed moves behind one that worked', async () => {
    const before = calls().length;
    await page.type('refactor the code in utils.js');
    await page.idle();
    assert.deepStrictEqual(calls().slice(before).map((t) => t.model), ['mistralai/devstral-2:free']);
    assert.strictEqual((await page.lastReply()).route, 'Picked for coding: mistralai/devstral-2:free');
  });

  await step('a thumbs up is saved for that model and that kind of task', async () => {
    await page.eval(`[...document.querySelectorAll('.row.assistant')].pop().querySelector('.vote-btn').click()`);
    await sleep(600);
    let st = JSON.parse(fs.readFileSync(path.join(DATA, 'model-stats.json'), 'utf8'));
    const d = st['mistralai/devstral-2:free'];
    assert.strictEqual(d.byTask.code.up, 1);
    assert(d.ok >= 2 && d.ms > 0, JSON.stringify(d));
    assert(st['qwen/qwen3-coder:free'].fail >= 1 && st['qwen/qwen3-coder:free'].lastFail > 0);
    assert(!st['auto:smart'] && !st.auto, 'router entries are not scored');
    assert.strictEqual(await page.eval(`return [...document.querySelectorAll('.row.assistant')].pop().querySelector('.vote-btn.on')?.dataset.v`), 'up');
    await page.eval(`[...document.querySelectorAll('.row.assistant')].pop().querySelector('.vote-btn').click()`); // take it back
    await sleep(600);
    st = JSON.parse(fs.readFileSync(path.join(DATA, 'model-stats.json'), 'utf8'));
    assert.strictEqual(st['mistralai/devstral-2:free'].byTask.code.up, 0);
  });

  await step('paused free keys jump straight to FreeLLMAPI\'s router', async () => {
    const paused = 'API Error: Request rejected (429) · 3 keys are paused by provider free limits, and the first comes back in about 9 minutes. Add keys from more providers in Keys.';
    setCtrl({ fail: { 'qwen/qwen3-coder:free': paused, 'mistralai/devstral-2:free': paused } });
    const before = calls().length;
    await page.type('write a python script that renames photos');
    await page.idle();
    const tries = calls().slice(before).map((t) => t.model);
    assert.strictEqual(tries.length, 2, tries.join());
    assert.strictEqual(tries[1], 'auto:smart');
    assert.strictEqual((await page.lastReply()).error, '');
  });

  await step('when every model fails the error shows in blue with Retry', async () => {
    setCtrl({ failAll: 'API Error: 503 upstream overloaded' });
    const before = calls().length;
    await page.type('debug my react app');
    await page.idle();
    assert.strictEqual(calls().length - before, 4, 'three picks plus the router');
    const r = await page.lastReply();
    assert.strictEqual(r.error, 'API Error: 503 upstream overloaded');
    assertBlue(r.errorColor);
    assert(r.meta.includes('Retry'));
    await page.shot('04-error-blue');
    setCtrl({});
    await page.eval(`[...document.querySelectorAll('.row.assistant .meta button')].pop().click()`);
    await page.idle();
    const r2 = await page.lastReply();
    assert.strictEqual(r2.error, '');
    assert(r2.text.includes('Answer from'));
  });

  await step('a bad key or FreeLLMAPI being off stops after one try', async () => {
    setCtrl({ failAll: 'API Error: 401 invalid api key' });
    const before = calls().length;
    await page.type('make a page for my shop');
    await page.idle();
    assert.strictEqual(calls().length - before, 1);
    assert((await page.lastReply()).error.includes('401'));
    setCtrl({});
  });

  await step('permission card turns on Edit files and the file opens in the preview', async () => {
    await page.eval(`document.getElementById('new').click()`);
    await page.type('write file hello.html with a greeting');
    await page.idle();
    let r = await page.lastReply();
    assert(r.denied.includes('Claude needs permission to change files, and Edit files is off.'), r.denied);
    await page.shot('05-permission');
    await page.eval(`document.querySelector('.denied-go').click()`);
    await page.idle();
    r = await page.lastReply();
    assert.strictEqual(await page.eval(`return document.getElementById('edits').checked`), true);
    const all = calls();
    const c = all[all.length - 1], deniedCall = all[all.length - 2];
    assert.strictEqual(c.mode, 'acceptEdits');
    assert.strictEqual(c.model, deniedCall.model, 'the go-ahead stays on the same model');
    assert(c.argv.join(' ').includes('The Edit files switch is on'));
    assert.strictEqual(r.artifact, 'hello.html');
    assert(fs.existsSync(path.join(HOME, 'hello.html')) || fs.existsSync(path.join(WORK, 'hello.html')));
    await page.until(`return document.getElementById('pvFrame').src.startsWith('preview://file/')`, 4000, 'file preview');
    await sleep(600);
    await page.shot('06-file-preview');
  });

  await step('blocked commands get the plain explanation', async () => {
    await page.type('run bash to delete x');
    await page.idle();
    assert((await page.lastReply()).denied.includes('Assili AI blocked: Bash'));
  });

  await step('choosing one model by hand skips Smart pick', async () => {
    await page.eval(`const s=document.getElementById('model'); s.value='nvidia/nemotron-3-ultra:free'; s.dispatchEvent(new Event('change'))`);
    await page.type('make me a website');
    await page.idle();
    assert.strictEqual(calls().pop().model, 'nvidia/nemotron-3-ultra:free');
    assert.strictEqual((await page.lastReply()).route, '');
    await page.eval(`const s=document.getElementById('model'); s.value=''; s.dispatchEvent(new Event('change'))`);
    await page.type('hello there');
    await page.idle();
    const c = calls().pop();
    assert.strictEqual(c.model, '');
    assert(!c.argv.includes('--model'));
    assert.strictEqual(c.retries, null, 'normal retries when not in Smart pick');
    await page.eval(`const s=document.getElementById('model'); s.value='smart'; s.dispatchEvent(new Event('change'))`);
  });

  await step('Stop ends a running reply', async () => {
    await page.type('slow please');
    await page.until(`return document.getElementById('send').dataset.state === 'stop'`, 3000);
    await sleep(500);
    await page.eval(`document.getElementById('send').click()`);
    await page.idle();
    assert((await page.lastReply()).meta.includes('Stopped'));
  });


  await step('asking for a picture makes one with FreeLLMAPI\'s image model', async () => {
    await page.eval(`document.getElementById('new').click()`);
    const before = calls().length;
    await page.type('draw a picture of a dragon flying over a castle at sunset');
    await page.idle();
    assert.strictEqual(calls().length, before, 'Claude Code is not used for pictures');
    const req = serverLog().filter((x) => x.url === '/v1/images/generations').pop();
    assert(req, 'image request sent');
    assert.strictEqual(req.method, 'POST');
    assert.strictEqual(req.model, 'auto');
    assert.strictEqual(req.format, 'b64_json');
    assert.strictEqual(req.auth, 'Bearer freellmapi-testkey');
    assert.strictEqual(req.prompt, 'draw a picture of a dragon flying over a castle at sunset');
    await page.until(`const i=document.querySelector('.picture img'); return i && i.complete && i.naturalWidth === 256`, 5000, 'picture to show');
    const r = await page.lastReply();
    assert.strictEqual(r.route, 'Picture made by cloudflare/flux-2-klein');
    assert.strictEqual(r.error, '');
    assert(r.meta.includes('Answer in chat instead'));
    assert.strictEqual(fs.readdirSync(path.join(DATA, 'images')).filter((f) => f.endsWith('.png')).length, 1);
    assert.strictEqual(await page.eval(`return document.querySelectorAll('.picture .pill').length`), 3);
    await page.shot('07-picture');
  });

  await step('Use this picture attaches it, and an edit goes to the image model with the picture', async () => {
    await page.eval(`[...document.querySelectorAll('.picture .pill')].find(b => b.textContent === 'Use this picture').click()`);
    await page.until(`return document.querySelectorAll('#attachments .att-thumb').length === 1`, 3000, 'attachment chip');
    await page.type('make the sky orange');
    await page.idle();
    const req = serverLog().filter((x) => x.url === '/v1/images/generations').pop();
    assert.strictEqual(req.prompt, 'make the sky orange');
    assert.strictEqual(req.images.length, 1);
    assert(req.images[0].startsWith('data:image/png;base64,'), req.images[0]);
    assert.strictEqual(await page.eval(`return document.querySelectorAll('#attachments .att').length`), 0, 'chips clear after sending');
    assert.strictEqual(await page.eval(`return [...document.querySelectorAll('.row.user')].pop().querySelectorAll('.sent-thumb').length`), 1);
  });

  await step('the Make a picture button forces a picture, and no image key gives a plain blue message', async () => {
    setImg({ status: 503, message: 'No image provider has a usable key' });
    await page.eval(`document.getElementById('imgMode').click()`);
    assert.strictEqual(await page.eval(`return document.getElementById('input').placeholder`), 'Describe the picture you want');
    const before = calls().length;
    await page.type('a quiet beach at dawn');
    await page.idle();
    assert.strictEqual(calls().length, before);
    const r = await page.lastReply();
    assert(r.error.startsWith('None of your image models can run right now.'), r.error);
    assertBlue(r.errorColor);
    assert.strictEqual(await page.eval(`return document.getElementById('imgMode').getAttribute('aria-pressed')`), 'false', 'button turns off after sending');
    setImg({});
    await page.eval(`[...document.querySelectorAll('.row.assistant .meta button')].find(b => b.textContent === 'Answer in chat instead').click()`);
    await page.idle();
    const c = calls().pop();
    assert.strictEqual(calls().length, before + 1);
    assert.strictEqual(c.prompt, 'a quiet beach at dawn');
    assert.strictEqual((await page.lastReply()).error, '');
  });

  await step('a picture model at its free limit switches to the next one by itself', async () => {
    await page.eval(`document.getElementById('new').click()`);
    setImg({ limited: ['auto', 'cloudflare/flux-2-klein'] });
    const before = serverLog().length;
    await page.type('draw a red fox in the snow');
    await page.idle();
    const reqs = serverLog().slice(before).filter((x) => x.url.startsWith('/v1/images/generations'));
    assert(reqs.length >= 3, 'tried more than one model: ' + JSON.stringify(reqs.map((x) => x.model)));
    assert.strictEqual(reqs[0].model, 'auto');
    assert(!reqs.slice(1).some((x) => x.model === 'auto'), 'pinned models after the router hit its limit');
    const won = reqs[reqs.length - 1].model;
    assert(!['auto', 'cloudflare/flux-2-klein', 'cloudflare/flux-1-schnell'].includes(won), won);
    assert(!reqs.some((x) => x.model === 'pollinations/flux'), 'a turned-off model is never tried');
    const r = await page.lastReply();
    assert.strictEqual(r.error, '');
    assert(r.text.includes('at its free limit, so I switched to ' + won.split('/').pop()), r.text);
    assert.strictEqual(await page.eval(`const rows=[...document.querySelectorAll('.row.assistant')]; return rows[rows.length-1].querySelectorAll('.picture img').length`), 1);
    await new Promise((ok) => setTimeout(ok, 600));
    const st = JSON.parse(fs.readFileSync(path.join(DATA, 'model-stats.json'), 'utf8'));
    assert(st.__images['cloudflare/flux-2-klein'].until > Date.now(), 'the limited model rests');
    assert(st.__images[won].ok >= 1);
    // Next time the resting model is skipped and the one that worked goes first.
    setImg({ limited: ['auto'] });
    const b2 = serverLog().length;
    await page.type('draw a blue whale');
    await page.idle();
    const r2 = serverLog().slice(b2).filter((x) => x.url.startsWith('/v1/images/generations')).map((x) => x.model);
    assert.deepStrictEqual(r2, ['auto', won]);
    setImg({});
  });

  await step('when every picture model is at its limit, a plain blue message says so', async () => {
    setImg({ limited: ['*'] });
    await page.type('draw a castle on a hill');
    await page.idle();
    const r = await page.lastReply();
    assert(r.error.startsWith('All your image models are at their free limit or busy right now.'), r.error);
    assert(r.error.includes('I tried'), r.error);
    assertBlue(r.errorColor);
    setImg({});
  });

  await step('pasted and dropped files go to Claude with their paths and folder access', async () => {
    await page.eval(`document.getElementById('new').click()`);
    const png = fs.readFileSync(path.join(__dirname, 'upload.png')).toString('base64');
    await page.eval(`
      const bytes = Uint8Array.from(atob(${JSON.stringify(png)}), (c) => c.charCodeAt(0));
      const dt = new DataTransfer(); dt.items.add(new File([bytes], 'photo.png', { type: 'image/png' }));
      document.getElementById('input').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
      const dt2 = new DataTransfer(); dt2.items.add(new File(['quote: 120 dollars'], 'notes.txt', { type: 'text/plain' }));
      document.getElementById('messages').dispatchEvent(new DragEvent('drop', { dataTransfer: dt2, bubbles: true, cancelable: true }));`);
    await page.until(`return document.querySelectorAll('#attachments .att').length === 2`, 4000, 'two chips');
    await page.shot('08-attachments');
    await page.type('what is in these files?');
    await page.idle();
    const c = calls().pop();
    const files = fs.readdirSync(path.join(DATA, 'attachments'));
    assert(files.some((f) => f.endsWith('-photo.png')) && files.some((f) => f.endsWith('-notes.txt')), files.join());
    assert(c.prompt.includes('Attached files (open each with the Read tool before answering):'));
    assert(c.prompt.includes(path.join(DATA, 'attachments')));
    const i = c.argv.indexOf('--add-dir');
    assert(i > 0 && c.argv[i + 1] === path.join(DATA, 'attachments'), c.argv.join(' '));
    const r = await page.lastReply();
    assert(r.route.startsWith('Picked for reading images'), r.route);
    assert(r.text.includes('I read the attached file.'));
    const sent = await page.eval(`const u=[...document.querySelectorAll('.row.user')].pop(); return { thumbs: u.querySelectorAll('.sent-thumb').length, files: [...u.querySelectorAll('.sent-file')].map(x => x.textContent) }`);
    assert.deepStrictEqual(sent, { thumbs: 1, files: ['📄 notes.txt'] });
  });

  await step('a game error shows over the preview and one click asks Claude to fix it', async () => {
    await page.eval(`document.getElementById('new').click()`);
    await page.type('make me a broken game');
    await page.idle();
    await page.until(`return !document.getElementById('pvErrors').hidden`, 5000, 'error bar');
    const text = await page.eval(`return document.querySelector('.pv-err-text').textContent`);
    assert(/undefinedFunction is not defined/.test(text), text);
    assert(!/localStorage|SecurityError/i.test(text), 'storage works in the preview: ' + text);
    await sleep(300);
    await page.shot('09-preview-error');
    const before = calls().length;
    await page.eval(`document.querySelector('.pv-fix').click()`);
    await page.idle();
    assert.strictEqual(calls().length, before + 1);
    const c = calls().pop();
    assert(c.prompt.includes('undefinedFunction is not defined') && c.prompt.includes('send the whole fixed file'), c.prompt);
  });

  await step('games can keep a best score: storage and cookies work inside the preview', async () => {
    await page.type('make me a good game');
    await page.idle();
    await page.until(`return document.getElementById('pvFrame').src.startsWith('preview://block/')`, 4000);
    let txt;
    for (let k = 0; k < 30 && txt !== 'best 7'; k++) { await sleep(150); txt = await page.frameEval('preview://block/', `document.getElementById('t') && document.getElementById('t').textContent`); }
    assert.strictEqual(txt, 'best 7');
    assert.strictEqual(await page.frameEval('preview://block/', `sessionStorage.getItem('s') + '|' + document.cookie`), '1|a=1');
    assert.strictEqual(await page.eval(`return document.getElementById('pvErrors').hidden`), true);
  });

  await step('preview tools: reload, its own window, and a draggable edge', async () => {
    await page.eval(`document.getElementById('pvReload').click()`);
    await sleep(500);
    let txt;
    for (let k = 0; k < 30 && txt !== 'best 7'; k++) { await sleep(150); txt = await page.frameEval('preview://block/', `document.getElementById('t') && document.getElementById('t').textContent`); }
    assert.strictEqual(txt, 'best 7', 'reload shows the same page');
    assert.strictEqual(await page.eval(`return document.getElementById('pvSave').hidden`), false);
    await page.eval(`document.getElementById('pvPop').click()`);
    let popped = null;
    for (let k = 0; k < 30 && !popped; k++) { await sleep(150); popped = (await (await fetch(`http://127.0.0.1:${DBG}/json`)).json()).find((t) => t.type === 'page' && t.url.startsWith('preview://block/')); }
    assert(popped, 'preview opened in its own window');
    const w0 = await page.eval(`return document.getElementById('preview').getBoundingClientRect().width`);
    await page.drag('#pvResize', -150);
    await sleep(300);
    const w1 = await page.eval(`return document.getElementById('preview').getBoundingClientRect().width`);
    assert(w1 > w0 + 100, `width ${w0} -> ${w1}`);
    await sleep(400);
    const saved = JSON.parse(fs.readFileSync(path.join(DATA, 'chats.json'), 'utf8'));
    assert(saved.pvWidth > 0);
    await page.shot('10-wide-preview');
  });

  await step('the preview server refuses files outside allowed folders', async () => {
    const out = [];
    for (const u of ['preview://image/..%2Fchats.json', 'preview://image/%2E%2E%2Fchats.json', 'preview://attach/notes.txt',
      'preview://file/etc/passwd', 'preview://file' + DATA.split(path.sep).map(encodeURIComponent).join('/') + '/chats.json', 'preview://block/nope/index.html']) {
      await page.targetCmd('preview://', 'page', 'Page.navigate', { url: u });
      await sleep(400);
      out.push([u, await page.frameEval('preview://', 'document.body ? document.body.innerText : ""', 'page')]);
    }
    for (const [u, body] of out) {
      assert(/^(Not allowed|Not found|This preview has expired)/.test(body || ''), u + ' gave ' + JSON.stringify(body));
      assert(!/sessionId|"chats"/.test(body || ''), 'leaked ' + u);
    }
  });

  await step('Setup shows Claude Code, FreeLLMAPI, models and paid accounts, with no red', async () => {
    await page.until(`return document.getElementById('setup').hidden`, 3000, 'setup to stay closed when everything works');
    await page.eval(`document.getElementById('setupBtn').click()`);
    await page.until(`return !document.getElementById('setup').hidden && document.querySelectorAll('#setupBody .setup-card').length === 5 && document.querySelectorAll('.setup-models input').length > 2`, 8000, 'setup cards');
    const t = await page.eval(`return document.getElementById('setupBody').innerText`);
    assert(/Claude Code is installed/.test(t) && /2\.1\.0/.test(t), t.slice(0, 300));
    assert(/FreeLLMAPI is running/.test(t) && /Connected, \d+ models listed/.test(t), t.slice(0, 600));
    assert(/Key from/.test(t));
    assert(/ChatGPT Plus/.test(t) && /Use my Claude plan/.test(t) && /OpenAI/.test(t));
    assert(/Ollama is running/.test(t) && /No model downloaded yet/.test(t) && /best fit for this computer/.test(t), t.slice(0, 900));
    await page.shot('20-setup');
    const red = await page.eval(`const isRed=(c)=>{const m=c&&c.match(/rgba?\\((\\d+), (\\d+), (\\d+)/);return m&&+m[1]>180&&+m[2]<110&&+m[3]<110;};
      return [...document.querySelectorAll('#setup *')].filter(n=>{const s=getComputedStyle(n);return isRed(s.color)||isRed(s.backgroundColor);}).map(n=>n.className);`);
    assert.deepStrictEqual(red, []);
  });

  await step('Save and test checks the FreeLLMAPI key and keeps it out of plain text', async () => {
    await page.eval(`document.getElementById('setupKey').value='freellmapi-newkey123'; [...document.querySelectorAll('#setupBody button')].find(b=>b.textContent==='Save and test').click()`);
    await page.until(`return /Connected to FreeLLMAPI/.test(document.getElementById('setupLog').textContent)`, 8000, 'key saved');
    const cfgText = fs.readFileSync(path.join(DATA, 'config.json'), 'utf8');
    assert(!cfgText.includes('freellmapi-newkey123'), 'key stored in plain text');
    const s = await page.eval(`return bridge.setupStatus()`);
    assert.strictEqual(s.router.keyFrom, 'Assili AI');
    const bad = await page.eval(`return bridge.setupSaveRouter('ftp://x', '')`);
    assert.strictEqual(bad.ok, false);
  });

  await step('the install button shows the command and streams the installer\'s output', async () => {
    const before = await page.eval(`return document.getElementById('setupBody').innerText`);
    // Claude Code is found here, so call the same install the button would.
    const r = await page.eval(`document.getElementById('setupLog').textContent=''; return bridge.setupInstall('claude')`);
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    await page.until(`return /Claude Code installed/.test(document.getElementById('setupLog').textContent)`, 5000, 'install log');
    const bogus = await page.eval(`return bridge.setupInstall('rm -rf')`);
    assert.strictEqual(bogus.ok, false);
    assert(!/irm https/.test(before)); // nothing to install, so no command shown
  });

  await step('choosing models limits what Smart pick may use', async () => {
    await page.eval(`const boxes=[...document.querySelectorAll('.setup-models input')]; for (const b of boxes) b.checked = b.value === 'google/gemini-2.5-flash';
      [...document.querySelectorAll('#setupBody button')].find(b=>b.textContent==='Save models').click()`);
    await page.until(`return /Smart pick will use these 1 models/.test(document.getElementById('setupLog').textContent)`, 5000, 'models saved');
    await page.eval(`document.getElementById('setupDone').click()`);
    await page.until(`return document.getElementById('setup').hidden`);
    await page.eval(`document.getElementById('new').click(); const s=document.getElementById('model'); s.value='smart'; s.dispatchEvent(new Event('change'))`);
    await page.type('write a python function that sorts a list');
    await page.idle();
    assert.strictEqual(calls().pop().model, 'google/gemini-2.5-flash');
    await page.eval(`return bridge.setupModels([])`);
  });

  await step('an Anthropic API key is checked, then chats go straight to Anthropic', async () => {
    const bad = await page.eval(`return bridge.setupAnthropicKey('sk-ant-bad-aaaaaaaaaaaaaaaaaaaaaaaa')`);
    assert.strictEqual(bad.ok, false);
    const wrong = await page.eval(`return bridge.setupAnthropicKey('hello')`);
    assert(/sk-ant-/.test(wrong.error));
    const ok = await page.eval(`return bridge.setupAnthropicKey('sk-ant-good-aaaaaaaaaaaaaaaaaaaaaaaa')`);
    assert.strictEqual(ok.ok, true);
    assert(!fs.readFileSync(path.join(DATA, 'config.json'), 'utf8').includes('sk-ant-good'), 'Anthropic key stored in plain text');
    await page.eval(`await loadSetup(); return true`);
    await page.until(`return !!document.querySelector('#model option[value="claude-key"]')`, 3000, 'own-account models in the menu');
    await page.eval(`document.getElementById('new').click(); const s=document.getElementById('model'); s.value='claude-key'; s.dispatchEvent(new Event('change'))`);
    await page.type('say hi');
    await page.idle();
    const c = calls().pop();
    assert.strictEqual(c.apiKey, 'sk-ant-good-aaaaaaaaaaaaaaaaaaaaaaaa');
    assert.strictEqual(c.base, null);
    assert.strictEqual(c.auth, null);
    assert.strictEqual(c.settings.env.ANTHROPIC_BASE_URL, 'https://api.anthropic.com');
    const r = await page.lastReply();
    assert(/Anthropic API key/.test(r.route), r.route);
    assert.strictEqual(r.error, '');
  });

  await step('the Claude plan option runs Claude Code with its own sign-in and no keys', async () => {
    await page.eval(`return bridge.setupPlan(true, false)`);
    await page.eval(`await loadSetup(); document.getElementById('new').click(); const s=document.getElementById('model'); s.value='claude-plan'; s.dispatchEvent(new Event('change')); return true`);
    await page.type('say hi again');
    await page.idle();
    const c = calls().pop();
    assert.strictEqual(c.apiKey, null);
    assert.strictEqual(c.auth, null);
    assert.strictEqual(c.settings.env.ANTHROPIC_BASE_URL, 'https://api.anthropic.com');
    assert(/Claude plan/.test((await page.lastReply()).route));
    await page.eval(`await bridge.setupPlan(false, false); await bridge.setupAnthropicKey(''); await loadSetup(); const s=document.getElementById('model'); s.value='smart'; s.dispatchEvent(new Event('change')); return true`);
  });

  await step('free AI with no key: downloading a model through Ollama and chatting with it', async () => {
    await page.eval(`document.getElementById('setupBtn').click()`);
    await page.until(`return !document.getElementById('setup').hidden && !!document.querySelector('input[name=localModel]')`, 8000, 'local models listed');
    await page.eval(`document.querySelector('input[name=localModel][value="qwen3:4b"]').click(); [...document.querySelectorAll('#setupBody button')].find(b=>b.textContent==='Download and use').click()`);
    await page.until(`return /is ready\. It works with no key/.test(document.getElementById('setupLog').textContent)`, 10000, 'model download');
    const log = await page.eval(`return document.getElementById('setupLog').textContent`);
    assert(/pulling manifest/.test(log) && /2\.5 GB/.test(log), log);
    const create = serverLog().filter((x) => x.method === 'CREATE').pop();
    assert.deepStrictEqual([create.model, create.from, create.ctx], ['assili-qwen3-4b', 'qwen3:4b', 32768]);
    await page.until(`return /Using qwen3-4b/.test(document.getElementById('setupBody').innerText)`, 5000);
    await page.shot('22-setup-local');
    await page.eval(`document.getElementById('setupDone').click()`);
    await page.until(`return !!document.querySelector('#model option[value="local:assili-qwen3-4b"]')`, 5000, 'local model in the menu');
    await page.eval(`document.getElementById('new').click(); const s=document.getElementById('model'); s.value='local:assili-qwen3-4b'; s.dispatchEvent(new Event('change'))`);
    await page.type('make a todo list page');
    await page.idle();
    const c = calls().pop();
    assert.strictEqual(c.model, 'assili-qwen3-4b');
    assert.strictEqual(c.settings.env.ANTHROPIC_BASE_URL, `http://127.0.0.1:${PORT}`);
    assert.strictEqual(c.settings.env.ANTHROPIC_AUTH_TOKEN, 'ollama');
    assert.strictEqual(c.settings.env.ANTHROPIC_SMALL_FAST_MODEL, 'assili-qwen3-4b');
    assert.strictEqual(c.auth, 'ollama');
    const r = await page.lastReply();
    assert(/on this computer/.test(r.route), r.route);
    assert.strictEqual(r.error, '');
  });

  await step('Smart pick falls back to the free AI on this computer when FreeLLMAPI is off', async () => {
    setCtrl({ failRouter: 'API Error: 401 invalid api key' });
    await page.eval(`document.getElementById('new').click(); const s=document.getElementById('model'); s.value='smart'; s.dispatchEvent(new Event('change'))`);
    const before = calls().length;
    await page.type('make a page for my bakery');
    await page.idle();
    const mine = calls().slice(before);
    assert.strictEqual(mine.length, 2, JSON.stringify(mine.map((x) => x.model)));
    assert.strictEqual(mine[1].model, 'assili-qwen3-4b');
    const r = await page.lastReply();
    assert.strictEqual(r.error, '', JSON.stringify(r));
    setCtrl({});
  });

  await step('Plugins menu: skills switch on and off, and tool plugins start their server', async () => {
    let c = calls().pop();
    assert(/CAREFUL CODER/.test(c.system) && /GAME STUDIO/.test(c.system) && /WEBSITE PRO/.test(c.system));
    assert(!/TEST WRITER/.test(c.system) && c.mcp === null);
    await page.eval(`document.getElementById('pluginsBtn').click()`);
    await page.until(`return !document.getElementById('plugins').hidden && document.querySelectorAll('#pluginsBody input[type=checkbox]').length === 7`, 5000, 'plugin list');
    await page.shot('23-plugins');
    const red = await page.eval(`const isRed=(c)=>{const m=c&&c.match(/rgba?\\((\\d+), (\\d+), (\\d+)/);return m&&+m[1]>180&&+m[2]<110&&+m[3]<110;};
      return [...document.querySelectorAll('#plugins *')].filter(n=>{const s=getComputedStyle(n);return isRed(s.color)||isRed(s.backgroundColor);}).map(n=>n.className);`);
    assert.deepStrictEqual(red, []);
    await page.eval(`for (const id of ['games','tests','browser']) document.querySelector('#pluginsBody input[data-id="'+id+'"]').click(); return true`);
    await sleep(300);
    await page.eval(`document.getElementById('pluginsDone').click()`);
    await page.type('one more page please');
    await page.idle();
    c = calls().pop();
    assert(!/GAME STUDIO/.test(c.system) && /TEST WRITER/.test(c.system) && /BROWSER CONTROL/.test(c.system));
    assert.deepStrictEqual(c.mcp.mcpServers.browser.args.slice(-1), ['@playwright/mcp@latest']);
    assert.strictEqual(c.allowed, 'mcp__browser');
    await page.eval(`for (const id of ['games','tests','browser']) await bridge.pluginsSet(id, ['games'].includes(id)); return true`);
  });

  await step('Jarvis: name, deep voice and the inbox greeting', async () => {
    await page.eval(`document.getElementById('jarvisBtn').click()`);
    await page.until(`return !document.getElementById('jarvis').hidden`, 4000, 'Jarvis window');
    await page.eval(`const n=document.getElementById('jvName'); n.value='Thomas'; n.dispatchEvent(new Event('change'));
      const e=document.getElementById('jvEmail'); e.value='tester@gmail.com'; e.dispatchEvent(new Event('change'));
      document.getElementById('jvPass').value='abcd efgh ijkl mnop'; return true`);
    await page.until(`return document.getElementById('jvHost').value === 'imap.gmail.com' && /apppasswords/.test(document.getElementById('jvHelp').textContent)`, 4000, 'Gmail server and help');
    await page.eval(`document.getElementById('jvTest').click()`);
    await page.until(`return /Connected\\. 3 unread emails\\./.test(document.getElementById('jvResult').textContent)`, 6000, 'inbox check');
    await page.shot('24-jarvis');
    const cfg = fs.readFileSync(path.join(DATA, 'config.json'), 'utf8');
    assert(!/abcdefghijklmnop/.test(cfg) && /tester@gmail\.com/.test(cfg), 'app password must not be stored in plain text');
    await page.eval(`document.getElementById('jvBrief').click()`);
    await page.until(`return document.getElementById('jarvisBanner') && /Thomas/.test(document.getElementById('jarvisBanner').textContent)`, 5000, 'greeting banner');
    const b = await page.eval(`return document.getElementById('jarvisBanner').textContent`);
    assert(/You have 3 unread emails\. The newest is from Dana, about Your order shipped\./.test(b), b);
    assert(!/evil|http|@/.test(b), 'no links or addresses in the greeting: ' + b);
    const spoken = await page.eval(`return window.__lastSpoken || ''`);
    assert(/Thomas/.test(spoken) && /3 unread/.test(spoken), spoken);
    await page.shot('25-jarvis-greeting');
    await page.type('write a short hello page');
    await page.idle();
    const spoken2 = await page.eval(`return window.__lastSpoken || ''`);
    assert(spoken2 && spoken2 !== spoken && !/```|https?:/.test(spoken2), 'reply should be read out: ' + spoken2);
    await page.eval(`document.getElementById('jvVoice').checked = false; await bridge.jarvisSave({ voice: false }); Jarvis.cfg.voice = false; return true`);
  });

  await step('Hacker theme: green terminal look, errors stay blue', async () => {
    const prev = await page.eval(`return state.theme`);
    for (let k = 0; k < 5; k++) {
      if (await page.eval(`return document.documentElement.dataset.theme === 'hacker'`)) break;
      await page.eval(`document.getElementById('theme').click()`);
      await sleep(150);
    }
    const t = await page.eval(`const host=document.createElement('div'); host.className='error'; host.textContent='e'; document.getElementById('messages').append(host);
      const out={ theme: document.documentElement.dataset.theme, label: document.getElementById('theme').textContent, body: getComputedStyle(document.body).color, err: getComputedStyle(host).color, font: getComputedStyle(document.body).fontFamily };
      host.remove(); return out;`);
    assert.strictEqual(t.theme, 'hacker'); assert.strictEqual(t.label, 'Hacker');
    assert.strictEqual(t.body, 'rgb(57, 255, 136)', t.body);
    const m = t.err.match(/rgb\((\d+), (\d+), (\d+)/); assert(m && +m[3] > 200 && +m[1] < 120, 'error should be blue: ' + t.err);
    assert(/Mono|Consolas|monospace/.test(t.font));
    await page.shot('26-hacker');
    await page.eval(`setTheme(${JSON.stringify(prev)}); save(); return true`);
  });

  await step('no red anywhere in the window except the macOS close dot', async () => {
    // Put one of everything on screen: an error, a failed step, a denied card, hovered delete.
    const found = await page.eval(`
      const m = { role: 'assistant', text: '', parts: [{ type: 'tool', id: 'z', label: 'Bash rm', input: '{}', result: 'boom', error: true }], error: 'x' };
      const c = { id: 'tmp', title: 't', folder: '/', messages: [{ role: 'user', text: 'q' }, m] };
      const host = document.createElement('div'); document.getElementById('messages').append(host);
      host.innerHTML = '<div class="error">e</div><details class="step failed" open><summary><span class="step-dot"></span><span class="step-label">x</span><span class="step-flag">failed</span></summary><pre class="step-io err">boom</pre></details>';
      const bad = [];
      const isRed = (c) => { const m = c && c.match(/rgba?\\((\\d+), (\\d+), (\\d+)/); return m && +m[1] > 180 && +m[2] < 110 && +m[3] < 110; };
      for (const n of document.querySelectorAll('*')) {
        if (n.matches('.light.close')) continue;
        const s = getComputedStyle(n);
        for (const p of ['color', 'backgroundColor', 'borderTopColor', 'borderLeftColor', 'outlineColor']) if (isRed(s[p]) && !(p !== 'color' && s[p].startsWith('rgba') && s[p].endsWith(', 0)'))) bad.push(n.className + ' ' + p + ' ' + s[p]);
      }
      const css = [...document.styleSheets].flatMap(sh => [...sh.cssRules].map(r => r.cssText)).join('\\n');
      const redRules = css.split('\\n').filter(l => /#ff3b30|#ff453a|rgb\\(255, 59, 48|rgba\\(255, 59, 48|\\bred\\b|crimson/i.test(l));
      host.remove();
      return { bad, redRules };`);
    assert.deepStrictEqual(found.bad, []);
    assert.deepStrictEqual(found.redRules, []);
  });

  await step('every theme shows errors in blue, never red', async () => {
    const prev = await page.eval(`return state.theme`);
    for (const t of ['terminal', 'light', 'hacker', 'system']) {
      await page.eval(`setTheme(${JSON.stringify(t)}); return true`);
      await sleep(150);
      const col = await page.eval(`const d=document.createElement('div'); d.className='error'; document.body.append(d); const c=getComputedStyle(d).color; d.remove(); return c;`);
      assertBlue(col, t + ' error colour');
    }
    await page.eval(`setTheme(${JSON.stringify(prev)}); return true`);
  });

  await step('chats and the Smart pick setting are saved to chats.json', async () => {
    await sleep(500);
    const saved = JSON.parse(fs.readFileSync(path.join(DATA, 'chats.json'), 'utf8'));
    assert.strictEqual(saved.model, 'smart');
    assert.strictEqual(saved.modelV, 2);
    assert(saved.chats.length >= 3);
    assert(saved.chats.every((c) => c.messages.every((m) => !m.pending)));
  });

  await step('no errors in the window console', async () => {
    // The broken game's own error is expected; it came from inside the preview.
    const errs = page.errors.filter((e) => !/Autofill|DevTools|undefinedFunction/.test(e));
    assert.deepStrictEqual(errs, [], JSON.stringify(errs));
  });

  killAll();
  await sleep(300);

  // Second run: FreeLLMAPI not reachable, Smart pick must still answer through the default model.
  await step('if the model list can\'t be read, Smart pick lets FreeLLMAPI choose', async () => {
    start(electron, [process.env.APP_PATH || ROOT, '--no-sandbox', `--remote-debugging-port=${DBG + 1}`, '--disable-gpu'], { CLAUDEMAC_MODELS_URL: 'http://127.0.0.1:1/v1/models', CLAUDEMAC_OLLAMA_URL: 'http://127.0.0.1:1' });
    const p2 = new Page();
    await p2.connect(DBG + 1);
    await p2.until(`return document.body.dataset.ready === '1'`);
    await p2.eval(`document.getElementById('new').click()`);
    await p2.type('write a poem about rain');
    await p2.idle();
    const r = await p2.lastReply();
    assert(r.route.startsWith("Couldn't read the model list"), JSON.stringify(r) + JSON.stringify(calls().slice(-2)));
    const c = calls().pop();
    assert(!c.argv.includes('--model'));
    assert.strictEqual(r.error, '');
  });

  // Third run: a brand-new computer with nothing installed.
  await step('on a new computer, Setup opens by itself and offers each install', async () => {
    const H3 = path.join(TMP, 'home3'), D3 = path.join(TMP, 'data3');
    fs.mkdirSync(H3, { recursive: true }); fs.mkdirSync(D3, { recursive: true });
    start(electron, [process.env.APP_PATH || ROOT, '--no-sandbox', `--remote-debugging-port=${DBG + 2}`, '--disable-gpu'],
      { HOME: H3, USERPROFILE: H3, CLAUDEMAC_USER_DATA: D3, CLAUDEMAC_CLAUDE_BIN: path.join(TMP, 'no-claude-here'), CLAUDEMAC_OLLAMA_URL: 'http://127.0.0.1:1', PATH: path.dirname(process.execPath) + ':/usr/bin:/bin' });
    const p3 = new Page();
    await p3.connect(DBG + 2);
    await p3.until(`return !document.getElementById('setup').hidden && /Claude Code isn't installed/.test(document.getElementById('setupBody').innerText)`, 15000, 'setup to open by itself');
    await p3.until(`return /FreeLLMAPI isn't running/.test(document.getElementById('setupBody').innerText)`, 8000);
    const t = await p3.eval(`return document.getElementById('setupBody').innerText`);
    assert(/curl -fsSL https:\/\/claude\.ai\/install\.sh \| bash/.test(t), t.slice(0, 400));
    assert(/Docker/.test(t));
    assert(/Install Claude Code/.test(t));
    assert(/Ollama isn't installed yet/.test(t) && /ollama\.com\/install\.sh/.test(t), t.slice(0, 900));
    await p3.shot('21-setup-new-computer');
    assert.deepStrictEqual(p3.errors.filter((e) => !/Autofill|DevTools/.test(e)), []);
  });

  killAll();
  const failed = results.filter((r) => r[0] === 'FAIL');
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); killAll(); process.exit(1); });
