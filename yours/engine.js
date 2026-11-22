// yours/engine.js
// ─────────────────────────────────────────────────────────────────────────────
// Distinct. Yours — deterministic recipe engine.
//
//   profileFromAnswers(answers)                       → TasteProfile
//   generateRecommendations(profile, opts)            → { recommendations: [3 recipes], … }
//   rebuild(recipe, changes, profile, opts)           → the same drink, re-validated after a tweak
//   encodeRecipe / decodeRecipe                       → compact share / QR payload
//   flavorIdFrom(vectors)                             → aggregate taste fingerprint (future Flavor ID)
//
// Pure functions, no network, no randomness (same input → same output), so it runs the same in the
// browser, a kiosk, a Netlify function or a future app, and is unit-testable.
//
// Rules that always hold (hard constraints, applied BEFORE any scoring):
//   • anything matching a guest's "avoid" (incl. *_trace tags) is never used
//   • kiosk mode only uses ingredients marked on hand
//   • temperature / base choices are respected; a template never gets an ingredient it doesn't allow
//   • acidic flavors never meet dairy-style milk; clashing pairs are never combined
//   • quantities stay inside each template's bounds; floral/strong syrups are capped
// ─────────────────────────────────────────────────────────────────────────────
import {
  INGREDIENTS, TEMPLATES, FLAVOR_DIMS, FLAVOR_FAMILIES, AVOID_TAGS, CLASHES, GOOD_PAIRS, SKIP_SPECIFIC,
  byId, templateById, DEFAULT_ON_HAND, CATALOG_VERSION,
} from './catalog.js';

export const ENGINE_VERSION = 'rules-v2';
export const WEIGHTS = { taste_match: 0.35, flavor_harmony: 0.25, recipe_balance: 0.2, novelty_fit: 0.1, operational_fit: 0.1 };

const STEP = [10, 30, 50, 70, 90];                       // 5-step answers → 0..100
const clamp = (v, a = 0, b = 100) => Math.max(a, Math.min(b, v));
const half = v => Math.round(v * 2) / 2;
const pairKey = (a, b) => (a < b ? a + '|' + b : b + '|' + a);
const CLASH = new Set(CLASHES.map(([a, b]) => pairKey(a, b)));
const GOOD = new Set(GOOD_PAIRS.map(([a, b]) => pairKey(a, b)));
const DAIRY_STYLE = new Set(['whole_milk', 'two_percent', 'half_and_half']);
const FLAVOR_ROLES = new Set(['syrup', 'sauce', 'puree', 'sweetener']);
const MILK_ORDER = ['whole_milk', 'oat_milk', 'two_percent', 'almond_milk', 'soy_milk', 'coconut_milk', 'half_and_half'];

// ───────────────────────────── survey → profile ─────────────────────────────
/**
 * answers: { temp:'iced'|'hot'|'either', base:'espresso'|'matcha'|'cold_brew'|'any', sweetness:1-5,
 *            strength:1-5 (coffee boldness, or matcha intensity), flavors:[family…], skip:[family|specific…],
 *            texture:'light'|'creamy'|'foam', milk:<milk id>|'none'|'any', avoid:[allergen…],
 *            caffeine:'regular'|'reduced'|'free', adventure:1-3 }
 */
export function profileFromAnswers(a = {}) {
  const sweetStep = clamp(Math.round(a.sweetness || 3), 1, 5);
  const strengthStep = clamp(Math.round(a.strength || 3), 1, 5);
  const adventure = clamp(Math.round(a.adventure || 2), 1, 3);
  const avoid = (a.avoid || []).filter(x => x !== 'none');
  const preferred = (a.flavors || []).filter(f => FLAVOR_FAMILIES[f]).slice(0, 3);
  // dislikes: whole families (skip anything led by that flavor) + specific ingredients. Never overrides a loved family.
  const skip = (a.skip || []).filter(x => (FLAVOR_FAMILIES[x] && !preferred.includes(x)) || SKIP_SPECIFIC[x]);
  const skipFamilies = skip.filter(x => FLAVOR_FAMILIES[x]);
  const dislikedIds = new Set(skip.flatMap(x => SKIP_SPECIFIC[x] ? SKIP_SPECIFIC[x].ids : []));
  for (const f of skipFamilies) {
    const dim = FLAVOR_FAMILIES[f].dim;
    for (const i of INGREDIENTS) if (['syrup', 'sauce', 'puree', 'sweetener', 'topping', 'foam'].includes(i.role) && (i.flavors[dim] || 0) >= 0.5) dislikedIds.add(i.id);
  }
  const caffeine = ['reduced', 'free'].includes(a.caffeine) ? a.caffeine : avoid.includes('caffeine') ? 'reduced' : 'regular';
  return {
    schema: 1,
    temperature: ['iced', 'hot'].includes(a.temp) ? a.temp : 'either',
    base_preference: ['espresso', 'matcha', 'cold_brew'].includes(a.base) ? a.base : 'any',
    sweetness: STEP[sweetStep - 1], sweet_step: sweetStep,
    coffee_intensity: STEP[strengthStep - 1], strength_step: strengthStep,
    creaminess: a.texture === 'light' ? 25 : a.texture === 'foam' ? 70 : 75,
    texture: ['light', 'creamy', 'foam'].includes(a.texture) ? a.texture : 'creamy',
    preferred_flavors: preferred,
    disliked_flavors: skipFamilies, disliked_specific: skip.filter(x => SKIP_SPECIFIC[x]), disliked_ingredient_ids: [...dislikedIds],
    milk_preference: a.milk && (a.milk === 'none' || byId[a.milk]?.role === 'milk') ? a.milk : 'any',
    allergen_exclusions: avoid.filter(x => AVOID_TAGS[x]),
    caffeine, less_caffeine: caffeine === 'reduced', decaf: caffeine === 'free',
    adventurousness: (adventure - 1) * 50, adventure,
  };
}

// ───────────────────────────── availability + exclusions ─────────────────────
function makeContext(profile, opts = {}) {
  const mode = opts.mode === 'kiosk' ? 'kiosk' : 'online';
  const onHand = new Set(opts.onHand && opts.onHand.length ? opts.onHand : DEFAULT_ON_HAND);
  const blocked = new Set(profile.allergen_exclusions.flatMap(x => AVOID_TAGS[x] || []));
  const disliked = new Set(profile.disliked_ingredient_ids || []);
  const usable = i => !!i && i.active !== false
    && !(i.allergens || []).some(t => blocked.has(t))
    && !disliked.has(i.id)
    && (mode === 'online' || onHand.has(i.id));
  return { mode, onHand, blocked, usable, notes: [] };
}

