#!/usr/bin/env node
// Stand-in for Claude Code in tests: prints stream-json like `claude -p` does.
// Behaviour is set by the control file in MOCK_CTRL and the prompt text.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const argv = process.argv.slice(2);
if (argv.includes('--version')) { process.stdout.write('2.1.0 (Claude Code)\n'); process.exit(0); }
const flag = (n) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : undefined; };
const model = flag('--model') || '';
const resume = flag('--resume') || null;
const mode = flag('--permission-mode');
const ctrl = (() => { try { return JSON.parse(fs.readFileSync(process.env.MOCK_CTRL, 'utf8')); } catch { return {}; } })();
let prompt = '';
process.stdin.on('data', (d) => (prompt += d));
process.stdin.on('end', run);

const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run() {
  const settings = flag('--settings') ? JSON.parse(fs.readFileSync(flag('--settings'), 'utf8')) : null;
  const mcp = flag('--mcp-config') ? JSON.parse(fs.readFileSync(flag('--mcp-config'), 'utf8')) : null;
  fs.appendFileSync(process.env.MOCK_LOG, JSON.stringify({ argv, model, resume, mode, prompt, cwd: process.cwd(), retries: process.env.CLAUDE_CODE_MAX_RETRIES || null,
    base: process.env.ANTHROPIC_BASE_URL || null, auth: process.env.ANTHROPIC_AUTH_TOKEN || null, apiKey: process.env.ANTHROPIC_API_KEY || null,
    settings, mcp, system: flag('--append-system-prompt') || '', allowed: flag('--allowedTools') || null }) + '\n');
  const local = !!(settings && settings.env && settings.env.ANTHROPIC_AUTH_TOKEN === 'ollama');
  if (ctrl.failRouter && !local) ctrl.failAll = ctrl.failRouter;
  const session = resume || crypto.randomUUID();
  out({ type: 'system', subtype: 'init', session_id: session, model: model || 'default' });
  const err = (ctrl.fail || {})[model] || (ctrl.failAll ? ctrl.failAll : null);
  if (err) {
    out({ type: 'assistant', session_id: session, message: { model: '<synthetic>', content: [{ type: 'text', text: err }] } });
    out({ type: 'result', subtype: 'success', is_error: true, result: err, session_id: session, duration_ms: 40 });
    process.exit(1);
  }
  if (/slow/.test(prompt)) { await sleep(30000); }
  const realModel = model && !/^auto/.test(model) ? model : 'routed/picked-by-freellmapi';
  const say = async (text) => {
    out({ type: 'stream_event', session_id: session, event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } } });
    for (const chunk of text.match(/[\s\S]{1,12}/g)) {
      out({ type: 'stream_event', session_id: session, event: { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: chunk } } });
      await sleep(5);
    }
  };
  const denials = [];
  if (/write file/.test(prompt) || /Edit files is on now/.test(prompt)) {
    if (mode !== 'acceptEdits') {
      denials.push({ tool_name: 'Write', tool_use_id: 'w1', tool_input: { file_path: path.join(process.cwd(), 'hello.html') } });
      await say('I tried to save hello.html but the write was blocked.');
    } else {
      const file = path.join(process.cwd(), 'hello.html');
      out({ type: 'stream_event', session_id: session, event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', id: 'w1', name: 'Write' } } });
      out({ type: 'assistant', session_id: session, message: { model: realModel, content: [{ type: 'tool_use', id: 'w1', name: 'Write', input: { file_path: file, content: '<h1>Hello file</h1>' } }] } });
      fs.writeFileSync(file, '<!DOCTYPE html><html><body style="background:#e8f2ff"><h1 id="t">Hello from a file</h1></body></html>');
      out({ type: 'user', session_id: session, message: { content: [{ type: 'tool_result', tool_use_id: 'w1', content: 'File created successfully at: ' + file }] } });
      await say('I saved hello.html in your folder.');
    }
  } else if (/broken game/i.test(prompt)) {
    await say('Here is the game:\n\n```html\n<!DOCTYPE html>\n<html><head><title>G</title></head><body><canvas id=c></canvas><script>\nvar best = localStorage.getItem(\'best\') || 0;\nlocalStorage.setItem(\'best\', 5);\ndocument.title = \'best=\' + localStorage.getItem(\'best\');\nundefinedFunction();\n</script></body></html>\n```\n');
  } else if (/good game/i.test(prompt)) {
    await say('Here is the game:\n\n```html\n<!DOCTYPE html>\n<html><head><title>G</title></head><body><h1 id=t>ok</h1><script>\nlocalStorage.setItem(\'best\', 7); sessionStorage.setItem(\'s\', 1); document.cookie = \'a=1\';\ndocument.getElementById(\'t\').textContent = \'best \' + localStorage.getItem(\'best\');\n</script></body></html>\n```\n');
  } else if (/Attached files/.test(prompt)) {
    await say('I read the attached file.');
  } else if (/page|website|html/i.test(prompt)) {
    await say('Here is your page:\n\n```html\n<!DOCTYPE html>\n<html><body style="font-family:sans-serif"><h1>Shop</h1><p>Open daily.</p></body></html>\n```\n');
  } else if (/bash/.test(prompt)) {
    denials.push({ tool_name: 'Bash', tool_use_id: 'b1', tool_input: { command: 'rm x' } });
    await say('That command was blocked.');
  } else {
    await say(`Answer from ${realModel}. **Done.**`);
  }
  out({ type: 'assistant', session_id: session, message: { model: realModel, content: [{ type: 'text', text: 'x' }] } });
  out({ type: 'result', subtype: 'success', is_error: false, result: 'done', session_id: session, duration_ms: 1234, permission_denials: denials });
}
