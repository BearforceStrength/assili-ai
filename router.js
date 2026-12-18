// Smart model picking for ClaudeMac.
// Works out what kind of task a message is, then ranks the models that
// FreeLLMAPI lists at /v1/models for that task. Pure functions, no I/O,
// so main.js and test.js share exactly the same logic.
(function () {
  const TASKS = ['code', 'reasoning', 'writing', 'vision', 'quick', 'general'];
  const LABELS = {
    code: 'coding', reasoning: 'reasoning', writing: 'writing',
    vision: 'reading images', quick: 'a quick chat', general: 'general help', image: 'making an image',
  };

  // Asks for a picture to be made ("draw a dragon", "make me a logo"). These go to
  // FreeLLMAPI's image models instead of a chat model. SVG, code and pages stay with chat.
  const IMAGE_NOUN = '(image|picture|pic|photo|photograph|drawing|painting|illustration|artwork|art|logo|icon|wallpaper|background|poster|banner|portrait|sticker|thumbnail|avatar|pfp|profile picture|cover|meme|render|sketch|concept art)';
  const IMAGE_ASK = new RegExp('\\b(generate|make|create|draw|paint|design|render|produce|give me|show me|imagine|sketch|i want|i need|can you (make|draw|create|generate))\\b[^.?!\\n]{0,60}\\b' + IMAGE_NOUN + 's?\\b', 'i');
  const IMAGE_OF = new RegExp('^\\s*(an? )?' + IMAGE_NOUN + 's? of\\b', 'i');
  const DRAW = /^\s*(please\s+)?(draw|paint|sketch|imagine)\b/i;
  const NOT_IMAGE = /\b(svg|html|css|javascript|code|website|web ?page|web ?site|landing page|app|game|canvas|component|react|script|function|chart|graph|diagram|ascii)\b|\.(svg|html?|js|css)\b/i;
  const EDIT_ASK = /\b(make|change|turn|add|remove|replace|edit|recolou?r|colou?r|restyle|style|convert|transform|put|give|swap|fix|enhance|upscale|cartoonify|animate)\b/i;
  const QUESTION = /\?\s*$|^\s*(what|why|how|who|where|when|which|is|are|does|do|can you (tell|explain|read|describe)|describe|explain|read|tell me)\b/i;

  // 'image' = make a new picture, 'image-edit' = change an attached picture, or null.
  function imageIntent(prompt, hasImage) {
    const t = String(prompt || '').trim();
    if (!t || NOT_IMAGE.test(t)) return null;
    if (hasImage) return !QUESTION.test(t) && EDIT_ASK.test(t) ? 'image-edit' : null;
    if (IMAGE_ASK.test(t) || IMAGE_OF.test(t) || DRAW.test(t)) return 'image';
    return null;
  }

  // Keyword weights per task. A prompt gets the task with the highest total.
  const RULES = {
    code: [
      [/```/, 4],
      [/\.(js|ts|jsx|tsx|py|java|cs|cpp|c|h|go|rs|rb|php|swift|kt|lua|sh|ps1|bat|sql|json|ya?ml|toml|html?|css|scss|vue|svelte)\b/i, 3],
      [/\b(code|coding|function|class|method|bug|debug|error|exception|stack ?trace|compile|refactor|script|api|endpoint|regex|sql|database|npm|pip|git|repo|deploy|build|test|unit test|typescript|javascript|python|java|c\+\+|c#|rust|golang|react|node|electron|html|css|frontend|backend|app|website|web ?page|landing page|game|program|algorithm|install|terminal|command line|powershell|cli|lua|roblox|luau)\b/i, 2],
      [/\b(fix|implement|write a (function|script|program|class)|make (me )?(a|an) (app|site|website|game|page|tool|bot))\b/i, 2],
    ],
    reasoning: [
      [/\b(why|prove|proof|derive|reason|logic|puzzle|riddle|math|maths|equation|calculate|compute|solve|probability|statistics|integral|derivative|theorem)\b/i, 2],
      [/\b(analy[sz]e|analysis|compare|comparison|trade-?offs?|pros and cons|evaluate|plan|strategy|step by step|think through|figure out|decide|decision|explain (how|why))\b/i, 2],
      [/\d+\s*[-+*/^]\s*\d+/, 2],
    ],
    writing: [
      [/\b(write|rewrite|draft|edit|proofread|essay|story|poem|lyrics|letter|email|e-mail|cover letter|resume|cv|blog|article|post|caption|bio|speech|script for|slogan|tagline|summar(y|ize|ise)|paraphrase|translate|tone|grammar|copy ?writing|headline|newsletter)\b/i, 2],
    ],
    vision: [
      [/\.(png|jpe?g|gif|webp|bmp|heic|tiff?)\b/i, 4],
      [/\b(image|picture|photo|screenshot|screen shot|diagram in the|look at this|what('?s| is) in (this|the) (image|picture|photo))\b/i, 3],
    ],
  };

  function classify(prompt, hasImage) {
    const text = String(prompt || '');
    if (hasImage) return 'vision';
    const score = { code: 0, reasoning: 0, writing: 0, vision: 0 };
    for (const task of Object.keys(RULES)) {
      for (const [re, w] of RULES[task]) {
        const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
        const hits = (text.match(g) || []).length;
        score[task] += Math.min(hits, 3) * w;
      }
    }
    // An image needs a model that can see; that wins whenever it shows up strongly.
    if (score.vision >= 4) return 'vision';
    const words = text.trim().split(/\s+/).filter(Boolean).length;
    if (words > 250) score.reasoning += 2; // long, detailed asks need a strong thinker
    const best = Object.entries(score).sort((a, b) => b[1] - a[1])[0];
    if (best[1] >= 2) {
      // A "write me a script" ask is code, not prose.
      if (best[0] === 'writing' && score.code >= 2) return 'code';
      return best[0];
    }
    if (words <= 12) return 'quick';
    return 'general';
  }

  // A short follow-up ("yes, go ahead", "thanks") keeps the task of the reply before it,
  // so the same kind of model carries on the job.
  const GO_AHEAD = /^Edit files is on now\. Please go ahead\.$/;
  function taskFor(prompt, prevTask, hasImage) {
    const task = classify(prompt, hasImage);
    if (hasImage) return task;
    if (!prevTask || !TASKS.includes(prevTask)) return task;
    if (GO_AHEAD.test(String(prompt).trim())) return prevTask;
    const words = String(prompt).trim().split(/\s+/).filter(Boolean).length;
    if ((task === 'quick' || task === 'general') && words <= 30) return prevTask;
    return task;
  }

  // Model families and how good each is at each task (0 to 10).
  // Order matters: the first pattern that matches a model id wins.
  // Columns: code, reasoning, writing, quick (speed), general, vision.
  const FAMILIES = [
    [/qwen.*coder|qwen3-coder/i,                   { code: 10, reasoning: 7, writing: 5, quick: 6, general: 6 }],
    [/devstral|codestral/i,                        { code: 9, reasoning: 6, writing: 5, quick: 7, general: 6 }],
    [/deepseek.*(r1|reason|think)/i,               { code: 8, reasoning: 10, writing: 6, quick: 2, general: 7 }],
    [/deepseek/i,                                  { code: 9, reasoning: 8, writing: 8, quick: 5, general: 8 }],
    [/kimi|moonshot/i,                             { code: 9, reasoning: 8, writing: 8, quick: 5, general: 8 }],
    [/glm-?4\.\dv|glm.*vision/i,                   { code: 6, reasoning: 6, writing: 6, quick: 7, general: 6, vision: 8 }],
    [/glm-?(4\.[5-9]|5|6)/i,                       { code: 9, reasoning: 8, writing: 7, quick: 5, general: 8 }],
    [/glm/i,                                       { code: 6, reasoning: 6, writing: 6, quick: 6, general: 6 }],
    [/gpt-?oss/i,                                  { code: 8, reasoning: 9, writing: 7, quick: 6, general: 8 }],
    [/gpt-?5/i,                                    { code: 10, reasoning: 10, writing: 9, quick: 5, general: 10, vision: 9 }],
    [/gpt-?4\.1|gpt-?4o/i,                         { code: 8, reasoning: 7, writing: 8, quick: 8, general: 8, vision: 8 }],
    [/claude.*(opus|sonnet)/i,                     { code: 10, reasoning: 9, writing: 10, quick: 5, general: 9, vision: 9 }],
    [/claude.*haiku/i,                             { code: 7, reasoning: 6, writing: 7, quick: 9, general: 7, vision: 7 }],
    [/gemini.*pro/i,                               { code: 9, reasoning: 9, writing: 9, quick: 4, general: 9, vision: 10 }],
    [/gemini.*flash.*lite/i,                       { code: 6, reasoning: 5, writing: 6, quick: 10, general: 6, vision: 7 }],
    [/gemini.*flash/i,                             { code: 8, reasoning: 8, writing: 8, quick: 9, general: 8, vision: 9 }],
    [/gemini/i,                                    { code: 7, reasoning: 7, writing: 7, quick: 7, general: 7, vision: 8 }],
    [/qwen.*(vl|omni)/i,                           { code: 5, reasoning: 5, writing: 5, quick: 6, general: 6, vision: 8 }],
    [/qwen-?3\.[5-9]|qwen-?4/i,                     { code: 9, reasoning: 9, writing: 8, quick: 6, general: 9 }],
    [/qwen-?3.*(235|480)|qwen3-max|qwen-max/i,     { code: 8, reasoning: 9, writing: 8, quick: 4, general: 9 }],
    [/qwq/i,                                       { code: 7, reasoning: 9, writing: 5, quick: 2, general: 6 }],
    [/qwen/i,                                      { code: 7, reasoning: 7, writing: 7, quick: 7, general: 7 }],
    [/llama-?4.*maverick/i,                        { code: 7, reasoning: 7, writing: 8, quick: 7, general: 8, vision: 8 }],
    [/llama-?4.*scout/i,                           { code: 6, reasoning: 6, writing: 7, quick: 8, general: 7, vision: 7 }],
    [/llama.*(vision|11b-vision|90b-vision)/i,     { code: 4, reasoning: 4, writing: 5, quick: 6, general: 5, vision: 7 }],
    [/llama-?3\.[13].*(70b|405b)/i,                { code: 6, reasoning: 6, writing: 7, quick: 6, general: 7 }],
    [/llama/i,                                     { code: 4, reasoning: 4, writing: 5, quick: 8, general: 5 }],
    [/mistral.*large|mistral-medium/i,             { code: 7, reasoning: 7, writing: 8, quick: 6, general: 8 }],
    [/pixtral/i,                                   { code: 5, reasoning: 5, writing: 6, quick: 6, general: 6, vision: 8 }],
    [/mistral.*small|ministral|mistral-?7b/i,      { code: 5, reasoning: 5, writing: 6, quick: 9, general: 6, vision: 6 }],
    [/mistral|mixtral/i,                           { code: 5, reasoning: 5, writing: 6, quick: 7, general: 6 }],
    [/nemotron.*ultra/i,                           { code: 7, reasoning: 8, writing: 7, quick: 4, general: 8 }],
    [/nemotron.*(super|49b)/i,                     { code: 7, reasoning: 7, writing: 6, quick: 6, general: 7 }],
    [/nemotron.*(lightning|nano|mini)/i,           { code: 5, reasoning: 5, writing: 5, quick: 10, general: 5 }],
    [/nemotron/i,                                  { code: 6, reasoning: 6, writing: 6, quick: 7, general: 6 }],
    [/minimax/i,                                   { code: 8, reasoning: 8, writing: 7, quick: 5, general: 8 }],
    [/command-?a|command-?r\+|command-r-plus/i,    { code: 6, reasoning: 6, writing: 8, quick: 6, general: 7 }],
    [/command/i,                                   { code: 5, reasoning: 5, writing: 7, quick: 7, general: 6 }],
    [/gemma-?3/i,                                  { code: 5, reasoning: 5, writing: 6, quick: 8, general: 6, vision: 6 }],
    [/gemma/i,                                     { code: 4, reasoning: 4, writing: 5, quick: 8, general: 5 }],
    [/phi-?4/i,                                    { code: 5, reasoning: 6, writing: 5, quick: 8, general: 5 }],
    [/mimo/i,                                      { code: 8, reasoning: 8, writing: 7, quick: 6, general: 7 }],
    [/hermes/i,                                    { code: 6, reasoning: 6, writing: 7, quick: 7, general: 7 }],
    [/cogito|olmo|granite|ling-|ernie/i,           { code: 5, reasoning: 5, writing: 6, quick: 7, general: 6 }],
    [/grok/i,                                      { code: 8, reasoning: 8, writing: 8, quick: 6, general: 8, vision: 7 }],
  ];
  const UNKNOWN = { code: 4, reasoning: 4, writing: 4, quick: 5, general: 4 };

  // Router entries that FreeLLMAPI lists alongside real models.
  const isRouterEntry = (id) => /^(auto|fusion)(:|$)/i.test(id) || /^claude-/i.test(id);

  // Size from the id, like "70b" or "235b-a22b"; bigger usually means stronger but slower.
  function sizeB(id) {
    const m = String(id).match(/(\d+(?:\.\d+)?)\s*b\b/i);
    return m ? parseFloat(m[1]) : null;
  }

  function score(model, task) {
    const id = String(model.id || '');
    const fam = (FAMILIES.find(([re]) => re.test(id)) || [null, UNKNOWN])[1];
    if (task === 'vision') {
      if (typeof fam.vision !== 'number') return null; // can't see images
      return fam.vision;
    }
    let s = fam[task] != null ? fam[task] : fam.general;
    const size = sizeB(id);
    if (size != null) {
      if (task === 'quick') s += size <= 20 ? 1 : size >= 200 ? -1 : 0;
      else s += size >= 200 ? 1 : size < 15 ? -1 : 0;
    }
    if (/(lite|mini|nano|lightning|flash|fast|turbo|instant)/i.test(id)) s += task === 'quick' ? 1 : -0.5;
    if (/(thinking|reason|r1\b)/i.test(id) && task === 'reasoning') s += 0.5;
    // A large context window helps long coding and reasoning sessions.
    const ctx = model.context_window || model.context_length;
    if (ctx && ctx >= 128000 && (task === 'code' || task === 'reasoning')) s += 0.5;
    return s;
  }

  // Image, video, speech and embedding models share the list but can't chat.
  const MEDIA = /flux|stable-?diffusion|sdxl|sd-?3|dall-?e|imagen|midjourney|playground-v|kandinsky|hidream|seedream|recraft|ideogram|gpt-image|image-gen|text-to-image|txt2img|whisper|tts|speech|audio|embed|bge-|e5-|rerank|veo|kling|wan-?2|hunyuan-?video|ltx-?video|video-gen|moderation|guard\b/i;
  function isMedia(m) {
    const kind = String(m.type || m.kind || m.modality || m.category || m.task || '').toLowerCase();
    if (/image|video|audio|speech|embed|tts|transcri|rerank/.test(kind) && !/chat|text|llm|language/.test(kind)) return true;
    const out = (m.architecture && m.architecture.output_modalities) || m.output_modalities;
    if (Array.isArray(out) && out.length && !out.includes('text')) return true;
    return MEDIA.test(m.id);
  }

  // Is a model usable right now? Claude Code needs tool calling and a decent context.
  function usable(m) {
    if (!m || typeof m.id !== 'string' || !m.id) return false;
    if (isRouterEntry(m.id)) return false;
    if (isMedia(m)) return false;
    if (m.available === false) return false;
    if (m.execution_status && m.execution_status !== 'ready') return false;
    if (Array.isArray(m.supported_parameters) && m.supported_parameters.length && !m.supported_parameters.includes('tools')) return false;
    const ctx = m.context_window || m.context_length;
    if (ctx && ctx < 32000) return false;
    return true;
  }

  // What this computer has learned about each model: how often it answered,
  // how often it failed, how fast it was and thumbs up or down from the user.
  // stats[id] = { ok, fail, lastFail, ms, up, down, byTask: { code: { ok, fail, up, down } } }
  function learned(stat, task, now) {
    if (!stat) return 0;
    let s = 0;
    const t = (stat.byTask && stat.byTask[task]) || {};
    const ok = (stat.ok || 0), fail = (stat.fail || 0);
    // Reliability: a model that keeps failing drops, one that keeps answering rises a little.
    if (ok + fail >= 2) s += ((ok + 1) / (ok + fail + 2) - 0.7) * 3;
    // A failure in the last half hour usually means its free limit ran out; give it a rest.
    if (stat.lastFail && now - stat.lastFail < 30 * 60000) s -= 3 * (1 - (now - stat.lastFail) / (30 * 60000));
    // The user's own thumbs up or down count most, and most for the same kind of task.
    s += Math.max(-3, Math.min(3, ((t.up || 0) - (t.down || 0)) * 0.75 + ((stat.up || 0) - (stat.down || 0)) * 0.25));
    // Speed matters for quick chats: under 3 seconds to start is great, over 20 is poor.
    if (task === 'quick' && stat.ms) s += stat.ms < 3000 ? 1 : stat.ms > 20000 ? -1 : 0;
    return s;
  }

  // FreeLLMAPI's own intelligence and speed ranks (1 is best), when its dashboard API shares them.
  function rankBoost(r, task) {
    if (!r) return null;
    const pick = task === 'quick' ? r.speed : r.intelligence;
    return typeof pick === 'number' ? pick : null; // already 0..10 (see normalizeRanks)
  }
  function normalizeRanks(rows) {
    const out = {};
    const list = (Array.isArray(rows) ? rows : []).filter((r) => r && (r.modelId || r.model_id || r.id));
    const scale = (key) => {
      const vals = list.map((r) => r[key]).filter((v) => typeof v === 'number' && v > 0).sort((a, b) => a - b);
      return (v) => {
        if (typeof v !== 'number' || v <= 0 || !vals.length) return undefined;
        const pos = vals.findIndex((x) => x >= v);
        return 10 - (9 * Math.max(0, pos)) / Math.max(1, vals.length - 1);
      };
    };
    const intel = scale('intelligenceRank'), speed = scale('speedRank');
    const intel2 = scale('intelligence_rank'), speed2 = scale('speed_rank');
    for (const r of list) {
      const id = String(r.modelId || r.model_id || r.id);
      const i = intel(r.intelligenceRank) ?? intel2(r.intelligence_rank);
      const sp = speed(r.speedRank) ?? speed2(r.speed_rank);
      if (i == null && sp == null) continue;
      const prev = out[id];
      if (!prev || (i || 0) > (prev.intelligence || 0)) out[id] = { intelligence: i, speed: sp };
    }
    return out;
  }
  // Match a /v1/models id like "qwen/qwen3-coder:free" to a dashboard row id like "qwen3-coder".
  function findRank(ranks, id) {
    if (!ranks) return null;
    if (ranks[id]) return ranks[id];
    const bare = (x) => String(x).toLowerCase().replace(/:free$/, '').split('/').pop();
    const b = bare(id);
    for (const k of Object.keys(ranks)) if (bare(k) === b) return ranks[k];
    return null;
  }

  // The router fallback to use after the direct picks, per task.
  const ROUTER = { code: 'auto:smart', reasoning: 'auto:smart', writing: 'auto', vision: 'auto', quick: 'auto:fast', general: 'auto' };

  // Best models for a task, best first, then FreeLLMAPI's own router as the last try.
  function rankModels(models, task, max, opts) {
    const limit = max || 3;
    const o = opts || {};
    const now = o.now || Date.now();
    const list = (Array.isArray(models) ? models : []).filter(usable)
      .map((m, i) => {
        let s = score(m, task);
        if (s == null) return { id: m.id, s, i };
        const r = task === 'vision' ? null : rankBoost(findRank(o.ranks, m.id), task);
        if (r != null) s = s * 0.6 + r * 0.4; // blend our family table with FreeLLMAPI's live ranks
        s += learned(o.stats && o.stats[m.id], task, now);
        return { id: m.id, s, i };
      })
      .filter((x) => x.s != null)
      .sort((a, b) => b.s - a.s || a.i - b.i);
    const seen = new Set();
    const picks = [];
    for (const x of list) {
      if (seen.has(x.id)) continue;
      seen.add(x.id);
      picks.push(x.id);
      if (picks.length >= limit) break;
    }
    const routerIds = new Set((models || []).map((m) => m && m.id));
    let router = ROUTER[task] || 'auto';
    // Only use a router profile the server actually lists, else plain auto.
    if (routerIds.size && !routerIds.has(router)) router = 'auto';
    if (!picks.includes(router)) picks.push(router);
    return picks;
  }

  function pick(models, prompt, max) {
    const task = classify(prompt);
    return { task, label: LABELS[task], candidates: rankModels(models, task, max) };
  }

  // Errors every model would hit (FreeLLMAPI down, bad key), so trying another wastes time.
  function isOutage(text) {
    return /ECONNREFUSED|ENOTFOUND|invalid (api )?key|unauthori[sz]ed|\b401\b|\b403\b|authentication|forbidden/i.test(String(text || ''));
  }
  // FreeLLMAPI's "keys are paused" means that provider is out of free use;
  // its own router can still reach other providers, so jump straight to it.
  function isPaused(text) {
    return /keys? (are|is) paused|add keys|free limits?|quota/i.test(String(text || ''));
  }
  function isRetryable(text) {
    const t = String(text || '');
    if (isOutage(t)) return false;
    return isPaused(t) || /\b(429|500|502|503|504|529)\b|rate.?limit|overloaded|too many requests|model.{0,40}(not found|unavailable|not available|unsupported|does not exist)|unrecognized_model|unknown model|invalid model|no endpoints|exhausted|timed? ?out|timeout|ECONNRESET|socket hang up|upstream|provider (error|returned)/i.test(t);
  }
  // What to do after a failed try: 'next' model, skip to the 'router', or 'stop'.
  function retryPlan(text) {
    if (!isRetryable(text)) return 'stop';
    return isPaused(text) ? 'router' : 'next';
  }

  const MODEL_ID = /^[\w.:\/@+-]{1,200}$/;
  const validModelId = (id) => typeof id === 'string' && MODEL_ID.test(id);


  // ---------- picture models ----------
  const PICTURE_ID = /flux|stable-?diffusion|sdxl|sd-?3|dall-?e|imagen|playground-v|kandinsky|hidream|seedream|recraft|ideogram|gpt-image|image|txt2img|dreamshaper|juggernaut|lucid|phoenix|kolors|cogview|janus|nano-?banana|turbo-?diffusion|horde/i;
  const NOT_PICTURE = /video|tts|speech|audio|whisper|embed|rerank|transcri|moderation|vision-?instruct|-vl\b|caption/i;

  // Is this error a free limit, a busy provider, or a provider that broke, so another model may work?
  function imageLimited(status, text) {
    const t = String(text || '');
    if (status === 401 || status === 403 || status === 404 || status === 405) return false;
    if (status === 429) return true;
    if (/rate.?limit|quota|limit (reached|exceeded)|exceeded|exhaust|too many requests|credits?|daily|per (day|minute|hour)|free (tier|plan|uses)|usage limit|capacity|overloaded|busy|try again later|neurons/i.test(t)) return true;
    return status === 500 || status === 502 || status === 504 || status === 529;
  }

  // The id to pin a picture model by: the router may report "platform/model" in a header.
  function imageModelIds(list) {
    const out = [];
    for (const m of Array.isArray(list) ? list : []) {
      if (!m) continue;
      const id = typeof m === 'string' ? m : (m.id || m.modelId || m.model_id || m.model || '');
      if (typeof id !== 'string' || !validModelId(id) || isRouterEntry(id)) continue;
      if (typeof m === 'object') {
        if (m.enabled === false || m.available === false) continue;
        if (m.execution_status && m.execution_status !== 'ready') continue;
        const kind = String(m.modality || m.type || m.kind || m.category || m.task || '').toLowerCase();
        const outMods = (m.architecture && m.architecture.output_modalities) || m.output_modalities;
        const saysImage = /image/.test(kind) || (Array.isArray(outMods) && outMods.includes('image'));
        const saysOther = kind && !/image/.test(kind);
        if (saysOther) continue;
        if (!saysImage && (!PICTURE_ID.test(id) || NOT_PICTURE.test(id))) continue;
      } else if (!PICTURE_ID.test(id) || NOT_PICTURE.test(id)) continue;
      if (!out.includes(id)) out.push(id);
    }
    return out;
  }

  // Order picture models to try next: skip ones resting after a limit, best record first.
  function imageOrder(ids, rec, now, skip) {
    const r = rec || {};
    const seen = new Set((skip || []).map(String));
    const list = [];
    for (const id of ids || []) {
      if (seen.has(id)) continue;
      seen.add(id);
      const s = r[id] || {};
      if (s.until && s.until > now) continue;
      const ok = s.ok || 0, fail = s.fail || 0;
      const rel = (ok + 1) / (ok + fail + 2);
      const fresh = s.lastOk ? Math.max(0, 1 - (now - s.lastOk) / (7 * 864e5)) * 0.2 : 0;
      list.push({ id, v: rel + fresh });
    }
    return list.sort((a, b) => b.v - a.v).map((x) => x.id);
  }

  const api = { imageLimited, imageModelIds, imageOrder, TASKS, LABELS, classify, taskFor, imageIntent, isMedia, learned, normalizeRanks, findRank, score, usable, rankModels, pick, isRetryable, isOutage, isPaused, retryPlan, isRouterEntry, validModelId };
  if (typeof module !== 'undefined') module.exports = api; else window.Router = api;
})();