// ───────────────────────────── building one drink ───────────────────────────
function chooseMilk(t, profile, ctx) {
  if (t.milk === 'none') return { milk: null };
  const pref = profile.milk_preference;
  if (pref === 'none') return t.milk === 'required' ? { invalid: true } : { milk: null };
  if (pref !== 'any') {
    const p = byId[pref];
    if (ctx.usable(p)) return { milk: p };
    const conflict = (p.allergens || []).some(tag => ctx.blocked.has(tag));
    // preferred milk conflicts with an avoid, or isn't on hand → closest safe stand-in (same dairy/non-dairy family first)
    const dairy = DAIRY_STYLE.has(pref);
    const alt = MILK_ORDER.map(id => byId[id]).filter(m => ctx.usable(m) && DAIRY_STYLE.has(m.id) === dairy)[0]
      || MILK_ORDER.map(id => byId[id]).filter(ctx.usable)[0];
    if (!alt) return t.milk === 'required' ? { invalid: true } : { milk: null };
    return { milk: alt, substitution: { want: pref, use: alt.id, why: conflict ? 'avoid' : 'out' } };
  }
  // no preference: optional-milk drinks stay black unless they asked for creamy
  if (t.milk === 'optional' && profile.texture !== 'creamy') return { milk: null };
  const wantCream = profile.texture === 'light' ? 0.5 : 0.8;
  const options = MILK_ORDER.map(id => byId[id]).filter(ctx.usable).filter(m => m.id !== 'half_and_half' || t.milk === 'optional');
  if (!options.length) return t.milk === 'required' ? { invalid: true } : { milk: null };
  options.sort((a, b) => Math.abs(a.creamy - wantCream) - Math.abs(b.creamy - wantCream) || MILK_ORDER.indexOf(a.id) - MILK_ORDER.indexOf(b.id));
  return { milk: options[0] };
}

function affinity(i, profile) {
  const prefs = profile.preferred_flavors.map(f => FLAVOR_FAMILIES[f].dim);
  if (!prefs.length) {
    // no stated flavors: lean on crowd favourites, scaled by how adventurous they are
    const prior = { vanilla: 0.7, caramel: 0.65, mocha: 0.55, hazelnut: 0.45, brown_sugar: 0.45, honey: 0.4, white_mocha: 0.4 }[i.id] || 0.2;
    return prior * (1 - 0.5 * (i.novelty || 0)) + 0.25 * (i.novelty || 0) * profile.adventurousness / 100;
  }
  const hits = prefs.map(d => i.flavors[d] || 0);
  return Math.max(...hits) + 0.25 * hits.reduce((s, v) => s + v, 0);
}

function allocate(flavors, totalPumps, t) {
  // split the template's sweetness budget between 1–2 flavors (primary gets more), respecting caps
  const strongCap = Math.ceil(t.sizeOz / 8);                     // e.g. lavender ≤ 2 pumps in 12–16 oz
  const out = [];
  if (!flavors.length) return out;
  const wsum = flavors.reduce((s, f) => s + f.aff, 0) || 1;
  flavors.forEach((f, idx) => {
    let share = flavors.length === 1 ? 1 : Math.max(idx === 0 ? 0.5 : 0, f.aff / wsum);
    if (flavors.length === 2 && idx === 1) share = 1 - out[0].share;
    if (f.ing.maxShare && flavors.length > 1) share = Math.min(share, f.ing.maxShare);
    out.push({ f, share });
  });
  // re-normalise after caps
  const ssum = out.reduce((s, o) => s + o.share, 0);
  // a supporting flavor gets at least a full pump (half-pump accents read as a mistake), when the budget allows
  if (out.length === 2 && totalPumps >= 2 && totalPumps * out[1].share / ssum < 1) { out[1].share = ssum / totalPumps; out[0].share = ssum - out[1].share; }
  return out.map(({ f, share }) => {
    const pumps = totalPumps * share / ssum;
    const i = f.ing;
    if (i.role === 'puree') return { id: i.id, qty: clamp(half(pumps * 0.5), 1, 2), unit: 'oz', pumpEq: clamp(half(pumps * 0.5), 1, 2) * 1.5 };
    let q = Math.max(0.5, half(pumps));
    if (i.maxShare) q = Math.min(q, strongCap);
    return { id: i.id, qty: q, unit: i.role === 'sweetener' ? 'tsp' : 'pump', pumpEq: q };
  });
}

function pick(list, scoreFn, min = -Infinity) {
  let best = null, bs = min;
  for (const x of list) { const s = scoreFn(x); if (s > bs) { bs = s; best = x; } }
  return best;
}

