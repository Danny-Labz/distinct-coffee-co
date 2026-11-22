// netlify/functions/yours-ai.js
// OPTIONAL: richer copy for Distinct. Yours (taste identity line, drink names, "why we made this").
// The recipe itself is locked: the engine decides every ingredient and amount. This only writes words,
// and anything it writes is checked before it's used. If ANTHROPIC_API_KEY isn't set, or the call is slow
// or fails validation, the page simply keeps the engine's own wording.
//
// Env: ANTHROPIC_API_KEY (required to enable), YOURS_AI_MODEL (optional, default claude-haiku-5-5)
const KEY = process.env.ANTHROPIC_API_KEY;
const MODEL = process.env.YOURS_AI_MODEL || 'claude-haiku-5-5';
const MAX_BODY = 12 * 1024;
const json = (statusCode, obj) => ({ statusCode, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(obj) });

// very small per-instance rate limit (each warm function instance)
const hits = new Map();
function limited(ip) {
  const now = Date.now(), win = 60000, max = 20;
  const arr = (hits.get(ip) || []).filter(t => now - t < win);
  arr.push(now); hits.set(ip, arr);
  if (hits.size > 5000) hits.clear();
  return arr.length > max;
}

const BANNED = /\b(health|healthy|healthier|allerg\w*|safe|gluten[- ]free|dairy[- ]free|nut[- ]free|vegan|keto|low[- ]?carb|sugar[- ]free|caffeine[- ]free|decaf|cure|boost\w*|detox|immun\w*|calorie\w*|guilt[- ]free|starbucks|dunkin|peet'?s|nespresso|blue bottle|kill|sexy|drunk|booze|vodka|rum|whiskey)\b/i;
const CRUDE = /\b(fuck|shit|bitch|cunt|nigg|fag|slut|whore|nazi|rape|dick|pussy|cock)/i;
const clean = (s, n) => (typeof s === 'string' ? s.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').replace(/^["'“]+|["'”]+$/g, '').trim() : '').slice(0, n);
const word = t => new RegExp(`(^|[^a-z])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z]|$)`, 'i');

/** Does the text mention an ingredient that isn't in this drink? (term "vanilla" is fine if "sugar-free vanilla" is in it) */
function strayIngredient(text, allowed, all) {
  const ok = t => allowed.some(a => a.includes(t) || t.includes(a));
  return all.some(t => t.length > 2 && !ok(t) && word(t).test(text));
}

const SYSTEM = `You write short copy for "Distinct. Yours", the personalized drink experience of Distinct. Coffee Co., a mobile specialty coffee cart.
Brand voice: minimal, warm, premium, quietly playful. Black-and-white aesthetic. Never cheesy, no emoji, no exclamation marks.
You receive a guest's taste answers and up to three drinks whose recipes are FINAL. You never change, add or remove ingredients or amounts.
Write:
- identity.title: a fun taste archetype, "The ___", max 28 characters (you may keep the one provided).
- identity.line: one or two sentences starting with "You", max 200 characters, describing how they like their drinks, based only on their answers.
- for each drink, in the same order: names (exactly 3 options, 1–4 words, max 28 characters each, evocative, no people's names, no brand or trademark names, no ingredient that isn't in that drink) and why (one sentence, max 230 characters, second person, explaining how the drink matches their answers, mentioning only ingredients listed for that drink).
Never make health, nutrition, allergen, dietary or caffeine claims. Never mention price or availability.
Reply with JSON only, no prose, in exactly this shape:
{"identity":{"title":"...","line":"..."},"drinks":[{"names":["...","...","..."],"why":"..."}]}`;

exports.handler = async (event) => {
  if (event.httpMethod !== 'POST') return json(405, { error: 'Method not allowed' });
  if (!KEY) return json(501, { error: 'AI copy not enabled' });
  if ((event.body || '').length > MAX_BODY) return json(413, { error: 'Too large' });
  const ip = event.headers['x-nf-client-connection-ip'] || event.headers['client-ip'] || 'x';
  if (limited(ip)) return json(429, { error: 'Slow down' });

  let body;
  try { body = JSON.parse(event.body || '{}'); } catch (e) { return json(400, { error: 'Bad JSON' }); }
  const drinks = (Array.isArray(body.drinks) ? body.drinks : []).slice(0, 3).map(d => ({
    kind: clean(d.kind, 40),
    lines: (Array.isArray(d.lines) ? d.lines : []).slice(0, 10).map(l => clean(l, 70)),
    terms: (Array.isArray(d.terms) ? d.terms : []).slice(0, 12).map(t => clean(t, 40).toLowerCase()).filter(Boolean),
  }));
  if (!drinks.length) return json(400, { error: 'No drinks' });
  const allTerms = (Array.isArray(body.all_terms) ? body.all_terms : []).slice(0, 120).map(t => clean(t, 40).toLowerCase()).filter(Boolean);
  const p = body.profile || {};
  const input = {
    answers: {
      boldness_1to5: +p.boldness || 3, sweetness_1to5: +p.sweetness || 3,
      loves: (p.loves || []).slice(0, 3).map(x => clean(x, 20)), skips: (p.skips || []).slice(0, 8).map(x => clean(x, 20)),
      texture: clean(p.texture, 10), adventure_1to3: +p.adventure || 2, base: clean(p.base, 12), temperature: clean(p.temp, 8),
    },
    suggested_identity: { title: clean(body.identity?.title, 40), line: clean(body.identity?.line, 240) },
    drinks: drinks.map(d => ({ drink: d.kind, recipe: d.lines })),
  };

  try {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 6500);
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST', signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', 'x-api-key': KEY, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: MODEL, max_tokens: 700, temperature: 0.8, system: SYSTEM, messages: [{ role: 'user', content: JSON.stringify(input) }] }),
    });
    clearTimeout(timer);
    if (!res.ok) { console.error('yours-ai upstream', res.status, (await res.text()).slice(0, 300)); return json(502, { error: 'Upstream error' }); }
    const data = await res.json();
    const text = (data.content || []).map(c => c.text || '').join('');
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) return json(502, { error: 'No JSON' });
    const out = JSON.parse(m[0]);

    // ── validate: drop anything that breaks a rule, keep the rest ──
    const result = { drinks: drinks.map(() => ({})) };
    const title = clean(out.identity?.title, 40), line = clean(out.identity?.line, 220);
    if (title && /^The\s/.test(title) && title.length <= 30 && !BANNED.test(title) && !CRUDE.test(title)) (result.identity = result.identity || {}).title = title;
    if (line && /^You/.test(line) && !BANNED.test(line) && !CRUDE.test(line) && !strayIngredient(line, [], allTerms)) (result.identity = result.identity || {}).line = line;
    (Array.isArray(out.drinks) ? out.drinks : []).slice(0, drinks.length).forEach((d, i) => {
      const allowed = drinks[i].terms;
      const names = (Array.isArray(d.names) ? d.names : []).map(n => clean(n, 32))
        .filter(n => n && n.length <= 30 && n.split(' ').length <= 5 && !BANNED.test(n) && !CRUDE.test(n) && !strayIngredient(n, allowed, allTerms));
      if (names.length) result.drinks[i].names = [...new Set(names)].slice(0, 3);
      const why = clean(d.why, 260);
      if (why && why.length >= 40 && !BANNED.test(why) && !CRUDE.test(why) && !strayIngredient(why, allowed, allTerms)) result.drinks[i].why = why;
    });
    return json(200, { ...result, model: MODEL });
  } catch (err) {
    console.error('yours-ai error:', err.message);
    return json(502, { error: 'AI unavailable' });
  }
};
