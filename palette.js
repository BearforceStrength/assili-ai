// Command palette: Ctrl+K (Cmd+K on a Mac) opens a list of actions and chats to jump to.
(function () {
  const box = $('palette'), input = $('palInput'), list = $('palList');
  let items = [], pick = 0, lastFocus = null;
  const click = (id) => () => $(id).click();
  function actions() {
    const a = [
      ['pen', 'New chat', 'Ctrl N', () => newChat()],
      ['image', imageMode ? 'Stop making pictures' : 'Make a picture', '', click('imgMode')],
      ['clip', 'Attach files or pictures', '', click('attach')],
      ['folder', 'Change the working folder', '', click('folder')],
      ['code', state.allowEdits ? 'Stop the AI editing files' : 'Let the AI edit files in the folder', '', click('edits')],
      ['cpu', 'Choose which AI answers', '', () => { const m = $('model'); m.focus(); try { m.showPicker(); } catch {} }],
      ['download', 'Export this chat', '', click('export')],
      ['sliders', 'Setup: free AI, Claude and keys', '', click('setupBtn')],
      ['blocks', 'Plugins', '', click('pluginsBtn')],
      ['mic', 'Jarvis voice and email', '', click('jarvisBtn')],
    ];
    for (const [k, v] of Object.entries(themes)) if (k !== state.theme) a.push(['contrast', 'Theme: ' + v, '', () => { setTheme(k); save(); }]);
    return a.map(([ic, label, key, run]) => ({ ic, label, key, run, group: 'Actions' }));
  }
  function chatsList() {
    return state.chats.filter((c) => c.id !== state.current).slice(0, 50).map((c) => ({ ic: 'chat', label: c.title, key: '', group: 'Chats', run: () => { closePreview(); clearAttachments(); state.current = c.id; save(); render(); } }));
  }
  function draw() {
    const q = input.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const all = actions().concat(chatsList());
    items = all.filter((it) => q.every((w) => it.label.toLowerCase().includes(w)));
    if (pick >= items.length) pick = Math.max(0, items.length - 1);
    list.textContent = '';
    if (!items.length) { list.append(el('pal-none', 'Nothing matches. Press Enter to ask the AI instead.')); return; }
    let group = '';
    items.forEach((it, i) => {
      if (it.group !== group) { group = it.group; list.append(el('pal-group', group)); }
      const row = btn('pal-item' + (i === pick ? ' on' : ''), null, () => run(i));
      row.setAttribute('role', 'option'); row.setAttribute('aria-selected', i === pick ? 'true' : 'false'); row.id = 'pal-' + i;
      row.tabIndex = -1;
      row.append(icon(it.ic), el('pal-label', it.label, 'span'));
      if (it.key) row.append(el('pal-key', it.key, 'kbd'));
      row.addEventListener('mousemove', () => { if (pick !== i) { pick = i; mark(); } });
      list.append(row);
    });
    input.setAttribute('aria-activedescendant', 'pal-' + pick);
  }
  function mark() {
    list.querySelectorAll('.pal-item').forEach((r) => { const on = r.id === 'pal-' + pick; r.classList.toggle('on', on); r.setAttribute('aria-selected', on ? 'true' : 'false'); if (on) r.scrollIntoView({ block: 'nearest' }); });
    input.setAttribute('aria-activedescendant', 'pal-' + pick);
  }
  function open() { lastFocus = document.activeElement; box.hidden = false; input.value = ''; pick = 0; draw(); input.focus(); }
  function close(back) { box.hidden = true; if (back !== false && lastFocus && lastFocus.focus) lastFocus.focus(); }
  function run(i) {
    const it = items[i];
    if (!it) { const text = input.value.trim(); close(false); if (text) { $('input').value = text; $('input').dispatchEvent(new Event('input')); $('input').focus(); } return; }
    close(false); it.run();
  }
  window.Palette = { open, close };
  input.addEventListener('input', () => { pick = 0; draw(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); if (items.length) { pick = (pick + 1) % items.length; mark(); } }
    else if (e.key === 'ArrowUp') { e.preventDefault(); if (items.length) { pick = (pick - 1 + items.length) % items.length; mark(); } }
    else if (e.key === 'Enter') { e.preventDefault(); run(pick); }
    else if (e.key === 'Escape') { e.preventDefault(); close(); }
  });
  box.addEventListener('mousedown', (e) => { if (e.target === box) close(); });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); box.hidden ? open() : close(); }
  });
  $('palBtn').addEventListener('click', open);
  $('palHint').addEventListener('click', (e) => { e.preventDefault(); open(); });
  if (bridge.platform === 'darwin') document.querySelectorAll('kbd').forEach((k) => { k.textContent = k.textContent.replace('Ctrl', '⌘'); });
})();