/** Build + validate one drink. Returns null if it breaks any rule. */
function build(t, flavorIds, profile, ctx, extra = {}) {
  let base = byId[t.base];
  if (profile.decaf) {
    if (t.base !== 'espresso') return null;                         // matcha / cold brew always contain caffeine
    if (ctx.usable(byId.decaf_espresso)) base = byId.decaf_espresso;
    else if (!ctx.allowCaffeinatedFallback) return null;
  }
  if (!ctx.usable(base)) return null;
  if (profile.less_caffeine && t.id === 'cortado') return null;
  const mc = chooseMilk(t, profile, ctx);
  if (!mc || mc.invalid) return null;
  const milk = mc.milk;

  const flavors = flavorIds.map(id => ({ ing: byId[id], aff: affinity(byId[id], profile) }));
  for (const f of flavors) {
    const i = f.ing;
    if (!ctx.usable(i) || !FLAVOR_ROLES.has(i.role) || !(i.pairs || []).includes(t.base)) return null;
    if (i.acidic && milk && DAIRY_STYLE.has(milk.id)) return null;
  }
  if (flavors.length > t.maxFlavors) return null;
  for (let a = 0; a < flavors.length; a++) for (let b = a + 1; b < flavors.length; b++) {
    if (CLASH.has(pairKey(flavors[a].ing.id, flavors[b].ing.id))) return null;
    if (flavors[a].ing.role === flavors[b].ing.role && flavors[a].ing.role !== 'syrup') return null;   // one sauce / one purée max
    if (cosine(flavors[a].ing.flavors, flavors[b].ing.flavors) > 0.93) return null;                     // two of the same flavor isn't a pairing
    if (flavors[a].ing.lowSugar || flavors[b].ing.lowSugar) return null;                                // sugar-free stands alone
  }
  flavors.sort((a, b) => b.aff - a.aff);
  // when they named flavors, every syrup must earn its place: on-profile itself, or a proven partner of the lead
  if (ctx.onProfile && flavors.length === 2 && flavors[1].aff < 0.3 && !GOOD.has(pairKey(flavors[0].ing.id, flavors[1].ing.id))) return null;
  if (ctx.onProfile && flavors.length && flavors[0].aff < 0.3) return null;

  // base dose
  const s = profile.strength_step;
  let shots = null, scoops = null, baseOz = null;
  if (t.shots) shots = profile.less_caffeine ? Math.min(...t.shots) : t.shots[s - 1];
  if (t.scoops) scoops = profile.less_caffeine ? t.scoops[0] : t.scoops[s - 1];
  if (t.baseOz) baseOz = profile.less_caffeine ? t.baseOz[0] : t.baseOz[s - 1];

  // cold foam / topping
  let foam = null, topping = null;
  const prefs = profile.preferred_flavors.map(f => FLAVOR_FAMILIES[f].dim);
  const flavorScore = i => prefs.length ? Math.max(...prefs.map(d => i.flavors[d] || 0)) : 0;
  if (t.foam && extra.foam !== false && (profile.texture === 'foam' || extra.foam)) {
    const foams = INGREDIENTS.filter(i => i.role === 'foam' && ctx.usable(i));
    foam = extra.foamId && foams.find(f => f.id === extra.foamId) || pick(foams, i => flavorScore(i) + (i.id === 'vanilla_cold_foam' ? 0.05 : 0));
  }
  if (t.topping && extra.topping !== false) {
    const tops = INGREDIENTS.filter(i => i.role === 'topping' && ctx.usable(i));
    if (extra.toppingId) topping = tops.find(x => x.id === extra.toppingId) || null;
    else {
      const need = profile.adventure >= 3 ? 0.45 : 0.75;
      // best topping = one that brings in a loved flavor the syrups don't already carry (e.g. a cinnamon accent)
      const covered = new Set(prefs.filter(d => flavors.some(fl => (fl.ing.flavors[d] || 0) >= 0.5)));
      topping = pick(tops, i => {
        const gain = prefs.filter(d => !covered.has(d) && (i.flavors[d] || 0) >= 0.6).length;
        const f = gain * 0.9 + flavorScore(i) * 0.55 + flavors.reduce((m, fl) => Math.max(m, cosine(i.flavors, fl.ing.flavors)), 0) * 0.35;
        return f + (profile.adventure >= 3 ? (i.novelty || 0) * 0.2 : 0) - (profile.adventure === 1 ? (i.novelty || 0) * 0.4 : 0);
      }, need);
      if (topping && topping.acidic && milk && DAIRY_STYLE.has(milk.id)) topping = null;
    }
  }

  // sweetness budget
  const step = profile.sweet_step;
  let pumps = t.pumps[step - 1];
  if (foam && foam.flavors.sweet >= 0.4) pumps = Math.max(0.5, pumps - 0.5);
  if (!flavors.length && step > 1) return null;                    // a sweet answer needs something sweet
  if (flavors.length === 2 && pumps < 2) return null;              // too little sweetness to split between two flavors
  const lines = allocate(flavors, pumps, t);
  const pumpTotal = lines.reduce((s2, l) => s2 + l.pumpEq, 0);
  if (pumpTotal > t.sizeOz / 2) return null;

  // milk amount
  let milkOz = milk ? (t.milk === 'optional' ? Math.max(2, t.milkOz) : t.milkOz) : 0;
  if (milk && t.milk === 'optional' && t.id === 'shaken_espresso') milkOz = 3;

  // ── estimated drink attributes ──
  const vector = drinkVector(t, base, milk, milkOz, lines, foam, topping, shots, scoops, baseOz);
  const sweetEst = clamp(interp(t.pumps, pumpTotal) + (foam ? 6 : 0) + (milk ? milk.flavors.sweet * 10 : 0));
  let coffeeFrac;
  if (t.base === 'matcha') coffeeFrac = Math.pow(scoops / 3, 0.8) * (milk ? 0.75 : 1);
  else if (t.base === 'cold_brew') coffeeFrac = (baseOz / 12) * (baseOz / (baseOz + milkOz + (foam ? 1.5 : 0)));
  else coffeeFrac = shots / (shots + milkOz + (foam ? 1.5 : 0));
  const intensityEst = clamp(100 * Math.pow(coffeeFrac, 0.7) - Math.max(0, pumpTotal - 3) * 2);
  const creamEst = clamp((milk ? milk.creamy * 100 * Math.min(1, milkOz / 8) : 4) + (foam ? 30 : 0) + (t.id === 'cappuccino' ? 15 : 0));

  // ── score components (0–100 each) ──
  const intensityTarget = profile.coffee_intensity;               // boldness question (asked as "matcha intensity" for matcha)
  let taste = 100 - (0.35 * Math.abs(sweetEst - profile.sweetness) + 0.35 * Math.abs(intensityEst - intensityTarget) + 0.3 * Math.abs(creamEst - profile.creaminess));
  const main = mainVector(lines, foam, topping);
  if (prefs.length) {
    // how many of the flavors they love actually come through (a topping can carry one as an accent)
    const hit = prefs.filter(d => main[d] >= 0.4).length / prefs.length;
    taste += hit * 30 - 18;
  }
  // priorities: what they said matters more than what we could add
  if (profile.base_preference === 'any' && t.base === 'matcha' && profile.strength_step >= 4 && !prefs.length) taste -= 6;
  if (profile.base_preference === 'any' && t.base === 'matcha' && profile.strength_step >= 4 && prefs.some(d => ['chocolate', 'caramel', 'nutty', 'spiced'].includes(d))) taste -= 14;
  if (!t.texture.includes(profile.texture)) taste -= 8;
  if (profile.texture === 'foam' && (foam || t.id === 'cappuccino')) taste += 6;
  if (t.minStrength && profile.strength_step < t.minStrength) taste -= 18;

  let harmony = 76;
  const ids = [...lines.map(l => l.id), foam?.id, topping?.id].filter(Boolean);
  for (let a = 0; a < ids.length; a++) for (let b = a + 1; b < ids.length; b++) if (GOOD.has(pairKey(ids[a], ids[b]))) harmony += 12;
  if (flavors.length === 2) harmony += (cosine(flavors[0].ing.flavors, flavors[1].ing.flavors) - 0.5) * 16;
  if (topping && flavors.length) harmony += (cosine(topping.flavors, flavors[0].ing.flavors) - 0.3) * 10;
  if (t.base === 'matcha' && flavors.some(f => ['mocha', 'caramel', 'hazelnut'].includes(f.ing.id))) harmony -= 10;

  let balance = 100;
  if (pumpTotal > t.sizeOz / 3) balance -= 8;
  const components = ids.length + (milk ? 1 : 0);
  if (components >= 5) balance -= 8;
  if (flavors.length === 2 && foam && topping) balance -= 6;

  const novItems = [...flavors.map(f => f.ing), foam, topping].filter(Boolean);
  const tNovelty = { shaken_espresso: 0.25, cortado: 0.2, matcha_latte: 0.15, iced_matcha: 0.15 }[t.id] || 0;
  const novelty = clamp((novItems.length ? novItems.reduce((s2, i) => s2 + (i.novelty || 0.2), 0) / novItems.length : 0) * 0.85 + tNovelty, 0, 1);
  const noveltyFit = clamp(100 - 120 * Math.abs(novelty - profile.adventurousness / 100));
  if (profile.adventure === 1) taste -= novItems.filter(i => (i.novelty || 0) >= 0.5).length * 9;   // "keep it classic" means familiar

  const offMenu = [base, milk, ...novItems].filter(Boolean).filter(i => !i.core).map(i => i.id);
  const operational = clamp(100 - 4 * components - (ctx.mode === 'online' ? offMenu.length * (profile.adventure >= 3 ? 1 : 3) : 0));

  const breakdown = {
    taste_match: Math.round(clamp(taste)), flavor_harmony: Math.round(clamp(harmony)), recipe_balance: Math.round(clamp(balance)),
    novelty_fit: Math.round(noveltyFit), operational_fit: Math.round(operational),
  };
  const score = Math.round(Object.entries(WEIGHTS).reduce((s2, [k, w]) => s2 + w * breakdown[k], 0));

  const recipe = {
    template: t.id, templateName: t.name, temp: t.temp, sizeOz: t.sizeOz, base: t.base,
    shots, scoops, baseOz, milk: milk ? milk.id : null, milkOz,
    flavors: lines.map(({ id, qty, unit }) => ({ id, qty, unit })),
    foam: foam ? foam.id : null, topping: topping ? topping.id : null,
    attributes: { sweetness: Math.round(sweetEst), intensity: Math.round(intensityEst), creaminess: Math.round(creamEst) },
    vector, main, novelty: Math.round(novelty * 100) / 100, score, breakdown, decaf: base.id === 'decaf_espresso' || undefined,
    substitution: mc.substitution || null,
    off_menu: offMenu,
    status: ctx.mode === 'kiosk' ? 'ready' : 'concept',
  };
  recipe.key = recipeKey(recipe);
  return recipe;
}

