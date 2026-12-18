// The Plugins menu: switch extra skills on and off. Uses $, el, btn and bridge from renderer.js.
/* global $, el, btn, bridge */
async function paintPlugins() {
  const body = $('pluginsBody');
  body.textContent = '';
  let s;
  try { s = await bridge.pluginsStatus(); } catch { s = null; }
  if (!s) { body.append(el('setup-note', 'Couldn\'t load the plugins.')); return; }
  body.append(el('setup-note', 'Plugins give the AI extra skills. They work with every model, free or paid. Changes apply to your next message.'));
  for (const p of s.plugins) {
    const card = el('setup-card plugin-card');
    const lab = el('plugin-row', null, 'label');
    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = p.on; cb.dataset.id = p.id;
    const off = p.needs === 'node' && !s.hasNode;
    const text = el('setup-text');
    text.append(el('setup-title', p.name), el('setup-detail', p.about + (off ? ' Node.js isn\'t on this computer, so this one waits until it is.' : '')));
    lab.append(cb, text);
    card.append(lab);
    cb.addEventListener('change', async () => { await bridge.pluginsSet(p.id, cb.checked); });
    body.append(card);
  }
  if (s.plugins.some((p) => p.needs === 'node') && !s.hasNode) {
    body.append(el('setup-note', 'Browser Control and Live Library Docs need Node.js, free from nodejs.org. Install it, then press Check again.'));
    const row = el('setup-actions');
    row.append(btn('pill', 'Check again', async () => { await bridge.pluginsRecheckNode(); paintPlugins(); }));
    body.append(row);
  }
}
function openPlugins() { $('plugins').hidden = false; paintPlugins(); }
function closePlugins() { $('plugins').hidden = true; }
$('pluginsBtn').addEventListener('click', openPlugins);
$('pluginsDone').addEventListener('click', closePlugins);
$('pluginsClose').addEventListener('click', closePlugins);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('plugins').hidden) closePlugins(); });
