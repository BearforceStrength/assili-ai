// Self-test for the parts of ClaudeMac that don't need a window: node test.js
const assert = require('assert');
const Lib = require('./lib');
const R = require('./router');

// ---- applyEvent: stream-json folding (kept from the first version) ----
{
  const m = { text: '', parts: [] };
  Lib.applyEvent(m, { type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'thinking' } } });
  Lib.applyEvent(m, { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'hmm' } } });
  Lib.applyEvent(m, { type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'text' } } });
  Lib.applyEvent(m, { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'Hello' } } });
  Lib.applyEvent(m, { type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use', id: 't1', name: 'Write' } } });
  Lib.applyEvent(m, { type: 'assistant', message: { model: 'qwen/qwen3-coder:free', content: [{ type: 'tool_use', id: 't1', name: 'Write', input: { file_path: 'C:\\x\\page.html', content: '<p>' } }] } });
  Lib.applyEvent(m, { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'File created' }] } });
  const r = Lib.applyEvent(m, { type: 'result', is_error: false, result: 'Hello', duration_ms: 1500, session_id: 'abc' });
  assert.deepStrictEqual(r, { sessionId: 'abc' });
  assert.strictEqual(m.text, 'Hello');
  assert.strictEqual(m.model, 'qwen/qwen3-coder:free');
  assert.deepStrictEqual(m.parts.map((p) => p.type), ['thinking', 'text', 'tool']);
  assert.strictEqual(m.parts[0].text, 'hmm');
  assert.strictEqual(m.parts[2].label, 'Write page.html');
  assert.strictEqual(m.parts[2].file, 'C:\\x\\page.html');
  assert.strictEqual(m.parts[2].result, 'File created');
  assert.strictEqual(m.parts[2].error, false);
  assert.strictEqual(m.ms, 1500);
}
{
  const m = { text: '', parts: [] };
  Lib.applyEvent(m, { type: 'result', is_error: false, result: 'plain answer' });
  assert.strictEqual(m.text, 'plain answer');
  assert.strictEqual(m.parts[0].text, 'plain answer');
  const e = { text: '', parts: [] };
  Lib.applyEvent(e, { type: 'result', is_error: true, result: 'API Error: 500' });
  assert.strictEqual(e.error, 'API Error: 500');
  const d = { text: '', parts: [] };
  Lib.applyEvent(d, { type: 'result', is_error: false, result: 'x', permission_denials: [{ tool_name: 'Write' }, { tool_name: 'Bash' }, { tool_name: 'Write' }] });
  assert.deepStrictEqual(d.denied, ['Write', 'Bash']);
  const n = { text: '', parts: [] };
  Lib.applyEvent(n, { type: 'result', is_error: false, result: 'x', permission_denials: [] });
  assert.strictEqual(n.denied, undefined);
  const s = { text: '', parts: [] };
  Lib.applyEvent(s, { type: 'assistant', message: { model: '<synthetic>', content: [{ type: 'text', text: 'API Error' }] } });
  assert.strictEqual(s.model, undefined);
  const sub = { text: '', parts: [] };
  Lib.applyEvent(sub, { type: 'stream_event', parent_tool_use_id: 'x', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: 'no' } } });
  assert.strictEqual(sub.text, '');
}

// ---- ClaudeMac's own route and fallback events ----
{
  const m = { text: '', parts: [] };
  Lib.applyEvent(m, { type: 'claudemac_route', task: 'code', label: 'coding', model: 'a', candidates: ['a', 'b', 'auto:smart'] });
  assert.deepStrictEqual(m.route, { task: 'code', label: 'coding', model: 'a', candidates: ['a', 'b', 'auto:smart'], note: '' });
  Lib.applyEvent(m, { type: 'system', subtype: 'init', session_id: 'new-session' });
  m.error = 'boom'; m.text = 'partial';
  const r = Lib.applyEvent(m, { type: 'claudemac_fallback', from: 'a', to: 'b', reason: '429', restore_session: null });
  assert.deepStrictEqual(r, { reset: true, sessionId: null });
  assert.strictEqual(m.route.model, 'b');
  assert.strictEqual(m.error, undefined);
  assert.strictEqual(m.text, '');
  assert.deepStrictEqual(m.fallbacks, [{ from: 'a', to: 'b', reason: '429' }]);
}