function interp(arr, pumps) {                       // pumps → sweetness 10..90 using the template's own scale
  if (pumps <= arr[0]) return 10 * pumps / Math.max(arr[0], 0.5);
  for (let k = 1; k < arr.length; k++) if (pumps <= arr[k]) return STEP[k - 1] + (STEP[k] - STEP[k - 1]) * (pumps - arr[k - 1]) / Math.max(arr[k] - arr[k - 1], 0.01);
  return 95;
}

function cosine(a, b) {
  let d = 0, na = 0, nb = 0;
  for (const k of FLAVOR_DIMS) { const x = a[k] || 0, y = b[k] || 0; d += x * y; na += x * x; nb += y * y; }
  return na && nb ? d / Math.sqrt(na * nb) : 0;
}

/** Flavor fingerprint of a drink: amount-weighted mix of its ingredients, normalised to 0..1. */
function drinkVector(t, base, milk, milkOz, lines, foam, topping, shots, scoops, baseOz) {
  const v = Object.fromEntries(FLAVOR_DIMS.map(d => [d, 0]));
  const add = (ing, w) => { if (ing) for (const d of FLAVOR_DIMS) v[d] += (ing.flavors[d] || 0) * w; };
  add(base, 1.4 * (shots ? shots / 2 : scoops ? scoops / 2 : baseOz ? baseOz / 10 : 1));
  add(milk, milkOz ? Math.min(1.2, milkOz / 8) : 0);
  for (const l of lines) add(byId[l.id], 0.45 * l.qty * (l.unit === 'oz' ? 1.5 : 1));
  add(foam, 0.8); add(topping, 0.5);
  const max = Math.max(...Object.values(v), 1e-6);
  for (const d of FLAVOR_DIMS) v[d] = Math.round((v[d] / max) * 100) / 100;
  return v;
}

/** Flavor of just the added flavors (+ foam): what the guest will taste as "the flavor". */
function mainVector(lines, foam, topping) {
  const v = Object.fromEntries(FLAVOR_DIMS.map(d => [d, 0]));
  for (const l of lines) for (const d of FLAVOR_DIMS) v[d] += (byId[l.id].flavors[d] || 0) * l.pumpEq;
  if (foam) for (const d of FLAVOR_DIMS) v[d] += (foam.flavors[d] || 0) * 0.8;
  const lead = Math.max(1, ...lines.map(l => l.pumpEq));
  if (topping) for (const d of FLAVOR_DIMS) v[d] += (topping.flavors[d] || 0) * 0.45 * lead;   // an accent, not the lead
  const max = Math.max(...FLAVOR_DIMS.filter(d => d !== 'sweet' && d !== 'creamy').map(d => v[d]), 1e-6);
  for (const d of FLAVOR_DIMS) v[d] = Math.round(Math.min(1, v[d] / max) * 100) / 100;
  return v;
}

function recipeKey(r) {
  return [r.template, r.milk || '-', r.flavors.map(f => f.id + f.qty).join('+') || '-', r.foam || '-', r.topping || '-', r.shots ?? r.scoops ?? r.baseOz].join('/');
}

