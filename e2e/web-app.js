// End-to-end test for the phone web version (website/app). Runs it in Electron at
// phone size against mock AI services, so no real keys or network are used.
// Usage: xvfb-run -a npx electron e2e/web-app.js
const { app, BrowserWindow, protocol, session } = require('electron');
const http = require('http');
const fs = require('fs');
const path = require('path');
const assert = require('assert');

const SITE = path.resolve(__dirname, '..', 'website');
const SHOTS = path.resolve(__dirname, 'shots', 'web');
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = []; const seen = []; const consoleErrors = [];
let mode = { free: 'ok', claude: 'ok' };

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.join(SITE, p);
  if (!f.startsWith(SITE) || !fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
  res.writeHead(200, { 'content-type': TYPES[path.extname(f)] || 'application/octet-stream' });
  fs.createReadStream(f).pipe(res);
});

const GAME = '```html\n<!doctype html><html><head><title>Snake</title></head><body><canvas id="c"></canvas><p id="ok">game running</p><script>document.title="Snake ready"</script></body></html>\n```';
const BROKEN = '```html\n<!doctype html><html><head><title>Broken</title></head><body><script>undefinedThing()</script></body></html>\n```';
function sse(chunks, type = 'openai') {
  const lines = chunks.map((c) => (type === 'openai'
    ? `data: ${JSON.stringify({ choices: [{ delta: { content: c } }] })}\n\n`
    : `event: content_block_delta\ndata: ${JSON.stringify({ type: 'content_block_delta', delta: { type: 'text_delta', text: c } })}\n\n`));
  if (type === 'openai') lines.push('data: [DONE]\n\n');
  else lines.push(`data: ${JSON.stringify({ type: 'message_stop' })}\n\n`);
  return lines.join('');
}
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS', 'access-control-expose-headers': 'retry-after' };
const reply = (body, status = 200, type = 'application/json', extra = {}) => new Response(body, { status, headers: { 'content-type': type, ...CORS, ...extra } });

async function mock(req) {
  const u = new URL(req.url);
  const headers = Object.fromEntries(req.headers.entries());
  const body = req.method === 'POST' ? await req.text() : '';
  seen.push({ host: u.host, path: u.pathname, search: u.search, method: req.method, headers, body });
  if (req.method === 'OPTIONS') return reply('', 204);
  const last = () => { try { const j = JSON.parse(body); const m = j.messages.filter((x) => x.role === 'user').pop(); return m ? m.content : ''; } catch { return ''; } };
  if (u.host === 'text.pollinations.ai') {
    if (u.pathname === '/models') return reply(JSON.stringify([{ name: 'openai', description: 'GPT-OSS 20B' }]));
    if (mode.free === 'limit') return reply(JSON.stringify({ error: 'limit' }), 429, 'application/json', { 'retry-after': '40' });
    if (mode.free === 'needkey') return reply(JSON.stringify({ error: 'key required' }), 401);
    const q = last();
    const text = /broken/i.test(q) ? `Here you go.\n\n${BROKEN}` : /snake|game/i.test(q) ? `Here is your **snake game**.\n\n${GAME}\n\nTap Run to play.` : 'Hello from the free AI.';
    return reply(sse(text.match(/[\s\S]{1,12}/g)), 200, 'text/event-stream');
  }
  if (u.host === 'gen.pollinations.ai') {
    if (u.pathname === '/v1/models') return reply(JSON.stringify({ data: [{ id: 'mistral' }, { id: 'openai' }] }));
    const good = headers.authorization === 'Bearer pk_good' || u.searchParams.get('key') === 'pk_good';
    if (!good) return reply(JSON.stringify({ error: { message: 'invalid key' } }), 401);
    if (u.pathname.startsWith('/image/')) return reply(fs.readFileSync(path.join(SITE, 'app', 'icon-192.png')), 200, 'image/png');
    if (/"max_tokens":5/.test(body)) return reply(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }));
    return reply(sse(['Hello from Pollinations ', 'with your free key.']), 200, 'text/event-stream');
  }
  if (u.host === 'image.pollinations.ai') return reply(fs.readFileSync(path.join(SITE, 'app', 'icon-192.png')), 200, 'image/png');
  if (u.host === 'api.anthropic.com') {
    if (headers['x-api-key'] !== 'sk-ant-good') return reply(JSON.stringify({ error: { message: 'invalid x-api-key' } }), 401);
    if (u.pathname === '/v1/models') return reply(JSON.stringify({ data: [
      { id: 'claude-haiku-9-1', created_at: '2026-10-01T00:00:00Z' }, { id: 'claude-sonnet-9-1', created_at: '2026-10-01T00:00:00Z' },
      { id: 'claude-sonnet-8-0', created_at: '2026-01-01T00:00:00Z' }, { id: 'claude-opus-9-1', created_at: '2026-10-01T00:00:00Z' }] }));
    return reply(sse(['Claude here. ', 'Your answer.'], 'anthropic'), 200, 'text/event-stream');
  }
  if (u.host === 'openrouter.ai') {
    if (u.pathname === '/api/v1/models') return reply(JSON.stringify({ data: [{ id: 'qwen/qwen3-coder:free', created: 2 }, { id: 'meta-llama/llama-4:free', created: 1 }, { id: 'openai/gpt-x', created: 3 }] }));
    if (u.pathname === '/api/v1/key') return reply(JSON.stringify({ data: {} }), headers.authorization === 'Bearer sk-or-good' ? 200 : 401);
    if (headers.authorization !== 'Bearer sk-or-good') return reply('{}', 401);
    return reply(sse(['OpenRouter free model here.']), 200, 'text/event-stream');
  }
  return reply('not mocked', 404, 'text/plain');
}

