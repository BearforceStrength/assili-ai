// Stand-in for an installer in tests: prints a few lines like a real one would.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  for (const l of ['Setting up Claude Code...', 'Downloading 42%', 'Claude Code installed']) { console.log(l); await sleep(80); }
  process.exit(0);
})();