// ───────────────────────────── generate + rank ──────────────────────────────
export function generateRecommendations(profile, opts = {}) {
  let ctx = makeContext(profile, opts);
  if (profile.decaf && !ctx.usable(byId.decaf_espresso)) {
    // no decaf available: fall back to our lightest options, and say so plainly
    profile = { ...profile, decaf: false, caffeine: 'reduced' };
    const notes = ['We don’t have decaf right now, so these are our lightest-caffeine options.'];
    ctx = makeContext(profile, opts); ctx.notes.push(...notes);
  }
  const count = opts.count || 3;

  // 1. templates that fit temperature + base
  let templates = TEMPLATES.filter(t => profile.temperature === 'either' || t.temp === profile.temperature);
  if (profile.base_preference !== 'any') {
    const exact = templates.filter(t => t.base === profile.base_preference && ctx.usable(byId[t.base]));
    if (exact.length) templates = exact;
    else {
      ctx.notes.push(profile.base_preference === 'cold_brew' && profile.temperature === 'hot'
        ? 'Cold brew is only served iced, so these use hot espresso instead.'
        : `${byId[profile.base_preference].name} isn't available right now, so we picked the closest match.`);
      templates = templates.filter(t => t.base !== profile.base_preference || t.base === 'espresso');
    }
  }
  templates = templates.filter(t => ctx.usable(byId[t.base]));

  // 2. candidate flavors (bounded: best 7 by affinity)
  const flavorPool = INGREDIENTS.filter(i => FLAVOR_ROLES.has(i.role) && ctx.usable(i))
    .filter(i => !i.lowSugar || profile.sweet_step <= 2)
    .map(i => ({ id: i.id, aff: affinity(i, profile) }))
    .sort((a, b) => b.aff - a.aff || a.id.localeCompare(b.id))
    .slice(0, 7);
  // only insist on on-profile flavors when at least one usable flavor actually is on-profile
  ctx.onProfile = profile.preferred_flavors.length > 0 && flavorPool.some(f => f.aff >= 0.3);

  const combos = [[]];
  for (const f of flavorPool) combos.push([f.id]);
  for (let a = 0; a < flavorPool.length; a++) for (let b = a + 1; b < flavorPool.length; b++) combos.push([flavorPool[a].id, flavorPool[b].id]);

  // 3. build + validate every (template × combo × foam on/off); rules reject the bad ones
  const seen = new Set(), candidates = [];
  for (const t of templates) {
    for (const c of combos) {
      if (c.length > t.maxFlavors) continue;
      if (!c.length && profile.sweet_step > 1) continue;
      for (const foamOpt of t.foam ? [undefined, true] : [undefined]) {
        if (foamOpt && profile.texture === 'light') continue;
        const r = build(t, c, profile, ctx, foamOpt ? { foam: true } : {});
        if (r && !seen.has(r.key)) { seen.add(r.key); candidates.push(r); }
      }
    }
  }
  candidates.sort((a, b) => b.score - a.score || a.key.localeCompare(b.key));

  // 4. diversity re-rank: avoid three near-identical lattes
  const chosen = [];
  const floor = candidates.length ? candidates[0].score - 22 : 0;
  while (chosen.length < count && candidates.length) {
    let best = null, bv = -Infinity;
    for (const c of candidates) {
      if (chosen.includes(c) || c.score < floor) continue;
      let pen = 0;
      for (const s of chosen) {
        if (s.template === c.template) pen += 14;
        else if (s.base === c.base && s.temp === c.temp) pen += 5;
        const shared = c.flavors.filter(f => s.flavors.some(g => g.id === f.id)).length;
        pen += shared * 9;
        if (!c.flavors.length && !s.flavors.length) pen += 10;
      }
      const v = c.score - pen;
      if (v > bv) { bv = v; best = c; }
    }
    if (!best) break;
    chosen.push(best);
  }

  // nothing fits (e.g. matcha but no milk)? relax the base choice once, and say so
  if (!chosen.length && profile.base_preference !== 'any' && !opts._relaxed) {
    const out = generateRecommendations({ ...profile, base_preference: 'any' }, { ...opts, _relaxed: true });
    out.notes.unshift(`We couldn't make a ${byId[profile.base_preference].name.toLowerCase()} drink with those choices, so here are the closest matches.`);
    return out;
  }
  if (!chosen.length && profile.temperature !== 'either' && !opts._relaxedTemp) {
    const out = generateRecommendations({ ...profile, temperature: 'either' }, { ...opts, _relaxedTemp: true });
    out.notes.unshift(`Nothing ${profile.temperature} fit those choices today, so we included the other way too.`);
    return out;
  }

  // fewer than three under a base preference? top up with the closest drinks on another base
  let topUp = [];
  if (chosen.length && chosen.length < count && profile.base_preference !== 'any' && !opts._relaxed) {
    const more = generateRecommendations({ ...profile, base_preference: 'any' }, { ...opts, _relaxed: true, count: count + 3 }).recommendations;
    topUp = more.filter(m => !chosen.some(c => c.key === m.key || c.template === m.template && c.flavors.map(f => f.id).join() === m.flavors.map(f => f.id).join())).slice(0, count - chosen.length);
    if (topUp.length) ctx.notes.push(`Plus ${topUp.length === 1 ? 'a close match' : 'close matches'} beyond ${byId[profile.base_preference].name.toLowerCase()}.`);
  }

  const recommendations = [...chosen.map((r, idx) => finalize(r, profile, ctx, idx)), ...topUp.map((r, k) => ({ ...r, rank: chosen.length + k + 1 }))];
  const used = new Set();
  for (const r of recommendations) {                       // no two cards with the same lead name
    const idx = r.names.findIndex(nm => !used.has(nm));
    if (idx > 0) r.names = [r.names[idx], ...r.names.filter((_, k) => k !== idx)];
    used.add(r.names[0]);
  }
  for (const f of profile.preferred_flavors) {
    const dim = FLAVOR_FAMILIES[f].dim, label = FLAVOR_FAMILIES[f].label.toLowerCase();
    const exists = INGREDIENTS.some(i => (FLAVOR_ROLES.has(i.role) || i.role === 'topping') && (i.flavors[dim] || 0) >= 0.6 && ctx.usable(i));
    if (exists) continue;
    const anyAtAll = INGREDIENTS.some(i => (FLAVOR_ROLES.has(i.role) || i.role === 'topping') && (i.flavors[dim] || 0) >= 0.6 && (ctx.mode === 'online' || ctx.onHand.has(i.id)));
    ctx.notes.push(anyAtAll
      ? `Our ${label} flavors don't fit what you avoid, so these lean on your other picks.`
      : `We don't have a ${label} flavor at the cart today — these lean on your other picks.`);
  }
  return {
    engine_version: ENGINE_VERSION, catalog_version: CATALOG_VERSION, mode: ctx.mode,
    considered: seen.size, notes: [...new Set(ctx.notes)], recommendations, identity: tasteIdentity(profile),
  };
}

// ───────────────────────────── presentation: lines, reasons, names ───────────
const fmt = q => (q % 1 ? (Math.floor(q) ? Math.floor(q) + '½' : '½') : String(q));
const plural = (q, w) => `${fmt(q)} ${w}${q > 1 ? 's' : ''}`;

export function recipeLines(r) {
  const out = [];
  if (r.shots) out.push({ id: r.decaf ? 'decaf_espresso' : 'espresso', text: `${plural(r.shots, 'shot')} ${r.decaf ? 'Decaf Espresso' : 'Espresso'}`, stage: 'base' });
  if (r.scoops) out.push({ id: 'matcha', text: `${plural(r.scoops, 'scoop')} Ceremonial Matcha`, stage: 'base' });
  if (r.baseOz) out.push({ id: 'cold_brew', text: `${fmt(r.baseOz)} oz Cold Brew`, stage: 'base' });
  for (const f of r.flavors) {
    const i = byId[f.id];
    out.push({ id: f.id, text: f.unit === 'oz' ? `${fmt(f.qty)} oz ${i.name}` : f.unit === 'tsp' ? `${fmt(f.qty)} tsp ${i.name}` : `${plural(f.qty, 'pump')} ${i.name}`, stage: 'flavor' });
  }
  if (r.milk) out.push({ id: r.milk, text: r.milkOz <= 3 ? `Splash of ${byId[r.milk].name} (${fmt(r.milkOz)} oz)` : `${fmt(r.milkOz)} oz ${byId[r.milk].name}`, stage: 'milk' });
  if (r.temp === 'iced') out.push({ id: 'ice', text: 'Ice', stage: 'build' });
  if (r.foam) out.push({ id: r.foam, text: `${byId[r.foam].name} on top`, stage: 'finish' });
  if (r.topping) out.push({ id: r.topping, text: `${byId[r.topping].name} to finish`, stage: 'finish' });
  return out;
}