async function step(name, fn) {
  try { await fn(); results.push(['ok', name]); console.log('ok  ', name); } catch (e) { results.push(['FAIL', name, e.message]); console.log('FAIL', name, '\n     ', e.message); }
}

app.whenReady().then(async () => {
  protocol.handle('https', mock);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/app/`;
  const win = new BrowserWindow({ width: 390, height: 844, show: true, webPreferences: { sandbox: true } });
  win.webContents.setUserAgent('Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Mobile Safari/537.36');
  win.webContents.on('console-message', (e) => { const lvl = e.level ?? e; if (lvl === 'error' || lvl === 3) consoleErrors.push(e.message); });
  const js = (code) => win.webContents.executeJavaScript(code);
  const shot = async (n) => { for (let i = 0; i < 5; i++) { try { fs.writeFileSync(path.join(SHOTS, `${n}.png`), (await win.webContents.capturePage()).toPNG()); return; } catch (e) { if (i === 4) throw e; await sleep(400); } } };
  const waitFor = async (code, ms = 15000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await js(code)) return; await sleep(150); } throw new Error(`timed out waiting for: ${code}`); };
  const sendText = (t) => js(`(()=>{const i=document.querySelector('#input');i.value=${JSON.stringify(t)};document.querySelector('#composer').requestSubmit()})()`);
  const idle = () => waitFor(`!document.querySelector('#sendBtn').classList.contains('stop')`, 30000);
  const lastAi = () => js(`(()=>{const m=[...document.querySelectorAll('.msg.ai')].pop();return m?{who:m.querySelector('.who span').textContent,text:m.querySelector('.body').innerText,notes:[...m.querySelectorAll('.note')].map(n=>n.textContent),html:m.querySelector('.body').innerHTML}:null})()`);

  await win.loadURL(base);
  await sleep(600);

  await step('Opens at phone size with the terminal look and a greeting', async () => {
    const r = await js(`({theme:document.documentElement.dataset.theme, empty:!document.querySelector('#empty').hidden, hello:document.querySelector('#hello').textContent, banner:!document.querySelector('#banner').hidden, w:innerWidth})`);
    assert.strictEqual(r.theme, 'terminal'); assert.ok(r.empty); assert.ok(!r.banner, 'no second greeting on the start screen'); assert.match(r.hello, /What are we building today\?/); assert.ok(r.w <= 400);
    await shot('01-start');
  });

  await step('First open goes through setup: name, pick an AI, connect and test a key', async () => {
    const q = (sel) => js(`!document.querySelector(${JSON.stringify(sel)}).hidden`);
    assert.ok(await q('#setup'), 'setup shows on first open');
    assert.ok(await js(`document.querySelector('#intro').hidden`), 'welcome waits until setup is done');
    await shot('s1-name');
    await js(`document.querySelector('#setupName').value='Thomas';document.querySelector('#setupNext1').click()`); await sleep(450);
    assert.ok(await js(`document.querySelector('#setupNext2').disabled`), 'needs a choice first');
    await js(`document.querySelector('[data-opt="pollinations"]').click()`); await sleep(100);
    await shot('s2-choose');
    await js(`document.querySelector('#setupNext2').click()`); await sleep(450);
    await js(`document.querySelector('#setupFields input').value='pk_wrong';document.querySelector('#setupTest').click()`);
    await waitFor(`document.querySelector('#setupResult').classList.contains('bad')`);
    assert.match(await js(`document.querySelector('#setupResult').textContent`), /didn’t accept that key/);
    await shot('s3-bad-key');
    await js(`document.querySelector('#setupFields input').value='pk_good';document.querySelector('#setupTest').click()`);
    await waitFor(`!document.querySelector('.setup-step[data-step="4"]').hidden`);
    assert.match(await js(`document.querySelector('#setupDoneTitle').textContent`), /You’re all set, Thomas\./);
    await shot('s4-done');
    await js(`document.querySelector('#setupFinish').click()`); await sleep(500);
    assert.ok(await js(`document.querySelector('#setup').hidden`), 'setup closed');
    const st = await js(`JSON.parse(localStorage.getItem('assili.settings'))`);
    assert.strictEqual(st.setupDone, true); assert.strictEqual(st.keys.pollinations, 'pk_good'); assert.strictEqual(st.name, 'Thomas');
  });

  await step('Startup animation shows a Jarvis welcome, then closes on a tap', async () => {
    await sleep(2600);
    const r = await js(`({open:!document.querySelector('#intro').hidden, title:document.querySelector('#introTitle').textContent})`);
    assert.ok(r.open, 'intro is showing'); assert.match(r.title, /^Welcome, Thomas\./);
    await shot('00-intro');
    await js(`document.querySelector('#intro').click()`); await sleep(200);
    await js(`document.querySelector('#intro').click()`); await sleep(600);
    assert.ok(await js(`document.querySelector('#intro').hidden`), 'intro closed');
  });

  await step('Welcome lists what happened while you were away, and says just Welcome, name when nothing did', async () => {
    await js(`(()=>{window.__assili.S.name='Thomas';window.__assili.addAway('Finished my reply in "Snake game"','chat');window.__assili.showIntro()})()`);
    await sleep(3000);
    const r = await js(`({title:document.querySelector('#introTitle').textContent, items:[...document.querySelectorAll('#introList li')].map(l=>l.textContent)})`);
    assert.match(r.title, /^Welcome back, Thomas\./); assert.deepStrictEqual(r.items, ['Finished my reply in "Snake game"']);
    await shot('00-intro-away');
    await js(`window.__assili.closeIntro()`); await sleep(500);
    await js(`window.__assili.showIntro()`); await sleep(3000);
    const r2 = await js(`({title:document.querySelector('#introTitle').textContent, n:document.querySelectorAll('#introList li').length})`);
    assert.match(r2.title, /^Welcome, Thomas\./); assert.strictEqual(r2.n, 0);
    await js(`window.__assili.closeIntro();window.__assili.S.name=''`); await sleep(500);
  });

  await step('Plus button opens a menu, and Make a picture turns on picture mode', async () => {
    await js(`document.querySelector('#plusBtn').click()`); await sleep(250);
    assert.ok(await js(`!document.querySelector('#plusMenu').hidden`), 'menu open');
    await shot('00-plus-menu');
    await js(`document.querySelector('#plusMenu [data-act="picture"]').click()`); await sleep(250);
    const r = await js(`({menu:!document.querySelector('#plusMenu').hidden, chip:!document.querySelector('#modeRow').hidden, pressed:document.querySelector('#picBtn').getAttribute('aria-pressed'), ph:document.querySelector('#input').placeholder})`);
    assert.ok(!r.menu); assert.ok(r.chip); assert.strictEqual(r.pressed, 'true'); assert.strictEqual(r.ph, 'Describe the picture');
    await shot('00-picture-mode');
    await js(`document.querySelector('#picBtn').click()`); await sleep(150);
    assert.ok(await js(`document.querySelector('#modeRow').hidden`), 'chip off');
  });

  await step('With a free Pollinations key, chat and pictures use the key with no waiting', async () => {
    await sendText('Hi there');
    await idle();
    const a = await lastAi();
    assert.match(a.text, /Hello from Pollinations with your free key/);
    const post = seen.filter((s) => s.host === 'gen.pollinations.ai' && s.path === '/v1/chat/completions' && !/"max_tokens":5/.test(s.body)).pop();
    assert.ok(post, 'went to gen.pollinations.ai'); assert.strictEqual(post.headers.authorization, 'Bearer pk_good');
    assert.strictEqual(JSON.parse(post.body).model, 'openai');
    await js(`window.__assili.setPicture(true)`); await sendText('a neon fox'); await idle();
    const src = await js(`(()=>{const i=[...document.querySelectorAll('.msg.ai img')].pop();return i&&i.src})()`);
    assert.match(src || '', /^https:\/\/gen\.pollinations\.ai\/image\/a%20neon%20fox\?.*key=pk_good/);
    await shot('11-with-key');
    await js(`(()=>{window.__assili.S.keys.pollinations='';localStorage.setItem('assili.settings',JSON.stringify(window.__assili.S));localStorage.setItem('assili.picLast','0')})()`);
    await js(`document.querySelector('#newBtn').click()`);
  });

  await step('With no key, a free AI that now needs a key says so and points to setup', async () => {
    mode.free = 'needkey';
    await js(`localStorage.setItem('assili.freeLast','0')`);
    await sendText('Tell me a fact'); await idle();
    const a = await lastAi();
    assert.ok(a.notes.some((n) => /asks for a free key.*Set up AI/.test(n)), JSON.stringify(a.notes));
    mode.free = 'ok';
    await js(`document.querySelector('#newBtn').click()`);
  });

  await step('Free AI with no key answers and shows a Run button for the game', async () => {
    await js(`localStorage.setItem('assili.freeLast','0')`);
    await sendText('Make a snake game I can play with touch');
    await idle();
    const a = await lastAi();
    assert.match(a.who, /Free AI/); assert.match(a.text, /snake game/); assert.ok(a.html.includes('data-act="run"'), 'run button');
    assert.ok(!a.html.includes('<script>document.title'), 'code is escaped, not injected');
    const post = seen.filter((s) => s.host === 'text.pollinations.ai' && s.method === 'POST').pop();
    const b = JSON.parse(post.body);
    assert.strictEqual(b.model, 'openai'); assert.ok(b.stream); assert.strictEqual(b.messages[0].role, 'system'); assert.ok(!post.headers.authorization, 'no key sent to free AI');
    await shot('02-game-reply');
  });

  await step('Run opens the game in a sealed preview', async () => {
    await js(`[...document.querySelectorAll('button[data-act="run"]')].pop().click()`);
    await waitFor(`!document.querySelector('#preview').hidden`);
    let title = '';
    for (let i = 0; i < 40 && title !== 'Snake ready'; i++) {
      await sleep(150);
      const f = win.webContents.mainFrame.frames[0];
      if (f) title = await f.executeJavaScript('document.title').catch(() => '');
    }
    assert.strictEqual(title, 'Snake ready');
    const f = win.webContents.mainFrame.frames[0];
    const blocked = await f.executeJavaScript(`(()=>{try{return localStorage.length>=0?'open':'open'}catch(e){return 'blocked'}})()`);
    assert.strictEqual(blocked, 'blocked', 'preview cannot read the app storage');
    await shot('03-preview');
    await js(`document.querySelector('#prevClose').click()`);
  });

  await step('Waits its turn for the free AI instead of failing', async () => {
    await js(`localStorage.setItem('assili.freeLast', JSON.stringify(Date.now()-28500))`);
    await sendText('Make a broken page');
    await waitFor(`[...document.querySelectorAll('.note')].some(n=>/Sending in \\d+s/.test(n.textContent))`, 5000);
    await sleep(400); await shot('04-waiting');
    await idle();
    const a = await lastAi(); assert.match(a.text, /Here you go/);
  });

  await step('A preview error offers a fix that goes back to the AI', async () => {
    await js(`[...document.querySelectorAll('button[data-act="run"]')].pop().click()`);
    await waitFor(`!document.querySelector('#prevErr').hidden`, 8000);
    const err = await js(`document.querySelector('#prevErr').textContent`);
    assert.match(err, /undefinedThing/);
    await js(`localStorage.setItem('assili.freeLast','0')`);
    await js(`document.querySelector('#prevFix').click()`);
    await idle();
    const users = await js(`[...document.querySelectorAll('.msg.user')].map(m=>m.textContent)`);
    assert.match(users.pop(), /preview shows this error: .*undefinedThing/);
  });

  await step('Makes a picture with no key', async () => {
    await js(`localStorage.setItem('assili.picLast','0')`);
    await sendText('Draw a neon tiger in a cyberpunk city');
    await idle();
    const src = await js(`[...document.querySelectorAll('img.pic')].pop()?.src||''`);
    assert.match(src, /^https:\/\/image\.pollinations\.ai\/prompt\/a?%?.*neon%20tiger/i);
    await shot('05-picture');
  });

  await step('Uses Claude with the person\'s own key and picks a current model', async () => {
    await js(`(()=>{const s=JSON.parse(localStorage.getItem('assili.settings')||'{}');s.keys={anthropic:'sk-ant-good',openai:'',openrouter:''};localStorage.setItem('assili.settings',JSON.stringify(s))})()`);
    await win.loadURL(base); await sleep(500);
    await sendText('Write a function that adds two numbers in javascript');
    await idle();
    const a = await lastAi();
    assert.match(a.who, /Claude · claude-sonnet-9-1/); assert.match(a.text, /Claude here/);
    const msg = seen.filter((s) => s.host === 'api.anthropic.com' && s.path === '/v1/messages').pop();
    assert.strictEqual(msg.headers['anthropic-dangerous-direct-browser-access'], 'true');
    assert.strictEqual(JSON.parse(msg.body).model, 'claude-sonnet-9-1');
  });

  await step('A quick question goes to the faster Claude model', async () => {
    await sendText('hi there');
    await idle();
    const a = await lastAi(); assert.match(a.who, /claude-haiku-9-1/);
  });

  await step('A bad key switches to the next AI and says so in blue', async () => {
    await js(`(()=>{const s=JSON.parse(localStorage.getItem('assili.settings'));s.keys={anthropic:'sk-ant-bad',openai:'',openrouter:'sk-or-good'};localStorage.setItem('assili.settings',JSON.stringify(s));localStorage.removeItem('assili.models')})()`);
    await win.loadURL(base); await sleep(500);
    await sendText('Build a website for a bakery');
    await idle();
    const a = await lastAi();
    assert.match(a.who, /OpenRouter free · qwen\/qwen3-coder/); assert.match(a.text, /OpenRouter free model here/);
    assert.ok(a.notes.some((n) => /Claude turned down the key.*Switched to OpenRouter free/.test(n)), JSON.stringify(a.notes));
    const color = await js(`getComputedStyle([...document.querySelectorAll('.note')].pop()).color`);
    { const c = (color).match(/\d+/g).map(Number); assert.ok(c[2] > 180 && c[0] < 120, 'error text should be blue, got ' + (color)); };
    await shot('06-switched');
  });

  await step('When the free AI is at its limit it explains what to do', async () => {
    await js(`(()=>{const s=JSON.parse(localStorage.getItem('assili.settings'));s.keys={anthropic:'',openai:'',openrouter:'',pollinations:''};localStorage.setItem('assili.settings',JSON.stringify(s));localStorage.setItem('assili.freeLast','0')})()`);
    mode.free = 'limit';
    await win.loadURL(base); await sleep(500);
    await sendText('Tell me a joke');
    await idle();
    const a = await lastAi();
    assert.ok(a.notes.some((n) => /at its limit for now, try again in 40 seconds.*Set up AI/.test(n)), JSON.stringify(a.notes));
    mode.free = 'ok';
  });

  await step('Keys only ever go to their own company', async () => {
    for (const s of seen) {
      if (s.headers['x-api-key']) assert.strictEqual(s.host, 'api.anthropic.com');
      if (s.headers.authorization) assert.ok(['openrouter.ai', 'api.openai.com', 'gen.pollinations.ai'].includes(s.host), `${s.host} got an authorization header`);
      if (/[?&]key=/.test(s.search)) assert.strictEqual(s.host, 'gen.pollinations.ai');
    }
  });

  await step('Chats are kept after closing and reopening', async () => {
    await win.loadURL(base); await sleep(500);
    await js(`document.querySelector('#menuBtn').click()`);
    const titles = await js(`[...document.querySelectorAll('#chatList .open')].map(b=>b.textContent)`);
    assert.ok(titles.length >= 1, 'has chats'); assert.match(titles.join('|'), /Make a snake game/);
    await shot('07-chats');
    await js(`document.querySelector('#closeDrawer').click()`);
  });

  await step('Settings open with keys, plugins and on-phone AI', async () => {
    await js(`document.querySelector('#setBtn').click()`);
    await sleep(300);
    const r = await js(`({open:document.querySelector('#settings').open, plugs:document.querySelectorAll('[data-plug]').length, keys:document.querySelectorAll('.key').length})`);
    assert.ok(r.open); assert.strictEqual(r.plugs, 5); assert.strictEqual(r.keys, 4);
    await shot('08-settings');
    await js(`document.querySelector('#sTheme').value='light';document.querySelector('#sTheme').dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('#settings').close()`);
    await sleep(200);
    assert.strictEqual(await js(`document.documentElement.dataset.theme`), 'light');
    await shot('09-light');
    await js(`window.__assili.S.theme='hacker';document.documentElement.dataset.theme='hacker'`);
    await sleep(150);
    await shot('10-hacker');
    await js(`window.__assili.S.theme='terminal';document.documentElement.dataset.theme='terminal'`);
  });

  await step('Markdown is safe: no HTML from the AI runs in the chat', async () => {
    const h = await js(`window.__assili.md('<img src=x onerror=alert(1)> **bold** [x](javascript:alert(1)) [ok](https://example.com)')`);
    assert.ok(!/<img/.test(h) && !/href="javascript/.test(h)); assert.ok(h.includes('<b>bold</b>')); assert.ok(h.includes('href="https://example.com"'));
  });

  await step('Sorts tasks and spots picture requests', async () => {
    const r = await js(`[window.__assili.kind('fix this javascript bug'), window.__assili.kind('hi'), window.__assili.wantsPicture('draw a cat'), window.__assili.wantsPicture('make a website with a picture of a cat'), window.__assili.wantsPicture('generate an image of a red car')]`);
    assert.deepStrictEqual(r, ['code', 'quick', true, false, true]);
  });

  await step('No errors in the console', async () => {
    const real = consoleErrors.filter((m) => !/undefinedThing|net::ERR|Failed to load resource|favicon/.test(m));
    assert.deepStrictEqual(real, []);
  });

  const failed = results.filter((r) => r[0] !== 'ok');
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  server.close();
  app.exit(failed.length ? 1 : 0);
});