// ---- Markdown is escaped and safe ----
{
  const h = Lib.md('Hi <img src=x onerror=alert(1)> **bold** `a<b>`\n\n```html\n<script>alert(1)</script>\n```\n- one\n- two\n\n[site](https://example.com) [bad](javascript:alert(1))');
  assert(!/<img|<script/i.test(h), 'raw HTML must be escaped');
  assert(h.includes('<strong>bold</strong>'));
  assert(h.includes('<code>a&lt;b&gt;</code>'));
  assert(h.includes('<pre data-lang="html"><code>&lt;script&gt;'));
  assert(h.includes('<ul><li>one</li><li>two</li></ul>'));
  assert(h.includes('href="https://example.com"'));
  assert(!h.includes('href="javascript'));
  assert.strictEqual(Lib.previewKind('html', ''), 'html');
  assert.strictEqual(Lib.previewKind('', '<!DOCTYPE html><html>'), 'html');
  assert.strictEqual(Lib.previewKind('', '<svg viewBox="0 0 1 1">'), 'svg');
  assert.strictEqual(Lib.previewKind('js', 'let a'), null);
  assert.strictEqual(Lib.fileKind('C:\\a\\b.HTML'), 'html');
  assert.strictEqual(Lib.fileKind('pic.svg'), 'svg');
  assert.strictEqual(Lib.fileKind('notes.txt'), null);
}

// ---- task detection ----
const cases = {
  'make me a website for my repair shop': 'code',
  'fix this bug in main.js, it throws TypeError': 'code',
  'write a python script that renames my photos': 'code',
  'build a snake game in html': 'code',
  'why does my car battery die in the cold? explain step by step': 'reasoning',
  'solve 3x + 7 = 22 and show the steps': 'reasoning',
  'compare iPhone and Pixel cameras, pros and cons': 'reasoning',
  'write an email to my landlord about the broken heater': 'writing',
  'rewrite this paragraph to sound more professional': 'writing',
  'write a poem about the ocean': 'writing',
  'what is in screenshot.png?': 'vision',
  'look at this picture and tell me what plant it is': 'vision',
  'hi': 'quick',
  'thanks!': 'quick',
  'what time zone is Maryland in': 'quick',
};
for (const [prompt, want] of Object.entries(cases)) assert.strictEqual(R.classify(prompt), want, `classify(${JSON.stringify(prompt)})`);

// ---- follow-ups keep the task of the reply before ----
assert.strictEqual(R.taskFor('yes go ahead', 'code'), 'code');
assert.strictEqual(R.taskFor('Edit files is on now. Please go ahead.', 'code'), 'code');
assert.strictEqual(R.taskFor('Edit files is on now. Please go ahead.', null), 'writing');
assert.strictEqual(R.taskFor('thanks!', 'reasoning'), 'reasoning');
assert.strictEqual(R.taskFor('now write a poem about it', 'code'), 'writing', 'a new kind of ask switches');
assert.strictEqual(R.taskFor('hi', 'bogus'), 'quick');