const METHOD = {
  latte: ['Pump flavors into the cup', 'Pull shots over the syrup and stir', 'Steam milk to ~150°F with a thin microfoam and pour', 'Finish'],
  cappuccino: ['Pump flavors into the cup', 'Pull shots and stir', 'Steam milk with a deep foam and pour', 'Finish'],
  cortado: ['Pump flavor into the glass', 'Pull shots', 'Add equal parts lightly steamed milk'],
  americano: ['Pump flavor into the cup', 'Pull shots', 'Top with hot water', 'Add milk if listed'],
  iced_latte: ['Pump flavors into the cup', 'Add shots and stir to dissolve', 'Fill with ice, then milk', 'Top with foam / finish'],
  shaken_espresso: ['Add shots, flavors and ice to a shaker', 'Shake hard ~10 seconds', 'Pour into the cup', 'Top with milk / finish'],
  iced_americano: ['Pump flavor into the cup', 'Add shots and stir', 'Fill with ice and cold water', 'Top with foam if listed'],
  cold_brew: ['Pump flavor into the cup', 'Add ice and cold brew', 'Add milk if listed', 'Top with cold foam / finish'],
  matcha_latte: ['Whisk matcha with 2 oz hot water until smooth', 'Add flavors', 'Steam milk and pour', 'Finish'],
  iced_matcha: ['Add purée/syrup to the cup', 'Whisk matcha with 2 oz water', 'Add ice and milk, pour matcha on top', 'Top with foam if listed'],
};

function reasonsFor(r, profile, ctx) {
  const out = [];
  const famHit = profile.preferred_flavors.filter(f => (r.main || r.vector)[FLAVOR_FAMILIES[f].dim] >= 0.4).map(f => FLAVOR_FAMILIES[f].label.toLowerCase());
  if (famHit.length) out.push(`Brings the ${famHit.join(' & ')} you love`);
  if (r.shots) out.push(r.shots >= 3 ? 'Bold triple shot' : r.shots === 2 ? 'Balanced double shot' : 'Smooth single shot');
  else if (r.scoops) out.push(r.scoops >= 2 ? 'Rich ceremonial matcha' : 'Mellow, easy-going matcha');
  else if (r.baseOz) out.push('Slow-steeped, smooth cold brew');
  const pumps = r.flavors.reduce((s, f) => s + (f.unit === 'oz' ? f.qty * 1.5 : f.qty), 0);
  out.push(profile.sweet_step <= 2 ? 'Just a touch sweet' : profile.sweet_step >= 4 ? 'Sweet and indulgent' : 'Balanced sweetness');
  if (profile.allergen_exclusions.length && r.milk && !byId[r.milk].allergens.length) out.push(`${byId[r.milk].name} — fits what you avoid`);
  const twist = [...r.flavors.map(f => byId[f.id]), r.topping && byId[r.topping]].filter(Boolean).find(i => (i.novelty || 0) >= 0.5);
  if (twist && profile.adventure >= 2) out.push(`A twist: ${twist.name.replace(/ (Syrup|Sauce|Purée)$/, '').toLowerCase()}`);
  if (r.substitution) out.push(r.substitution.why === 'avoid'
    ? `${byId[r.substitution.use].name} instead of ${byId[r.substitution.want].name.toLowerCase()} (to respect what you avoid)`
    : `${byId[r.substitution.use].name} today (we're out of ${byId[r.substitution.want].name.toLowerCase()})`);
  void pumps;
  return out.slice(0, 4);
}

const ADJ = {
  chocolate: ['Velvet', 'Midnight', 'Cocoa'], caramel: ['Golden', 'Amber', 'Toffee'], vanilla: ['Silk', 'Cloud', 'Ivory'],
  nutty: ['Toasted', 'Hazel', 'Praline'], floral: ['Bloom', 'Petal', 'Lavender Hour'], fruity: ['Blush', 'Orchard', 'Berry'],
  spiced: ['Ember', 'Spice Road', 'Hearth'], citrus: ['Sunlit', 'Zest', 'Grove'], creamy: ['Satin', 'Cream', 'Soft'],
  roasted: ['Dark Roast', 'Ristretto', 'Noir'], earthy: ['Garden', 'Jade', 'Moss'], sweet: ['Honeyed', 'Sugar', 'Sweet'],
};
const NOUN = {
  latte: 'Latte', cappuccino: 'Cappuccino', cortado: 'Cortado', americano: 'Americano', iced_latte: 'Iced Latte',
  shaken_espresso: 'Shaken', iced_americano: 'Iced Americano', cold_brew: 'Cold Brew', matcha_latte: 'Matcha', iced_matcha: 'Iced Matcha',
};
function hash(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }

/** Three deterministic name ideas (an AI copy service can replace this later; this is the fallback). */
export function nameIdeas(r) {
  const v = r.flavors.length ? (r.main || r.vector) : r.vector;
  const dims = FLAVOR_DIMS.filter(d => !['sweet', 'creamy', 'roasted', 'earthy'].includes(d)).sort((a, b) => v[b] - v[a]);
  const top = r.flavors.length && v[dims[0]] >= 0.4 ? dims[0] : (r.base === 'matcha' ? 'earthy' : r.milk ? 'creamy' : 'roasted');
  const second = r.flavors.length && v[dims[1]] >= 0.5 ? dims[1] : null;
  const h = hash(r.key);
  const a1 = ADJ[top][h % 3], a2 = ADJ[top][(h + 1) % 3];
  const noun = NOUN[r.template];
  const ideas = [`${a1} ${noun}`, second ? `${a2} & ${ADJ[second][h % 3]}` : `The ${a2}`, `${a1} No. ${(h % 89) + 11}`];
  return [...new Set(ideas)];
}

function finalize(r, profile, ctx, rank) {
  const lines = recipeLines(r);
  const out = {
    ...r, rank: rank + 1,
    lines, method: METHOD[r.template],
    reasons: reasonsFor(r, profile, ctx),
    names: nameIdeas(r),
  };
  out.why = explain(out, profile);
  return out;
}

