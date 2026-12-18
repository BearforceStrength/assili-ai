// The Setup window: what Assili AI needs on this computer, with a button for each missing piece.
// Uses $, el, btn, bridge, modelList, refreshModels and renderModels from renderer.js.
/* global $, el, btn, bridge, modelList, refreshModels, renderModels */
let setupInfo = null;
let setupBusy = false;
window.accounts = { key: false, plan: false };
window.localModels = [];

function setupRow(ok, title, detail) {
  const row = el('setup-row');
  row.append(el('setup-dot ' + (ok === true ? 'ok' : ok === false ? 'no' : 'wait'), ok === true ? '✓' : ok === false ? '!' : '…'));
  const text = el('setup-text');
  text.append(el('setup-title', title));
  if (detail) text.append(el('setup-detail', detail));
  row.append(text);
  return row;
}
function setupCard(title, ...parts) {
  const card = el('setup-card');
  card.append(el('setup-h', title, 'h3'));
  for (const p of parts) if (p) card.append(p);
  return card;
}
function setupLogLine(line) {
  const log = $('setupLog');
  log.hidden = false;
  log.textContent += line + '\n';
  log.scrollTop = log.scrollHeight;
}
async function runInstall(kind, label) {
  if (setupBusy) return;
  setupBusy = true;
  $('setupLog').textContent = '';
  setupLogLine(label + '…');
  paintSetup();
  const r = await bridge.setupInstall(kind);
  setupBusy = false;
  $('setupProgress').hidden = true;
  setupLogLine(r.ok ? (r.terminal ? 'A window opened for the install.' : 'Done.') : r.error || 'That didn\'t work.');
  if (!r.ok && r.page) setupLogLine('You can also download it yourself from the FreeLLMAPI releases page.');
  await loadSetup();
  if (kind === 'freellmapi' && r.ok) waitForRouter();
  if (kind === 'ollama' && r.ok) { setupLogLine('Finish the install in the window that opened. This page checks for Ollama by itself.'); waitForLocal(); }
}
// After a FreeLLMAPI install, look for it every few seconds for two minutes.
async function waitForRouter() {
  for (let i = 0; i < 24 && $('setup') && !$('setup').hidden; i++) {
    await new Promise((ok) => setTimeout(ok, 5000));
    const s = await bridge.setupStatus();
    if (s.router.up) { setupLogLine('FreeLLMAPI is running at ' + s.router.base + '.'); setupInfo = s; paintSetup(); refreshModels(true).then(() => { if (!$('setup').hidden) paintSetup(); }); return; }
  }
}
async function waitForLocal() {
  for (let i = 0; i < 60 && $('setup') && !$('setup').hidden; i++) {
    await new Promise((ok) => setTimeout(ok, 5000));
    const s = await bridge.setupStatus();
    if (s.local && s.local.up) { setupLogLine('Ollama is running. Pick a model and press Download and use.'); setupInfo = s; paintSetup(); return; }
  }
}
function field(id, placeholder, value, type) {
  const i = document.createElement('input');
  i.id = id; i.className = 'setup-input'; i.placeholder = placeholder; i.value = value || ''; i.type = type || 'text';
  i.spellcheck = false; i.autocomplete = 'off';
  return i;
}
function note(text) { return el('setup-note', text); }
function actions(...bs) { const a = el('setup-actions'); a.append(...bs.filter(Boolean)); return a; }