// ---- ranking against a FreeLLMAPI-style list ----
const tools = ['tools', 'temperature'];
const models = [
  { id: 'auto', name: 'Auto' }, { id: 'auto:smart' }, { id: 'auto:fast' }, { id: 'fusion' }, { id: 'claude-sonnet-4-5' },
  { id: 'nvidia/nemotron-3.5-lightning:free', execution_status: 'ready', available: true, supported_parameters: tools, context_window: 131072 },
  { id: 'nvidia/nemotron-3-ultra:free', execution_status: 'ready', available: true, supported_parameters: tools, context_window: 131072 },
  { id: 'qwen/qwen3-coder:free', execution_status: 'ready', available: true, supported_parameters: tools, context_window: 262144 },
  { id: 'deepseek/deepseek-r1:free', execution_status: 'ready', available: true, supported_parameters: tools, context_window: 163840 },
  { id: 'google/gemini-2.5-flash', execution_status: 'ready', available: true, supported_parameters: tools, context_window: 1048576 },
  { id: 'google/gemini-2.5-pro', execution_status: 'needsKey', available: false, supported_parameters: tools },
  { id: 'moonshotai/kimi-k2:free', execution_status: 'exhausted', available: true, supported_parameters: tools },
  { id: 'meta-llama/llama-3.1-8b-instruct', execution_status: 'ready', available: true, supported_parameters: ['temperature'] },
  { id: 'tiny/model-4k', execution_status: 'ready', context_window: 4096 },
];
{
  const code = R.rankModels(models, 'code');
  assert.strictEqual(code[0], 'qwen/qwen3-coder:free', 'coder model first for code');
  assert.strictEqual(code[code.length - 1], 'auto:smart', 'router last');
  assert.strictEqual(code.length, 4);
  for (const bad of ['google/gemini-2.5-pro', 'moonshotai/kimi-k2:free', 'meta-llama/llama-3.1-8b-instruct', 'tiny/model-4k', 'fusion', 'claude-sonnet-4-5']) {
    for (const t of R.TASKS) assert(!R.rankModels(models, t).includes(bad), `${bad} must not be picked for ${t}`);
  }
  assert.strictEqual(R.rankModels(models, 'reasoning')[0], 'deepseek/deepseek-r1:free');
  assert.strictEqual(R.rankModels(models, 'quick')[0], 'nvidia/nemotron-3.5-lightning:free');
  assert.strictEqual(R.rankModels(models, 'quick').pop(), 'auto:fast');
  assert.strictEqual(R.rankModels(models, 'vision')[0], 'google/gemini-2.5-flash');
  assert.deepStrictEqual(R.rankModels(models, 'vision'), ['google/gemini-2.5-flash', 'auto'], 'only vision models, then router');
  assert.strictEqual(R.rankModels(models, 'writing').pop(), 'auto');
  // A server that lists no auto:smart gets plain auto.
  assert.strictEqual(R.rankModels(models.filter((m) => m.id !== 'auto:smart'), 'code').pop(), 'auto');
  // Nothing usable at all still leaves FreeLLMAPI's router.
  assert.deepStrictEqual(R.rankModels([{ id: 'auto' }], 'code'), ['auto']);
  const p = R.pick(models, 'build me a landing page in html');
  assert.strictEqual(p.task, 'code');
  assert.strictEqual(p.label, 'coding');
  assert.strictEqual(p.candidates[0], 'qwen/qwen3-coder:free');
}

// ---- when to try another model ----
assert.strictEqual(R.retryPlan('API Error: Request rejected (429) · 3 keys are paused by provider free limits, and the first comes back in about 12 minutes. Add keys from more providers in Keys.'), 'router');
assert.strictEqual(R.retryPlan('API Error: 503 upstream overloaded'), 'next');
assert.strictEqual(R.retryPlan('model qwen/x not found'), 'next');
assert.strictEqual(R.retryPlan('API Error: 401 invalid api key'), 'stop');
assert.strictEqual(R.retryPlan('connect ECONNREFUSED 127.0.0.1:31415'), 'stop');
assert.strictEqual(R.retryPlan('You asked me to do something I will not do.'), 'stop');
assert(R.validModelId('nvidia/nemotron-3.5-lightning:free'));
assert(R.validModelId('auto:smart'));
assert(!R.validModelId('x & calc'));
assert(!R.validModelId('a"b'));
assert(!R.validModelId(''));