// ───────────────────────────── the reveal: why + taste identity ─────────────
const short = id => byId[id].name.replace(/ (Syrup|Sauce|Purée|Dust|Powder)$/, '').replace(/^Flaky /, '').toLowerCase();
const listJoin = arr => arr.length <= 1 ? (arr[0] || '') : arr.slice(0, -1).join(', ') + ' and ' + arr[arr.length - 1];
const BOLD = ['just a hint of coffee', 'smooth, easygoing coffee', 'coffee and flavor in harmony', 'espresso-forward coffee', 'rich, intense coffee'];
const BOLD_MATCHA = ['a whisper of matcha', 'soft, mellow matcha', 'balanced matcha', 'pronounced matcha', 'deep, grassy matcha'];
const SWEET = ['barely-there sweetness', 'a light touch of sweetness', 'balanced sweetness', 'a sweeter cup', 'dessert-level sweetness'];
const TOPPING_PHRASE = {
  cinnamon: 'a subtle dusting of cinnamon', cocoa: 'a dusting of cocoa', caramel_drizzle: 'a caramel drizzle', sea_salt: 'a pinch of flaky sea salt',
  nutmeg: 'a touch of nutmeg', orange_zest: 'fresh orange zest', dried_lavender: 'a few lavender buds', crushed_pistachio: 'crushed pistachio',
};
const MOOD = {
  chocolate: 'rich chocolate', caramel: 'buttery caramel', vanilla: 'soft vanilla', nutty: 'toasty, nutty notes', floral: 'delicate florals',
  fruity: 'bright fruit', spiced: 'warm, comforting spice', citrus: 'a pop of citrus',
};

/** One sentence on why this drink fits them — built only from the locked recipe + their answers. */
export function explain(r, profile) {
  const base = r.decaf ? 'decaf espresso' : r.base === 'matcha' ? 'ceremonial matcha' : r.base === 'cold_brew' ? 'slow-steeped cold brew'
    : r.shots >= 3 ? 'a bold triple shot of espresso' : r.shots === 1 ? 'a smooth single shot' : 'rich espresso';
  const fl = r.flavors.map(f => short(f.id));
  const milk = r.milk ? `${profile.texture === 'creamy' && r.milkOz > 3 ? 'silky ' : r.milkOz <= 3 ? 'a splash of ' : ''}${byId[r.milk].name.toLowerCase()}` : null;
  const parts = [...fl, ...(milk ? [milk] : [])];
  let made = `We paired ${base}${parts.length ? ' with ' + listJoin(parts) : ''}`;
  const fin = [];
  if (r.foam) fin.push(`a cloud of ${byId[r.foam].name.replace(/ Cold Foam$/, '').toLowerCase()} foam`);
  if (r.topping) fin.push(TOPPING_PHRASE[r.topping] || short(r.topping));
  if (fin.length) made += `, then finished it with ${listJoin(fin)}`;
  const bold = r.base === 'matcha' ? BOLD_MATCHA : BOLD;
  const moods = profile.preferred_flavors.filter(f => (r.main || r.vector)[FLAVOR_FAMILIES[f].dim] >= 0.4).map(f => MOOD[f]);
  const because = [bold[profile.strength_step - 1], SWEET[profile.sweet_step - 1], ...moods];
  let s = `${made} — because you enjoy ${listJoin(because)}.`;
  if (profile.adventure === 1) s += ' Familiar flavors, done carefully.';
  else if (profile.adventure === 3 && r.novelty >= 0.45) s += ' With a little something you might not expect.';
  return s;
}

const ARCHETYPES = {
  ritualist: { title: 'The Green Ritualist', tag: 'Matcha, made with intention.' },
  explorer: { title: 'The Explorer', tag: 'New flavors are the whole point.' },
  purist: { title: 'The Purist', tag: 'You want to taste the coffee.' },
  nightowl: { title: 'The Night Owl', tag: 'Bold coffee, a little indulgence.' },
  wanderer: { title: 'The Garden Wanderer', tag: 'Bright, floral, a little unexpected.' },
  indulger: { title: 'The Indulger', tag: 'Coffee as a treat — and why not.' },
  easygoer: { title: 'The Easygoer', tag: 'Smooth, mellow, easy to love.' },
  cloud: { title: 'The Cloud Chaser', tag: 'Cold, creamy, foam on top.' },
  balancer: { title: 'The Balancer', tag: 'Everything in harmony.' },
};

/** A fun, shareable read of their taste — the first beat of the reveal. */
export function tasteIdentity(profile) {
  const p = profile, fav = p.preferred_flavors;
  const bright = fav.filter(f => ['floral', 'fruity', 'citrus'].includes(f)).length;
  let key = 'balancer';
  if (p.base_preference === 'matcha') key = 'ritualist';
  else if (p.adventure === 3 && (bright || fav.length >= 2)) key = 'explorer';
  else if (bright >= 1 && bright >= fav.length - bright) key = 'wanderer';
  else if (p.strength_step >= 4 && p.sweet_step <= 2) key = 'purist';
  else if (p.strength_step >= 4) key = 'nightowl';
  else if (p.sweet_step >= 4) key = 'indulger';
  else if (p.texture === 'foam' && p.temperature === 'iced') key = 'cloud';
  else if (p.strength_step <= 2) key = 'easygoer';
  const intensity = p.base_preference === 'matcha'
    ? ['a whisper of matcha', 'soft, mellow matcha', 'balanced matcha', 'pronounced matcha', 'deep, grassy matcha'][p.strength_step - 1]
    : ['gentle coffee', 'smooth, easygoing coffee', 'well-balanced coffee', 'bold coffee', 'rich, intense coffee'][p.strength_step - 1];
  const sweet = p.sweet_step >= 3 && fav.length >= 2 ? (p.sweet_step >= 4 ? 'indulgent, layered sweetness' : 'layered sweetness')
    : ['barely-there sweetness', 'a light touch of sweetness', 'balanced sweetness', 'a sweeter cup', 'dessert-level sweetness'][p.sweet_step - 1];
  const moods = fav.map(f => ({ chocolate: 'rich', caramel: 'buttery', vanilla: 'soft', nutty: 'toasty', floral: 'floral', fruity: 'fruity', spiced: 'warm', citrus: 'bright' }[f]));
  const flavorBit = moods.length ? `${listJoin([...new Set(moods)])}${moods.length === 1 && ['rich', 'warm', 'buttery', 'toasty', 'soft'].includes(moods[0]) ? ', comforting' : ''} flavors` : 'whatever the moment calls for';
  let line = `You gravitate toward ${intensity}, ${sweet} and ${flavorBit}`;
  line += p.texture === 'foam' ? ', with a cloud of foam on top.' : p.texture === 'creamy' ? ', with a silky, creamy texture.' : ', kept light and clean.';
  line += [' You know what you love.', ' You like a little twist.', " You're here to explore."][p.adventure - 1];
  const traits = [
    ['Boldness', p.coffee_intensity], ['Sweetness', p.sweetness], ['Creaminess', p.creaminess], ['Adventure', p.adventurousness || 8],
  ];
  return { key, ...ARCHETYPES[key], line, traits, notes: fav.map(f => FLAVOR_FAMILIES[f].label) };
}

