// Jarvis: the deep voice, the greeting by name and the optional inbox brief.
// Uses $, bridge and state from renderer.js. Speech uses the computer's own voices (Web Speech).
/* global $, bridge */
const Jarvis = { cfg: { name: '', voice: true, greet: true }, voice: null };

// Pick the deepest-sounding voice the computer has: a male English voice where one exists.
function pickVoice() {
  const all = (window.speechSynthesis && speechSynthesis.getVoices()) || [];
  if (!all.length) return null;
  const en = all.filter((v) => /^en/i.test(v.lang));
  const pool = en.length ? en : all;
  const male = /(David|Guy|Mark|Daniel|Alex|Fred|Arthur|Christopher|Eric|Ryan|Thomas|George|James|Brian|Aaron|Male|Rishi|Oliver)/i;
  return pool.find((v) => male.test(v.name) && /natural|online|neural/i.test(v.name)) || pool.find((v) => male.test(v.name)) || pool[0];
}
if (window.speechSynthesis) {
  Jarvis.voice = pickVoice();
  speechSynthesis.addEventListener && speechSynthesis.addEventListener('voiceschanged', () => { Jarvis.voice = pickVoice(); paintVoiceInfo(); });
}

// Turn a reply into something worth hearing: no code, links, tables or markdown marks.
function speakable(text) {
  return String(text || '')
    .replace(/```[\s\S]*?```/g, ' I put the code on screen. ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/^\s*\|.*\|\s*$/gm, ' ')
    .replace(/^#+\s*/gm, '')
    .replace(/[*_~>#]+/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 700);
}

function speak(text, force) {
  if (!window.speechSynthesis) return false;
  if (!force && !Jarvis.cfg.voice) return false;
  const t = speakable(text);
  if (!t) return false;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(t);
  if (Jarvis.voice) u.voice = Jarvis.voice;
  u.pitch = 0.45; // lower than normal for the deep Jarvis sound
  u.rate = 0.95;
  speechSynthesis.speak(u);
  window.__lastSpoken = t; // read by the automatic tests
  return true;
}
function stopSpeaking() { if (window.speechSynthesis) speechSynthesis.cancel(); }
window.speakReply = (text) => speak(text);
window.stopSpeaking = stopSpeaking;

function paintVoiceInfo() {
  const info = $('jvVoiceInfo');
  if (!info) return;
  if (!window.speechSynthesis) { info.textContent = 'This computer has no speech voices, so replies stay on screen.'; return; }
  const v = Jarvis.voice || pickVoice();
  info.textContent = v ? 'Voice: ' + v.name + '. Uses your computer\'s own voices.'
    : 'No voices found yet. On Linux, install speech-dispatcher and espeak-ng for speech.';
}

function showBanner(text) {
  let b = $('jarvisBanner');
  if (!b) {
    b = document.createElement('div');
    b.id = 'jarvisBanner';
    b.className = 'jarvis-banner';
    b.setAttribute('role', 'status');
    const main = $('main');
    const anchor = $('messages');
    main.insertBefore(b, anchor);
  }
  b.textContent = '';
  const icon = document.createElement('span');
  icon.className = 'jarvis-dot';
  icon.textContent = '◉';
  const words = document.createElement('span');
  words.className = 'jarvis-words';
  words.textContent = text;
  const x = document.createElement('button');
  x.className = 'icon-btn';
  x.title = 'Dismiss';
  x.setAttribute('aria-label', 'Dismiss');
  x.textContent = '×';
  x.addEventListener('click', () => { b.remove(); stopSpeaking(); });
  b.append(icon, words, x);
}

async function brief(withMail) {
  let r;
  try { r = await bridge.jarvisBrief(withMail); } catch { r = null; }
  if (!r) return null;
  showBanner(r.text);
  speak(r.text, true);
  return r;
}

function fillHelp(email) {
  const help = $('jvHelp');
  bridge.jarvisProvider(email).then((p) => {
    if (!email) { help.textContent = ''; return; }
    if (p && p.microsoft) { help.textContent = 'Outlook and Hotmail accounts can\'t connect this way, because Microsoft turned off app passwords for personal accounts.'; return; }
    if (p && p.host) {
      if (!$('jvHost').value) $('jvHost').value = p.host;
      help.textContent = p.name === 'Gmail'
        ? 'Gmail needs 2-Step Verification on, then an app password from myaccount.google.com/apppasswords. Work accounts may have app passwords turned off by their admin.'
        : p.name + ' needs an app password from its security settings, not your normal password.';
      return;
    }
    help.textContent = 'Add your mail server below. Your provider\'s help pages list it as the IMAP server.';
  }).catch(() => {});
}

async function openJarvis() {
  const s = await bridge.jarvisGet();
  Jarvis.cfg = s;
  $('jvName').value = s.name;
  $('jvVoice').checked = s.voice;
  $('jvGreet').checked = s.greet;
  $('jvEmail').value = s.email;
  $('jvHost').value = s.host;
  $('jvPass').value = '';
  $('jvPass').placeholder = s.hasPassword ? 'Saved. Type a new one to change it.' : '16-letter app password, not your normal password';
  $('jvResult').textContent = '';
  fillHelp(s.email);
  paintVoiceInfo();
  $('jarvis').hidden = false;
  $('jvName').focus();
}
async function saveBasics() {
  Jarvis.cfg = await bridge.jarvisSave({ name: $('jvName').value, voice: $('jvVoice').checked, greet: $('jvGreet').checked });
}
function closeJarvis() { saveBasics(); $('jarvis').hidden = true; }

$('jarvisBtn').addEventListener('click', openJarvis);
$('jarvisDone').addEventListener('click', closeJarvis);
$('jarvisClose').addEventListener('click', closeJarvis);
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('jarvis').hidden) closeJarvis(); });
for (const id of ['jvName', 'jvVoice', 'jvGreet']) $(id).addEventListener('change', saveBasics);
$('jvEmail').addEventListener('change', () => fillHelp($('jvEmail').value.trim()));
$('jvTestVoice').addEventListener('click', async () => {
  await saveBasics();
  const name = Jarvis.cfg.name;
  speak((name ? 'Hello, ' + name + '. ' : 'Hello. ') + 'All systems are online. What are we building today?', true);
});
$('jvBrief').addEventListener('click', async () => { await saveBasics(); closeJarvis(); brief(true); });
$('jvTest').addEventListener('click', async () => {
  const patch = { email: $('jvEmail').value.trim(), host: $('jvHost').value.trim() };
  if ($('jvPass').value) patch.password = $('jvPass').value;
  await saveBasics();
  Jarvis.cfg = await bridge.jarvisSave(patch);
  $('jvPass').value = '';
  $('jvResult').textContent = 'Checking your inbox...';
  const r = await bridge.jarvisBrief(true);
  $('jvResult').textContent = r && r.mail && r.mail.ok
    ? 'Connected. ' + r.mail.unread + ' unread email' + (r.mail.unread === 1 ? '' : 's') + '.'
    : 'Not connected yet. ' + ((r && r.mail && r.mail.error) || 'Add your email and app password.');
});
$('jvForget').addEventListener('click', async () => {
  Jarvis.cfg = await bridge.jarvisSave({ forget: true });
  $('jvEmail').value = ''; $('jvHost').value = ''; $('jvPass').value = '';
  $('jvResult').textContent = 'Email disconnected, and the app password is deleted from this computer.';
});

// Greet once when the app opens.
(async () => {
  try {
    Jarvis.cfg = await bridge.jarvisGet();
    if (Jarvis.cfg.greet && Jarvis.cfg.name) setTimeout(() => brief(!!Jarvis.cfg.email), 600);
  } catch {}
})();
