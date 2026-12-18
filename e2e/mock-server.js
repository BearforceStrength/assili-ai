// Stand-in for FreeLLMAPI in tests: GET /v1/models and POST /v1/images/generations.
const http = require('http');
const fs = require('fs');
const path = require('path');
const tools = ['tools', 'temperature', 'max_tokens'];
const data = [
  { id: 'auto', object: 'model', name: 'Auto (router picks)' },
  { id: 'auto:smart', object: 'model' }, { id: 'auto:fast', object: 'model' }, { id: 'fusion', object: 'model' },
  { id: 'claude-sonnet-4-5', object: 'model' },
  { id: 'nvidia/nemotron-3.5-lightning:free', name: 'Nemotron 3.5 Lightning', available: true, execution_status: 'ready', supported_parameters: tools, context_window: 131072 },
  { id: 'nvidia/nemotron-3-ultra:free', name: 'Nemotron 3 Ultra', available: true, execution_status: 'ready', supported_parameters: tools, context_window: 131072 },
  { id: 'qwen/qwen3-coder:free', name: 'Qwen3 Coder', available: true, execution_status: 'ready', supported_parameters: tools, context_window: 262144 },
  { id: 'mistralai/devstral-2:free', name: 'Devstral 2', available: true, execution_status: 'ready', supported_parameters: tools, context_window: 262144 },
  { id: 'deepseek/deepseek-r1:free', name: 'DeepSeek R1', available: true, execution_status: 'ready', supported_parameters: tools, context_window: 163840 },
  { id: 'google/gemini-2.5-flash', name: 'Gemini 2.5 Flash', available: true, execution_status: 'ready', supported_parameters: tools, context_window: 1048576 },
  { id: 'google/gemini-2.5-pro', name: 'Gemini 2.5 Pro', available: false, execution_status: 'needsKey', supported_parameters: tools },
  // An image model that wrongly lists tools: it must never be picked for chat.
  { id: 'black-forest-labs/flux.2-dev', name: 'FLUX.2 dev (image)', available: true, execution_status: 'ready', supported_parameters: tools, context_window: 131072 },
];
const log = process.env.MOCK_SERVER_LOG;
const ollamaModels = []; // stand-in for Ollama's /api endpoints on the same port
const ctrlFile = process.env.MOCK_IMG_CTRL;
const png = fs.readFileSync(path.join(__dirname, 'fixture.png'));
http.createServer((req, res) => {
  let body = '';
  req.on('data', (d) => (body += d));
  req.on('end', () => {
    let parsed = null;
    try { parsed = JSON.parse(body); } catch {}
    const img = parsed && parsed.image;
    const imgs = img ? (Array.isArray(img) ? img : [img]) : [];
    fs.appendFileSync(log, JSON.stringify({ method: req.method, url: req.url, auth: req.headers.authorization || null, key: req.headers['x-api-key'] || null,
      prompt: parsed && parsed.prompt, model: parsed && parsed.model, format: parsed && parsed.response_format, images: imgs.map((x) => String(x).slice(0, 30)) }) + '\n');
    if (req.url === '/api/version') { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"version":"0.13.5"}'); return; }
    if (req.url === '/api/tags') { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ models: ollamaModels.map((n) => ({ name: n + ':latest', model: n + ':latest' })) })); return; }
    if (req.url === '/api/pull' && req.method === 'POST') {
      res.writeHead(200, { 'content-type': 'application/x-ndjson' });
      const lines = [{ status: 'pulling manifest' }, { status: 'pulling 3e4cb1417446', total: 1000, completed: 400 }, { status: 'pulling 3e4cb1417446', total: 1000, completed: 1000 },
        { status: 'verifying sha256 digest' }, { status: 'success' }];
      let i = 0;
      const tick = () => { if (i < lines.length) { res.write(JSON.stringify(lines[i++]) + '\n'); setTimeout(tick, 60); } else { ollamaModels.push(parsed.model); res.end(); } };
      tick(); return;
    }
    if (req.url === '/api/create' && req.method === 'POST') {
      ollamaModels.push(parsed.model);
      fs.appendFileSync(log, JSON.stringify({ method: 'CREATE', url: req.url, model: parsed.model, from: parsed.from, ctx: parsed.parameters && parsed.parameters.num_ctx }) + '\n');
      res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"status":"success"}'); return;
    }
    if (req.url.startsWith('/anthropic/v1/models')) { // stand-in for api.anthropic.com
      const ok = /^sk-ant-good/.test(req.headers['x-api-key'] || '');
      res.writeHead(ok ? 200 : 401, { 'content-type': 'application/json' }); res.end(ok ? '{"data":[]}' : '{"error":"invalid x-api-key"}'); return;
    }
    if (req.url.startsWith('/v1/models')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ object: 'list', data })); return; }
    if (req.url.startsWith('/v1/images/generations') && req.method === 'POST') {
      let ctrl = {};
      try { ctrl = JSON.parse(fs.readFileSync(ctrlFile, 'utf8')); } catch {}
      const pinned = (parsed && parsed.model) || 'auto';
      const lim = ctrl.limited || [];
      if (lim.includes('*') || lim.includes(pinned)) {
        const via = pinned === 'auto' ? (ctrl.autoVia || 'cloudflare/flux-1-schnell') : pinned;
        res.writeHead(429, { 'content-type': 'application/json', 'x-routed-via': via });
        res.end(JSON.stringify({ error: { message: 'image generation error: daily free limit reached for ' + via } })); return;
      }
      if (ctrl.status) { res.writeHead(ctrl.status, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: { message: ctrl.message || 'No image provider has a usable key' } })); return; }
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'application/json', 'x-routed-via': pinned === 'auto' ? 'cloudflare/flux-2-klein' : pinned });
        res.end(JSON.stringify({ created: 1, data: [{ b64_json: png.toString('base64'), revised_prompt: ctrl.revised || undefined }] }));
      }, 150);
      return;
    }
    if (req.url.startsWith('/api/media/models')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ data: [
      { id: 'cloudflare/flux-1-schnell', modality: 'image', enabled: true }, { id: 'horde/stable-diffusion-xl', modality: 'image', enabled: true },
      { id: 'pollinations/flux', modality: 'image', enabled: false }, { id: 'kokoro-tts', modality: 'audio' } ] })); return; }
    if (req.url.startsWith('/api/models')) { res.writeHead(401, { 'content-type': 'application/json' }); res.end('{"error":"login required"}'); return; }
    res.writeHead(404); res.end();
  });
}).listen(+process.env.PORT, '127.0.0.1', () => console.log('mock listening'));