// ───────────────────────────── tweak an existing drink ──────────────────────
/**
 * changes: { sweetStep?:1-5, milk?:<milk id>|'none', temp?:'hot'|'iced' }
 * Keeps the same flavors where the new version allows them, re-runs every rule.
 * Returns { recipe } or { error } (e.g. a change the rules don't allow).
 */
export function rebuild(r, changes, profile, opts = {}) {
  const p = { ...profile };
  if (changes.sweetStep) { p.sweet_step = clamp(changes.sweetStep, 1, 5); p.sweetness = STEP[p.sweet_step - 1]; }
  if (changes.milk) p.milk_preference = changes.milk;
  else if (r.milk) p.milk_preference = r.milk;
  else p.milk_preference = 'none';
  let t = templateById[r.template];
  if (changes.temp && changes.temp !== t.temp) {
    t = templateById[t.swap];
    p.temperature = changes.temp;
    if (!t || t.temp !== changes.temp) return { error: `This one can't be made ${changes.temp}.` };
  }
  const ctx = makeContext(p, opts);
  let ids = r.flavors.map(f => f.id).filter(id => (byId[id].pairs || []).includes(t.base)).slice(0, t.maxFlavors);
  if (!ids.length && p.sweet_step > 1) {
    const add = INGREDIENTS.filter(i => FLAVOR_ROLES.has(i.role) && ctx.usable(i) && (i.pairs || []).includes(t.base)).sort((a, b) => affinity(b, p) - affinity(a, p))[0];
    if (add) ids = [add.id];
  }
  if (p.milk_preference === 'none' && t.milk === 'required') return { error: `A ${t.name.toLowerCase()} needs milk — try a black option instead.` };
  const extra = { foam: r.foam && t.foam ? true : false, foamId: r.foam, toppingId: r.topping, topping: r.topping && t.topping ? undefined : false };
  if (!r.topping) extra.topping = false;
  let out = build(t, ids, p, ctx, extra);
  if (!out && ids.length > 1) out = build(t, ids.slice(0, 1), p, ctx, extra);
  if (!out) return { error: "That change doesn't work with this drink." };
  const fin = finalize(out, p, ctx, (r.rank || 1) - 1);
  return { recipe: { ...fin, version: (r.version || 1) + 1, names: r.names || fin.names }, profile: p };
}

// ───────────────────────────── share / QR payload ───────────────────────────
const b64 = s => (typeof btoa === 'function' ? btoa(unescape(encodeURIComponent(s))) : Buffer.from(s, 'utf8').toString('base64')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = s => { s = s.replace(/-/g, '+').replace(/_/g, '/'); return typeof atob === 'function' ? decodeURIComponent(escape(atob(s))) : Buffer.from(s, 'base64').toString('utf8'); };

// compact array form keeps the QR code small: [version, name, template, shots, scoops, baseOz, milk, milkOz, [[id,qty,unit]…], foam, topping]
const UNIT = { pump: 'p', oz: 'o', tsp: 't' }, UNIT_BACK = { p: 'pump', o: 'oz', t: 'tsp' };
export function encodeRecipe(r, name) {
  return b64(JSON.stringify([2, (name || '').slice(0, 40), r.template, r.shots || 0, r.scoops || 0, r.baseOz || 0, r.milk || 0, r.milkOz || 0, r.flavors.map(f => [f.id, f.qty, UNIT[f.unit] || 'p']), r.foam || 0, r.topping || 0, r.decaf ? 1 : 0]));
}
export function decodeRecipe(code) {
  try {
    const a = JSON.parse(unb64(code));
    if (!Array.isArray(a) || a[0] !== 2) return null;
    const o = { n: a[1], t: a[2], s: a[3], c: a[4], b: a[5], m: a[6] || null, mo: a[7], f: (a[8] || []).map(([id, q, u]) => [id, q, UNIT_BACK[u] || 'pump']), fo: a[9] || null, tp: a[10] || null, d: !!a[11] };
    const t = templateById[o.t];
    if (!t) return null;
    const ok = id => !id || byId[id];
    if (![o.m, o.fo, o.tp, ...(o.f || []).map(f => f[0])].every(ok)) return null;
    const r = {
      template: t.id, templateName: t.name, temp: t.temp, sizeOz: t.sizeOz, base: t.base,
      shots: o.s || null, scoops: o.c || null, baseOz: o.b || null, milk: o.m || null, milkOz: o.mo || 0,
      flavors: (o.f || []).slice(0, 3).map(([id, qty, unit]) => ({ id, qty: clamp(+qty || 0, 0, 8), unit: ['pump', 'oz', 'tsp'].includes(unit) ? unit : 'pump' })),
      foam: o.fo || null, topping: o.tp || null, decaf: o.d || undefined,
    };
    r.key = recipeKey(r);
    r.lines = recipeLines(r); r.method = METHOD[t.id];
    return { recipe: r, name: String(o.n || '').slice(0, 40) };
  } catch (e) { return null; }
}

// ───────────────────────────── Flavor ID (future accounts / app) ────────────
/**
 * Aggregate a customer's drinks into one taste fingerprint.
 * items: [{ vector, weight?, at? (ISO date) }] — chosen drinks, saved drinks, and later order history
 * (order history maps a menu item → its recipe → vector). Recent and higher-weight items count more.
 */
export function flavorIdFrom(items, { halfLifeDays = 120, now = Date.now() } = {}) {
  const acc = Object.fromEntries(FLAVOR_DIMS.map(d => [d, 0]));
  let total = 0;
  for (const it of items || []) {
    if (!it || !it.vector) continue;
    const ageDays = it.at ? Math.max(0, (now - new Date(it.at).getTime()) / 864e5) : 0;
    const w = (it.weight || 1) * Math.pow(0.5, ageDays / halfLifeDays);
    for (const d of FLAVOR_DIMS) acc[d] += (it.vector[d] || 0) * w;
    total += w;
  }
  if (!total) return null;
  for (const d of FLAVOR_DIMS) acc[d] = Math.round((acc[d] / total) * 100) / 100;
  const top = FLAVOR_DIMS.filter(d => !['sweet', 'creamy'].includes(d)).sort((a, b) => acc[b] - acc[a]).slice(0, 3);
  return { vector: acc, top, samples: (items || []).length };
}