function paintSetup() {
  const s = setupInfo;
  const body = $('setupBody');
  body.textContent = '';
  if (!s) { body.append(note('Checking this computer…')); return; }
  const os = s.platform === 'win32' ? 'Windows' : s.platform === 'darwin' ? 'Mac' : 'Linux';

  // 1. Claude Code
  const c1 = [setupRow(s.claude.found, s.claude.found ? 'Claude Code is installed' : 'Claude Code isn\'t installed yet',
    s.claude.found ? s.claude.version : 'Assili AI runs Claude Code to answer, write code and make files.')];
  if (!s.claude.found) {
    c1.push(note('This runs Anthropic\'s official installer: ' + s.commands.claude));
    c1.push(actions(btn('setup-go', 'Install Claude Code', () => runInstall('claude', 'Installing Claude Code'))));
  }
  if (s.git && s.git.needed) {
    c1.push(setupRow(s.git.found, s.git.found ? 'Git for Windows is installed' : 'Git for Windows is needed',
      s.git.found ? '' : 'Claude Code on Windows uses Git Bash to run commands.'));
    if (!s.git.found) {
      c1.push(note('This uses Windows\' own app installer and accepts Git\'s license: ' + s.commands.git));
      c1.push(actions(btn('setup-go', 'Install Git for Windows', () => runInstall('git', 'Installing Git for Windows'))));
    }
  }
  body.append(setupCard('1. Claude Code', ...c1));

  // 2. Free AI on this computer, through Ollama: no key, no account.
  const L = s.local || { options: [], ready: [] };
  const c0 = [setupRow(L.up ? true : L.installed ? null : false,
    L.up ? 'Ollama is running' + (L.version ? ' (version ' + L.version + ')' : '') : L.installed ? 'Ollama is installed but not running' : 'Ollama isn\'t installed yet',
    'Ollama runs AI models on this computer. No key, no account, and your chats stay on this computer.')];
  if (!L.installed) {
    c0.push(note('This opens a window that runs Ollama\'s official installer: ' + s.commands.ollama));
    c0.push(actions(btn('setup-go', 'Install Ollama', () => runInstall('ollama', 'Installing Ollama')), btn('pill', 'Check again', () => loadSetup())));
  } else if (!L.up) {
    c0.push(note('Open the Ollama app, then press Check again.'));
    c0.push(actions(btn('pill', 'Check again', () => loadSetup())));
  } else {
    c0.push(setupRow(!!L.chosen, L.chosen ? 'Using ' + L.chosen.replace(/^assili-/, '') : 'No model downloaded yet',
      L.chosen ? 'Pick it from the model menu, or leave Smart pick on: it uses this when nothing else is set up.' : 'Pick one below. Bigger models write better code but need more memory.'));
    c0.push(el('setup-label', `Models for this computer (${L.memoryGB} GB of memory)`));
    const list = el('setup-models');
    for (const m of L.options) {
      const lab = el('setup-model', null, 'label');
      const rb = document.createElement('input');
      rb.type = 'radio'; rb.name = 'localModel'; rb.value = m.id;
      rb.checked = L.chosen ? L.chosen === m.local : m.id === L.recommended;
      const have = L.ready.includes(m.local);
      lab.append(rb, document.createTextNode(` ${m.name}, ${m.size}${m.id === L.recommended ? ' · best fit for this computer' : ''}${have ? ' · downloaded' : ''}. ${m.about}`));
      list.append(lab);
    }
    c0.push(list);
    c0.push(actions(btn('setup-go', 'Download and use', async () => {
      const pick = list.querySelector('input:checked');
      if (!pick || setupBusy) return;
      const opt = L.options.find((o) => o.id === pick.value);
      if (L.ready.includes(opt.local)) { await bridge.setupUseLocal(opt.local); setupLogLine('Now using ' + opt.name + '.'); await loadSetup(); return; }
      setupBusy = true; $('setupLog').textContent = ''; paintSetup();
      const r = await bridge.setupPullLocal(opt.id);
      setupBusy = false; $('setupProgress').hidden = true;
      setupLogLine(r.ok ? opt.name + ' is ready. It works with no key.' : r.error);
      await loadSetup();
    })));
  }
  body.append(setupCard('2. Free AI on this computer (no key)', ...c0));

  // 2. FreeLLMAPI
  const r = s.router;
  const c2 = [setupRow(r.up, r.up ? 'FreeLLMAPI is running' : 'FreeLLMAPI isn\'t running',
    r.up ? r.base : 'FreeLLMAPI gives Assili AI free AI models from many providers. It runs on this computer.')];
  if (!r.up) {
    if (s.platform === 'win32' || s.platform === 'darwin') {
      c2.push(note(`This downloads the FreeLLMAPI desktop app for ${os} from its GitHub releases and opens the installer. It isn't signed, so ${s.platform === 'win32' ? 'Windows may warn you: choose More info, then Run anyway.' : 'your Mac may ask you to allow it in System Settings, Privacy & Security.'}`));
      c2.push(actions(btn('setup-go', 'Download FreeLLMAPI', () => runInstall('freellmapi', 'Getting FreeLLMAPI')),
        s.platform === 'win32' ? btn('pill', 'Microsoft Store version', () => bridge.setupOpen('store')) : null,
        btn('pill', 'Check again', () => loadSetup())));
    } else if (s.docker.found && s.docker.running !== false) {
      c2.push(note('On Linux FreeLLMAPI runs in Docker. This runs its official install script: ' + s.commands.freellmapi));
      c2.push(actions(btn('setup-go', 'Install FreeLLMAPI', () => runInstall('freellmapi', 'Installing FreeLLMAPI')), btn('pill', 'Check again', () => loadSetup())));
    } else {
      c2.push(note(s.docker.found ? 'Docker is installed but not running. Start Docker, then press Check again.'
        : 'On Linux FreeLLMAPI runs in Docker, and Docker isn\'t installed. Install Docker first, then come back here.'));
      c2.push(actions(s.docker.found ? null : btn('setup-go', 'How to install Docker', () => bridge.setupOpen('docker')), btn('pill', 'Check again', () => loadSetup())));
    }
  }
  const url = field('setupUrl', 'Address, for example http://127.0.0.1:3001', '');
  const key = field('setupKey', r.keyShown ? 'Saved: ' + r.keyShown + ' (paste a new one to change it)' : 'freellmapi-…', '', 'password');
  c2.push(el('setup-label', 'Your FreeLLMAPI key'));
  c2.push(note('Find it in the FreeLLMAPI tray menu, or at the top of the Keys page in its dashboard.'));
  c2.push(key);
  const more = el('setup-more', null, 'details');
  more.append(el('', 'FreeLLMAPI runs somewhere else', 'summary'), url);
  c2.push(more);
  c2.push(setupRow(r.up ? r.keyOk : null, r.keyOk ? 'Connected' + (r.count ? `, ${r.count} models listed` : '') : r.up ? 'Not connected: the key is missing or wrong' : 'Not connected yet',
    r.keyFrom ? 'Key from ' + r.keyFrom : ''));
  c2.push(actions(btn('setup-go', 'Save and test', async () => {
    const res = await bridge.setupSaveRouter($('setupUrl').value, $('setupKey').value);
    setupLogLine(res.ok ? `Connected to FreeLLMAPI. ${res.count} models listed.` : res.error);
    if (res.ok) { await refreshModels(true); await loadSetup(); }
  }), r.up ? btn('pill', 'Open FreeLLMAPI dashboard', () => bridge.setupOpen('dashboard')) : null));
  body.append(setupCard('3. More free AI with FreeLLMAPI', ...c2));

  // 3. Free keys and models
  const c3 = [note('FreeLLMAPI only has models for the providers you add a key for. Most have a free key: add them on its Keys page (Groq, Google AI Studio, OpenRouter, Cerebras, Mistral and more).')];
  if (r.up) c3.push(actions(btn('pill', 'Open the Keys page', () => bridge.setupOpen('dashboard'))));
  const ready = modelList.filter((m) => m.ready);
  if (ready.length) {
    c3.push(el('setup-label', 'Models Smart pick may use'));
    const allowed = s.allowedModels;
    const list = el('setup-models');
    for (const m of ready) {
      const lab = el('setup-model', null, 'label');
      const cb = document.createElement('input');
      cb.type = 'checkbox'; cb.value = m.id; cb.checked = !allowed || allowed.includes(m.id);
      lab.append(cb, document.createTextNode(' ' + (m.name && m.name !== m.id ? `${m.name} (${m.id})` : m.id)));
      list.append(lab);
    }
    c3.push(list);
    const all = (v) => { for (const cb of list.querySelectorAll('input')) cb.checked = v; };
    c3.push(actions(btn('pill', 'All', () => all(true)), btn('pill', 'None', () => all(false)), btn('setup-go', 'Save models', async () => {
      const ids = [...list.querySelectorAll('input')].filter((x) => x.checked).map((x) => x.value);
      if (!ids.length) { setupLogLine('Pick at least one model.'); return; }
      await bridge.setupModels(ids.length === ready.length ? [] : ids);
      setupLogLine(ids.length === ready.length ? 'Smart pick may use every model.' : `Smart pick will use these ${ids.length} models.`);
      await loadSetup();
    })));
  } else if (r.up && r.keyOk) c3.push(note('No models are ready yet. Add a free key on the Keys page, then press Check again.'));
  body.append(setupCard('4. Free AI models', ...c3));

  // 4. Paid accounts
  const a = s.accounts;
  const planNote = a.planSignedIn === true ? 'Signed in.' : a.planSignedIn === false ? 'Not signed in yet.' : 'On a Mac the sign-in is kept in the Keychain, so Assili AI can\'t see it. Your first chat will tell.';
  const plan = document.createElement('input');
  plan.type = 'checkbox'; plan.id = 'setupPlan'; plan.checked = a.plan;
  plan.addEventListener('change', async () => { await bridge.setupPlan(plan.checked, false); await loadSetup(); });
  const planLab = el('setup-model', null, 'label');
  planLab.append(plan, document.createTextNode(' Use my Claude plan (Pro or Max) in Assili AI'));
  const akey = field('setupAnthropic', a.anthropicKey ? 'Saved: ' + a.anthropicKey : 'sk-ant-…', '', 'password');
  body.append(setupCard('5. Claude and GPT with your own account',
    el('setup-label', 'Claude plan'),
    note('Claude Code can sign in with a Claude Pro or Max plan. Press Sign in, then type /login in the window that opens and follow the steps. ' + planNote),
    planLab,
    actions(btn('pill', 'Sign in', async () => { const res = await bridge.setupPlan(true, true); setupLogLine(res.ok ? 'A sign-in window opened. Type /login there.' : res.error); await loadSetup(); })),
    el('setup-label', 'Anthropic API key'),
    note('Pay-as-you-go Claude from console.anthropic.com. Assili AI keeps it ' + (s.encrypted ? 'encrypted on this computer.' : 'on this computer.')),
    akey,
    actions(btn('setup-go', 'Save key', async () => {
      const res = await bridge.setupAnthropicKey($('setupAnthropic').value);
      setupLogLine(res.ok ? (res.removed ? 'Removed the Anthropic key.' : 'Saved your Anthropic key.') : res.error);
      await loadSetup();
    }), a.anthropicKey ? btn('pill', 'Remove', async () => { await bridge.setupAnthropicKey(''); setupLogLine('Removed the Anthropic key.'); await loadSetup(); }) : null),
    el('setup-label', 'GPT (OpenAI), Google Gemini and others'),
    note('Paste your OpenAI or Gemini API key on FreeLLMAPI\'s Keys page (step 3), and Smart pick can use GPT and Gemini too. Monthly chat plans like ChatGPT Plus or Gemini Advanced don\'t include an API key, so they can\'t be connected; those companies sell API keys separately at platform.openai.com and aistudio.google.com.'),
    r.up ? actions(btn('pill', 'Open the Keys page', () => bridge.setupOpen('dashboard'))) : null));

  $('setupDone').disabled = setupBusy;
}

