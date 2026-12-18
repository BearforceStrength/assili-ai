// Shared helpers for ClaudeMac: a small safe Markdown renderer and the code that
// folds Claude Code's stream-json events into the reply being shown.
// Loaded by the window (window.Lib) and by test.js (module.exports).
(function () {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

  // Inline Markdown on text that is already escaped.
  function inline(s) {
    const codes = [];
    s = s.replace(/`([^`\n]+)`/g, (_, c) => { codes.push(c); return '\u0000' + (codes.length - 1) + '\u0000'; });
    s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, t, u) => `<a href="${u}" data-ext="1">${t}</a>`);
    s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+[^\s<).,;:!?'"])/g, (_, p, u) => `${p}<a href="${u}" data-ext="1">${u}</a>`);
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>').replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>').replace(/(^|[^_\w])_([^_\n]+)_(?!\w)/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => `<code>${codes[+i]}</code>`);
  }

  // Markdown to HTML. Everything is escaped first, so model output can't inject markup.
  function md(src) {
    const lines = String(src || '').replace(/\r\n?/g, '\n').split('\n');
    const out = [];
    let i = 0, para = [], list = null;
    const flushPara = () => { if (para.length) { out.push('<p>' + para.map((l) => inline(esc(l))).join('<br>') + '</p>'); para = []; } };
    const flushList = () => { if (list) { out.push(`<${list.tag}>` + list.items.map((t) => `<li>${inline(esc(t))}</li>`).join('') + `</${list.tag}>`); list = null; } };
    while (i < lines.length) {
      const line = lines[i];
      const fence = line.match(/^\s*(```+|~~~+)\s*([\w+#.-]*)/);
      if (fence) {
        flushPara(); flushList();
        const mark = fence[1], lang = fence[2].toLowerCase(), body = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith(mark)) body.push(lines[i++]);
        i++; // closing fence (or end of text while still streaming)
        out.push(`<pre data-lang="${esc(lang)}"><code>${esc(body.join('\n'))}</code></pre>`);
        continue;
      }
      const h = line.match(/^(#{1,6})\s+(.*)$/);
      const ul = line.match(/^\s*[-*+]\s+(.*)$/);
      const ol = line.match(/^\s*\d+[.)]\s+(.*)$/);
      if (h) { flushPara(); flushList(); out.push(`<h${h[1].length}>${inline(esc(h[2]))}</h${h[1].length}>`); }
      else if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) { flushPara(); flushList(); out.push('<hr>'); }
      else if (/^\s*>\s?/.test(line)) { flushPara(); flushList(); out.push(`<blockquote>${inline(esc(line.replace(/^\s*>\s?/, '')))}</blockquote>`); }
      else if (ul || ol) {
        flushPara();
        const tag = ul ? 'ul' : 'ol';
        if (!list || list.tag !== tag) { flushList(); list = { tag, items: [] }; }
        list.items.push((ul || ol)[1]);
      } else if (!line.trim()) { flushPara(); flushList(); }
      else { flushList(); para.push(line); }
      i++;
    }
    flushPara(); flushList();
    return out.join('');
  }

  // Which code blocks or files the preview panel can show.
  function previewKind(lang, code) {
    const l = String(lang || '').toLowerCase();
    const c = String(code || '').trimStart().slice(0, 200).toLowerCase();
    if (l === 'svg' || (l === 'xml' && c.startsWith('<svg')) || (!l && c.startsWith('<svg'))) return 'svg';
    if (l === 'html' || l === 'htm' || c.startsWith('<!doctype html') || c.startsWith('<html')) return 'html';
    return null;
  }
  const fileKind = (file) => { const m = String(file || '').match(/\.(html?|svg)$/i); return m ? (m[1].toLowerCase() === 'svg' ? 'svg' : 'html') : null; };

  const base = (p) => String(p || '').split(/[\\/]/).pop();
  const short = (s, n) => { s = String(s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

  // A one-line label for a tool step, like "Read index.html" or "Bash npm test".
  function toolLabel(b) {
    const i = b.input || {};
    let arg = '';
    if (i.file_path || i.notebook_path || i.path) arg = base(i.file_path || i.notebook_path || i.path);
    else if (i.command) arg = short(i.command, 60);
    else if (i.pattern) arg = short(i.pattern, 50);
    else if (i.url) arg = short(i.url, 60);
    else if (i.query) arg = short(i.query, 60);
    else if (i.description) arg = short(i.description, 60);
    else if (i.prompt) arg = short(i.prompt, 50);
    return (b.name + ' ' + arg).trim();
  }
  const clip = (s, n) => (s.length > n ? s.slice(0, n) + `\n… (${s.length - n} more characters)` : s);
  const resultText = (c) => (typeof c === 'string' ? c : (c || []).map((x) => x.text || (x.type === 'image' ? '[image]' : '')).join('\n'));

  // Folds one `claude --output-format stream-json` line into the reply being shown.
  // msg.parts is the visible process in stream order: thinking, text and tool steps.
  // ClaudeMac's own events (claudemac_route, claudemac_fallback) say which model was picked.
  function applyEvent(msg, ev) {
    if (!ev || typeof ev !== 'object') return {};
    if (ev.type === 'claudemac_route') {
      msg.route = { task: ev.task, label: ev.label, model: ev.model || '', candidates: ev.candidates || [], note: ev.note || '' };
      return {};
    }
    if (ev.type === 'claudemac_image') {
      // A picture made by FreeLLMAPI's image models, saved by the app.
      if (typeof ev.name === 'string' && /^img-[\w-]+\.(png|jpe?g|webp|gif)$/i.test(ev.name)) {
        (msg.images = msg.images || []).push({ name: ev.name, model: typeof ev.model === 'string' ? ev.model : '' });
        if (ev.model) msg.model = ev.model;
      }
      return {};
    }
    if (ev.type === 'claudemac_fallback') {
      // The last model failed before showing anything, so start the reply over on the next one.
      (msg.fallbacks = msg.fallbacks || []).push({ from: ev.from || '', to: ev.to || '', reason: ev.reason || '' });
      if (msg.route) msg.route.model = ev.to || '';
      msg.text = ''; msg.parts = [];
      delete msg.error; delete msg.denied; delete msg.model;
      return { reset: true, sessionId: ev.restore_session || null };
    }
    if (ev.parent_tool_use_id) return {}; // sub-agent traffic, not part of the answer
    const parts = (msg.parts = msg.parts || []);
    if (typeof msg.text !== 'string') msg.text = '';
    const toolPart = (id) => parts.find((p) => p.type === 'tool' && p.id === id);
    if (ev.type === 'stream_event') {
      const e = ev.event || {}, b = e.content_block || {}, d = e.delta || {};
      if (e.type === 'content_block_start') {
        if (b.type === 'text' && msg.text && !msg.text.endsWith('\n')) msg.text += '\n\n';
        if (b.type === 'text' || b.type === 'thinking') parts.push({ type: b.type, text: '' });
        if (b.type === 'tool_use' && !toolPart(b.id)) parts.push({ type: 'tool', id: b.id, label: b.name });
      }
      const cur = parts[parts.length - 1];
      if (d.type === 'text_delta') { msg.text += d.text; if (cur && cur.type === 'text') cur.text += d.text; else parts.push({ type: 'text', text: d.text }); }
      if (d.type === 'thinking_delta' && cur && cur.type === 'thinking') cur.text += d.thinking;
    } else if (ev.type === 'assistant') {
      const m = ev.message || {};
      if (m.model && m.model !== '<synthetic>') msg.model = m.model; // the model FreeLLMAPI actually routed to
      for (const b of m.content || []) {
        if (b.type !== 'tool_use') continue;
        let p = toolPart(b.id);
        if (!p) parts.push((p = { type: 'tool', id: b.id }));
        p.label = toolLabel(b);
        p.input = clip(JSON.stringify(b.input || {}, null, 2), 3000);
        if (/^(Write|Edit|MultiEdit)$/.test(b.name) && b.input && b.input.file_path) p.file = b.input.file_path;
      }
    } else if (ev.type === 'user') {
      for (const b of (ev.message && ev.message.content) || []) {
        const p = b.type === 'tool_result' && toolPart(b.tool_use_id);
        if (p) { p.result = clip(resultText(b.content), 3000); p.error = !!b.is_error; }
      }
    } else if (ev.type === 'result') {
      msg.ms = ev.duration_ms;
      const denied = (ev.permission_denials || []).map((d) => d.tool_name);
      if (denied.length) msg.denied = [...new Set(denied)]; // -p mode can't ask, so the app has to
      if (ev.is_error) msg.error = ev.result || 'Claude reported an error.';
      else if (!msg.text && ev.result) msg.text = ev.result;
      if (msg.text && !parts.some((p) => p.type === 'text')) parts.push({ type: 'text', text: msg.text });
    }
    return ev.session_id ? { sessionId: ev.session_id } : {};
  }

  const toMarkdown = (chat) => `# ${chat.title}\n\n` + chat.messages.map((m) =>
    (m.role === 'user' ? '**You:**' : `**Claude**${m.model ? ` (${m.model})` : ''}:`) + '\n\n' + (m.text || m.error || '') +
    (m.images || []).map((i) => `\n\n[Picture: ${i.name}]`).join('') +
    (m.files || []).map((f) => `\n\n[Attached: ${f.name}]`).join('') + '\n').join('\n');

  const api = { md, esc, applyEvent, toMarkdown, previewKind, fileKind, toolLabel, base };
  if (typeof module !== 'undefined') module.exports = api; else window.Lib = api;
})();
