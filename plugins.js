// Plugins: extra skills the person can switch on in the Plugins menu.
// A plugin either adds instructions (no install), or adds a tool server that Claude Code
// starts with npx (needs Node.js; nothing runs until the plugin is switched on).
const IS_WIN = process.platform === 'win32';
const npx = (...pkg) => (IS_WIN ? { command: 'cmd', args: ['/c', 'npx', '-y', ...pkg] } : { command: 'npx', args: ['-y', ...pkg] });

const PLUGINS = [
  {
    id: 'careful', name: 'Careful Coder', on: true,
    about: 'Plans bigger jobs first, reads its own code again for bugs, and runs a project\'s tests when Edit files is on.',
    prompt: 'CAREFUL CODER: for anything longer than a few lines, first think through the plan, then write the code, then re-read it line by line for bugs, edge cases, unhandled errors and security problems before answering. When editing a project, read the files you change first, keep its style, and if it has tests, run them and fix what fails.',
  },
  {
    id: 'games', name: 'Game Studio', on: true,
    about: 'Bigger and better games: levels, enemies with simple AI, power-ups, touch and gamepad controls, and 3D with three.js when asked.',
    prompt: 'GAME STUDIO: plan the game loop, entities and states before coding. Add levels or waves, enemies with simple behaviours, power-ups, a HUD, mobile touch controls and Gamepad API support. For 3D, use three.js from cdn.jsdelivr.net as an ES module with lighting, shadows and a camera that follows the player. Keep a steady 60 fps: reuse objects and avoid work inside the draw loop.',
  },
  {
    id: 'websites', name: 'Website Pro', on: true,
    about: 'Websites ready to publish: page title and sharing tags, readable for everyone, fast, and with sections a real business would have.',
    prompt: 'WEBSITE PRO: include a proper title, meta description, Open Graph tags and an inline SVG favicon. Use semantic HTML, alt text, visible focus states and colour contrast that passes WCAG AA. For a business site include a hero with a clear call to action, services, about, reviews, contact with a working mailto or tel link, and a footer. Keep it fast: no heavy libraries for simple effects.',
  },
  {
    id: 'tests', name: 'Test Writer', on: false,
    about: 'Adds tests for new code, so mistakes show up early.',
    prompt: 'TEST WRITER: when you write or change a function, also write tests for it with the project\'s test tool, or with a small self-checking script when it has none, covering normal cases, edge cases and errors.',
  },
  {
    id: 'simple', name: 'Explain Simply', on: false,
    about: 'Explains answers and code in plain words, for people who are new to coding.',
    prompt: 'EXPLAIN SIMPLY: the user is new to coding. Explain in plain everyday words, define any technical term the first time, keep explanations short, and after code say in two or three sentences what it does and how to use it.',
  },
  {
    id: 'browser', name: 'Browser Control', on: false, needs: 'node',
    about: 'Lets the AI open pages in a real browser, click around and check that a game or site really works. Needs Node.js.',
    mcp: npx('@playwright/mcp@latest'),
    prompt: 'BROWSER CONTROL: you have browser tools. After making a page or game, open it with the browser tools, check the console for errors and try the main buttons or controls, then fix anything broken before answering.',
  },
  {
    id: 'docs', name: 'Live Library Docs', on: false, needs: 'node',
    about: 'Looks up today\'s docs for code libraries, so code uses current versions. Free, with a daily limit. Needs Node.js.',
    mcp: npx('@upstash/context7-mcp'),
    prompt: 'LIVE LIBRARY DOCS: before using a library or framework API you are not sure about, look up its current documentation with the docs tools.',
  },
];

// Which plugins are on: saved choices first, then each plugin's default.
function enabled(saved) {
  const s = saved && typeof saved === 'object' ? saved : {};
  return PLUGINS.filter((p) => (typeof s[p.id] === 'boolean' ? s[p.id] : p.on));
}
// The extra instructions and tool servers for one run. Tool plugins are left out when
// Node.js isn't on the computer, so a missing npx never breaks a chat.
function forRun(saved, hasNode) {
  const on = enabled(saved).filter((p) => !p.mcp || hasNode);
  const servers = {};
  for (const p of on) if (p.mcp) servers[p.id] = p.mcp;
  return {
    prompt: on.map((p) => p.prompt).join(' '),
    servers: Object.keys(servers).length ? servers : null,
    allowedTools: Object.keys(servers).map((id) => 'mcp__' + id),
  };
}

module.exports = { PLUGINS, enabled, forRun };