async function loadSetup() {
  try { setupInfo = await bridge.setupStatus(); } catch { setupInfo = null; }
  if (setupInfo) {
    window.accounts = { key: !!setupInfo.accounts.anthropicKey, plan: !!setupInfo.accounts.plan };
    window.localModels = (setupInfo.local && setupInfo.local.ready) || [];
    renderModels();
  }
  if (!$('setup').hidden) paintSetup();
  return setupInfo;
}
function openSetup() {
  $('setup').hidden = false;
  paintSetup();
  loadSetup().then(() => refreshModels(true)).then(() => { if (!$('setup').hidden) paintSetup(); });
}
function closeSetup() { $('setup').hidden = true; bridge.setupDone(); refreshModels(true); }

bridge.onSetupLog(setupLogLine);
bridge.onSetupProgress((pct) => { const p = $('setupProgress'); p.hidden = false; p.value = pct; });
$('setupBtn').addEventListener('click', openSetup);
$('setupDone').addEventListener('click', closeSetup);
$('setupClose').addEventListener('click', closeSetup);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('setup').hidden) closeSetup(); });

// First run, or something missing: open Setup by itself.
(async () => {
  const s = await loadSetup();
  if (!s) return;
  const hasAI = (s.router.up && s.router.keyOk) || !!(s.local && s.local.chosen) || window.accounts.key || window.accounts.plan;
  const missing = !s.claude.found || !hasAI;
  if (missing || !s.done) {
    if (missing) openSetup();
    else bridge.setupDone(); // an existing setup that already works
  }
})();