// ---- pictures ----
assert.strictEqual(R.imageIntent('draw a dragon flying over a castle', false), 'image');
assert.strictEqual(R.imageIntent('make me a logo for a bakery', false), 'image');
assert.strictEqual(R.imageIntent('generate an image of a red car', false), 'image');
assert.strictEqual(R.imageIntent('make me a website with a picture of a cake', false), null);
assert.strictEqual(R.imageIntent('draw an SVG of a cat', false), null);
assert.strictEqual(R.imageIntent('make a game where you draw shapes', false), null);
assert.strictEqual(R.imageIntent('make the sky orange', true), 'image-edit');
assert.strictEqual(R.imageIntent('what is in this picture?', true), null);
assert.strictEqual(R.imageIntent('fix the bug in app.js', false), null);
assert(R.isMedia({ id: 'black-forest-labs/flux.2-dev' }));
assert(R.isMedia({ id: 'openai/whisper-large-v3' }));
assert(!R.isMedia({ id: 'qwen/qwen3-coder:free' }));
assert.strictEqual(R.classify('what is in this picture', true), 'vision');
assert.strictEqual(R.taskFor('what does it say', null, true), 'vision');

// ---- learning from use ----
const now = 1e12;
assert.strictEqual(R.learned(null, 'code', now), 0);
assert(R.learned({ ok: 0, fail: 1, lastFail: now - 60000 }, 'code', now) < -2, 'just failed');
assert(Math.abs(R.learned({ ok: 0, fail: 0, lastFail: now - 3600000 }, 'code', now)) < 0.01, 'an old failure fades');
assert(R.learned({ ok: 20, fail: 0 }, 'code', now) > 0.5, 'reliable');
assert(R.learned({ ok: 0, fail: 0, byTask: { code: { up: 2 } } }, 'code', now) > R.learned({ ok: 0, fail: 0, byTask: { writing: { up: 2 } } }, 'code', now), 'thumbs count most for the same task');
assert(R.learned({ ok: 0, fail: 0, byTask: { code: { up: 99 } } }, 'code', now) <= 3, 'capped');
assert(R.learned({ ms: 1500 }, 'quick', now) > R.learned({ ms: 30000 }, 'quick', now));
const ms = [{ id: 'a/qwen3-coder:free' }, { id: 'b/devstral-2:free' }];
assert.strictEqual(R.rankModels(ms, 'code')[0], 'a/qwen3-coder:free');
assert.strictEqual(R.rankModels(ms, 'code', 3, { now, stats: { 'a/qwen3-coder:free': { ok: 1, fail: 1, lastFail: now - 1000 } } })[0], 'b/devstral-2:free');
assert.strictEqual(R.rankModels(ms, 'code', 3, { now, stats: { 'b/devstral-2:free': { byTask: { code: { up: 3 } } } } })[0], 'b/devstral-2:free');
const rk = R.normalizeRanks([{ modelId: 'qwen3-coder', intelligenceRank: 40, speedRank: 2 }, { modelId: 'devstral-2', intelligenceRank: 1, speedRank: 30 }, { nope: 1 }]);
assert.strictEqual(R.findRank(rk, 'a/qwen3-coder:free').intelligence, 1);
assert.strictEqual(R.findRank(rk, 'b/devstral-2:free').intelligence, 10);
assert.strictEqual(R.rankModels(ms, 'code', 3, { ranks: rk })[0], 'b/devstral-2:free');
assert.deepStrictEqual(R.normalizeRanks(null), {});
assert.deepStrictEqual(R.normalizeRanks({ error: 'login' }), {});

