// Jarvis greeting: reads how many unread emails are in the person's own inbox and who the
// newest ones are from, using IMAP with their own app password. Only the sender's name and
// the subject are read out. Nothing from the mail is ever sent to an AI model.
const Setup = require('./setup');

// Known mail providers. Outlook.com and Hotmail are left out on purpose: Microsoft turned
// off app passwords for IMAP on personal accounts, so they need a sign-in this app can't do.
const PROVIDERS = [
  { match: /@(gmail|googlemail)\.com$/i, host: 'imap.gmail.com', help: 'https://myaccount.google.com/apppasswords', name: 'Gmail' },
  { match: /@(yahoo|ymail|rocketmail)\.[a-z.]+$/i, host: 'imap.mail.yahoo.com', help: 'https://login.yahoo.com/myaccount/security/', name: 'Yahoo Mail' },
  { match: /@(icloud|me|mac)\.com$/i, host: 'imap.mail.me.com', help: 'https://account.apple.com/account/manage', name: 'iCloud Mail' },
  { match: /@aol\.com$/i, host: 'imap.aol.com', help: 'https://login.aol.com/account/security', name: 'AOL Mail' },
  { match: /@(gmx)\.[a-z.]+$/i, host: 'imap.gmx.com', help: '', name: 'GMX' },
  { match: /@(zoho)\.[a-z.]+$/i, host: 'imap.zoho.com', help: '', name: 'Zoho Mail' },
  { match: /@(fastmail)\.[a-z.]+$/i, host: 'imap.fastmail.com', help: 'https://app.fastmail.com/settings/security/apps', name: 'Fastmail' },
];
const MICROSOFT = /@(outlook|hotmail|live|msn)\.[a-z.]+$/i;

function provider(email) {
  const e = String(email || '').trim();
  if (MICROSOFT.test(e)) return { microsoft: true };
  return PROVIDERS.find((p) => p.match.test(e)) || null;
}

function settings() {
  const c = Setup.getConfig().jarvis || {};
  return {
    name: typeof c.name === 'string' ? c.name : '',
    email: typeof c.email === 'string' ? c.email : '',
    host: typeof c.host === 'string' ? c.host : '',
    port: Number(c.port) > 0 ? Number(c.port) : 993,
    greet: c.greet !== false,
    voice: c.voice !== false,
    hasPassword: !!Setup.getSecret('mailPassword'),
  };
}

function save(patch) {
  const cur = Setup.getConfig().jarvis || {};
  const next = { ...cur };
  for (const k of ['name', 'email', 'host']) if (typeof patch[k] === 'string') next[k] = patch[k].trim().slice(0, 200);
  if (patch.port !== undefined) next.port = Number(patch.port) > 0 ? Number(patch.port) : 993;
  for (const k of ['greet', 'voice']) if (typeof patch[k] === 'boolean') next[k] = patch[k];
  if (patch.email && !patch.host) { const p = provider(patch.email); if (p && p.host) next.host = p.host; }
  Setup.saveConfig({ jarvis: next });
  if (typeof patch.password === 'string') Setup.setSecret('mailPassword', patch.password.replace(/\s+/g, ''));
  if (patch.forget) { Setup.setSecret('mailPassword', ''); next.email = ''; next.host = ''; Setup.saveConfig({ jarvis: next }); }
  return settings();
}

// Keep only plain words from a header: no links, no addresses, no control characters.
function clean(s, max) {
  return String(s || '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/https?:\/\/\S+/gi, '')
    .replace(/<[^>]*>/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max || 80);
}

async function check() {
  const s = settings();
  if (process.env.CLAUDEMAC_FAKE_MAIL) {
    const f = JSON.parse(process.env.CLAUDEMAC_FAKE_MAIL);
    if (f.error) return { ok: false, error: f.error };
    return { ok: true, unread: f.unread, latest: (f.latest || []).map((m) => ({ from: clean(m.from, 40), subject: clean(m.subject) })) };
  }
  if (!s.email) return { ok: false, error: 'No email connected yet.' };
  if (MICROSOFT.test(s.email)) return { ok: false, error: 'Outlook and Hotmail accounts need a Microsoft sign-in that Assili AI can\'t do yet.' };
  const pass = Setup.getSecret('mailPassword');
  if (!pass) return { ok: false, error: 'Add your app password first.' };
  if (!s.host) return { ok: false, error: 'Add your mail server (IMAP), for example imap.gmail.com.' };
  const { ImapFlow } = require('imapflow');
  const client = new ImapFlow({ host: s.host, port: s.port, secure: true, auth: { user: s.email, pass }, logger: false, socketTimeout: 20000 });
  try {
    await client.connect();
    const lock = await client.getMailboxLock('INBOX');
    try {
      const uids = (await client.search({ seen: false }, { uid: true })) || [];
      const newest = uids.slice(-3).reverse();
      const latest = [];
      if (newest.length) {
        for await (const msg of client.fetch(newest, { envelope: true }, { uid: true })) {
          const f = msg.envelope && msg.envelope.from && msg.envelope.from[0];
          latest.push({ uid: msg.uid, from: clean(f ? (f.name || (f.address || '').split('@')[0]) : 'someone', 40), subject: clean(msg.envelope && msg.envelope.subject) });
        }
        latest.sort((a, b) => b.uid - a.uid);
      }
      return { ok: true, unread: uids.length, latest: latest.map(({ from, subject }) => ({ from, subject })) };
    } finally { lock.release(); }
  } catch (e) {
    const msg = String((e && (e.responseText || e.message)) || e);
    if (/auth|credential|login|password/i.test(msg)) return { ok: false, error: 'The email or app password wasn\'t accepted. Use an app password, not your normal password.' };
    return { ok: false, error: 'Couldn\'t reach your mail: ' + clean(msg, 120) };
  } finally {
    try { await client.logout(); } catch {}
  }
}

// "Good evening, Thomas. You have 3 unread emails. The newest is from Dana, about the order."
function greeting(name, res, hour) {
  const h = hour === undefined ? new Date().getHours() : hour;
  const part = h < 5 ? 'Working late' : h < 12 ? 'Good morning' : h < 18 ? 'Good afternoon' : 'Good evening';
  const who = clean(name, 30);
  const lines = [who ? `${part}, ${who}.` : `${part}.`];
  if (!res) return lines[0] + ' All systems are ready.';
  if (!res.ok) return lines[0] + ' All systems are ready, but I couldn\'t check your email.';
  if (!res.unread) lines.push('Your inbox is clear. No unread emails.');
  else {
    lines.push(`You have ${res.unread} unread email${res.unread === 1 ? '' : 's'}.`);
    const n = res.latest[0];
    if (n) lines.push(`The newest is from ${n.from || 'someone'}${n.subject ? ', about ' + n.subject : ''}.`);
  }
  lines.push('What are we building today?');
  return lines.join(' ');
}

module.exports = { provider, settings, save, check, greeting, clean };