// ---- the instructions survive the Windows command line ----
const P = require('./prompts');
for (const k of Object.keys(P)) assert(!/["%\r\n]/.test(P[k]), k + ' has a character cmd.exe would break');
assert(P.NUDGE.length < 4000);

// ---- pictures in saved chats ----
const pm = {};
Lib.applyEvent(pm, { type: 'claudemac_route', task: 'image', label: 'making an image' });
Lib.applyEvent(pm, { type: 'claudemac_image', name: 'img-1-ab.png', model: 'cloudflare/flux' });
Lib.applyEvent(pm, { type: 'claudemac_image', name: '../../evil.png' });
Lib.applyEvent(pm, { type: 'result', is_error: false, result: "Here's your picture." });
assert.deepStrictEqual(pm.images, [{ name: 'img-1-ab.png', model: 'cloudflare/flux' }]);
assert.strictEqual(pm.text, "Here's your picture.");

// Picture models: a free limit means try another; a bad key does not.
assert.strictEqual(R.imageLimited(429, ''), true);
assert.strictEqual(R.imageLimited(400, 'Daily free allocation of 10,000 neurons exceeded'), true);
assert.strictEqual(R.imageLimited(502, ''), true);
assert.strictEqual(R.imageLimited(401, 'quota'), false);
assert.strictEqual(R.imageLimited(503, 'No image provider has a usable key'), false);
assert.strictEqual(R.imageLimited(400, 'image must be PNG'), false);
assert.deepStrictEqual(R.imageModelIds([{ id: '@cf/black-forest-labs/flux-1-schnell' }, { id: 'gpt-4o' }, { id: 'whisper-1' },
  { id: 'sdxl-lightning', type: 'image' }, { id: 'x1', modality: 'image' }, { id: 'y', modality: 'audio' }, { id: 'flux-dev', enabled: false }, 'auto', 'horde/stable-diffusion']),
  ['@cf/black-forest-labs/flux-1-schnell', 'sdxl-lightning', 'x1', 'horde/stable-diffusion']);
const nowT = Date.now();
assert.deepStrictEqual(R.imageOrder(['a', 'b', 'c', 'd'], { a: { until: nowT + 60000 }, c: { ok: 4, lastOk: nowT }, d: { ok: 0, fail: 3 } }, nowT, ['b']), ['c', 'd']);
assert.deepStrictEqual(R.imageOrder(['a'], { a: { until: nowT - 1 } }, nowT, []), ['a']);

// Setup: the FreeLLMAPI download picks the right file for each computer.
{
  const Module = require('module');
  const orig = Module._load;
  Module._load = function (req, ...rest) { if (req === 'electron') return { app: { getPath: () => require('os').tmpdir() }, safeStorage: {}, shell: {} }; return orig.call(this, req, ...rest); };
  const S = require('./setup');
  Module._load = orig;
  const u = (n) => ({ name: n, browser_download_url: 'https://github.com/x/' + n });
  const rel = [u('FreeLLMAPI-1.4.0-arm64.dmg'), u('FreeLLMAPI-1.4.0-x64.dmg'), u('FreeLLMAPI-Setup-1.4.0.exe'), u('FreeLLMAPI-Setup-1.4.0.exe.blockmap'), u('latest.yml')];
  assert.strictEqual(S.pickAsset(rel, 'win32', 'arm64').name, 'FreeLLMAPI-Setup-1.4.0.exe');
  assert.strictEqual(S.pickAsset(rel, 'darwin', 'arm64').name, 'FreeLLMAPI-1.4.0-arm64.dmg');
  assert.strictEqual(S.pickAsset(rel, 'darwin', 'x64').name, 'FreeLLMAPI-1.4.0-x64.dmg');
  assert.strictEqual(S.pickAsset([u('FreeLLMAPI-1.4.0.dmg')], 'darwin', 'arm64').name, 'FreeLLMAPI-1.4.0.dmg');
  assert.strictEqual(S.pickAsset(rel, 'linux', 'x64'), null);
  assert.strictEqual(S.pickAsset([{ name: 'a.exe', browser_download_url: 'http://evil/a.exe' }], 'win32', 'x64'), null);
  assert.strictEqual(S.pickAsset(null, 'win32', 'x64'), null);
  assert.strictEqual(S.mask('sk-ant-api03-abcdefghijklmnop'), S.mask('sk-ant-api03-abcdefghijklmnop'));
  assert(!S.mask('sk-ant-api03-abcdefghijklmnop').includes('abcdefghij'));
}

console.log('ok');
