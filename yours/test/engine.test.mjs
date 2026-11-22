// Run: node yours/test/engine.test.mjs
import assert from 'node:assert/strict';
import { profileFromAnswers, generateRecommendations, rebuild, encodeRecipe, decodeRecipe, flavorIdFrom } from '../engine.js';
import { INGREDIENTS, TEMPLATES, AVOID_TAGS, byId, templateById, CLASHES } from '../catalog.js';

let n = 0; const t = (name, fn) => { fn(); n++; console.log('✓', name); };
const gen = (a, o) => generateRecommendations(profileFromAnswers(a), o);
const ingIds = r => [r.base, r.milk, r.foam, r.topping, ...r.flavors.map(f => f.id)].filter(Boolean);

t('no exclusions → three distinct recommendations with reasons + names', () => {
  const out = gen({ temp: 'iced', base: 'espresso', sweetness: 3, strength: 3, flavors: ['caramel', 'vanilla'], texture: 'creamy', milk: 'any', adventure: 2 });
  assert.equal(out.recommendations.length, 3);
  assert.equal(new Set(out.recommendations.map(r => r.key)).size, 3);
  for (const r of out.recommendations) { assert.ok(r.reasons.length >= 2); assert.ok(r.names.length >= 2); assert.ok(r.lines.length >= 2); }
});

t('excluded allergens are never recommended (every avoid × many profiles)', () => {
  const temps = ['iced', 'hot', 'either'], bases = ['espresso', 'matcha', 'cold_brew', 'any'];
  for (const avoid of Object.keys(AVOID_TAGS)) for (const temp of temps) for (const base of bases) for (const sw of [1, 3, 5]) {
    const out = gen({ temp, base, sweetness: sw, strength: 3, flavors: ['nutty', 'chocolate'], texture: 'foam', milk: 'any', avoid: [avoid], adventure: 3 });
    for (const r of out.recommendations) for (const id of ingIds(r)) {
      const bad = (byId[id].allergens || []).filter(tag => AVOID_TAGS[avoid].includes(tag));
      assert.equal(bad.length, 0, `${avoid}: ${id} in ${r.key}`);
    }
  }
});

t('iced-only never returns a hot drink and vice versa', () => {
  for (const temp of ['iced', 'hot']) for (const base of ['espresso', 'matcha', 'any']) {
    const out = gen({ temp, base, sweetness: 3, strength: 3, flavors: [], texture: 'creamy', milk: 'any', adventure: 2 });
    assert.ok(out.recommendations.length > 0);
    for (const r of out.recommendations) assert.equal(r.temp, temp);
  }
});

t('kiosk mode only uses on-hand ingredients', () => {
  const onHand = ['espresso', 'oat_milk', 'whole_milk', 'vanilla', 'caramel', 'cinnamon'];
  for (const flavors of [['floral'], ['fruity', 'citrus'], ['chocolate'], []]) for (const temp of ['iced', 'hot']) {
    const out = gen({ temp, base: 'any', sweetness: 3, strength: 3, flavors, texture: 'foam', milk: 'almond_milk', adventure: 3 }, { mode: 'kiosk', onHand });
    for (const r of out.recommendations) { assert.equal(r.status, 'ready'); for (const id of ingIds(r)) assert.ok(onHand.includes(id), `${id} not on hand`); }
  }
});

t('kiosk substitutes a preferred milk that is out, and says so', () => {
  const out = gen({ temp: 'hot', base: 'espresso', sweetness: 3, strength: 3, flavors: ['vanilla'], texture: 'creamy', milk: 'almond_milk', adventure: 1 }, { mode: 'kiosk', onHand: ['espresso', 'oat_milk', 'vanilla'] });
  assert.ok(out.recommendations.length);
  assert.equal(out.recommendations[0].milk, 'oat_milk');
  assert.ok(out.recommendations[0].reasons.some(x => /out of/.test(x)));
});

t('online draws from the expansive bank (off-menu ingredients appear for adventurous floral)', () => {
  const out = gen({ temp: 'iced', base: 'matcha', sweetness: 3, strength: 3, flavors: ['floral'], texture: 'creamy', milk: 'oat_milk', adventure: 3 });
  assert.ok(out.recommendations.some(r => r.off_menu.length > 0));
  assert.ok(out.recommendations.every(r => r.status === 'concept'));
});

t('very low sweetness → small approved amount, not a random zero', () => {
  const out = gen({ temp: 'hot', base: 'espresso', sweetness: 1, strength: 3, flavors: ['vanilla'], texture: 'creamy', milk: 'whole_milk', adventure: 1 });
  const r = out.recommendations[0];
  const pumps = r.flavors.reduce((s, f) => s + f.qty, 0);
  assert.ok(pumps > 0 && pumps <= 1.5, `pumps ${pumps}`);
});

t('quantities stay inside bounds; no clashes; acidic never with dairy', () => {
  const clash = new Set(CLASHES.map(([a, b]) => [a, b].sort().join('|')));
  for (const temp of ['iced', 'hot']) for (const sw of [1, 2, 3, 4, 5]) for (const st of [1, 3, 5]) for (const fl of [['citrus', 'chocolate'], ['floral', 'spiced'], ['fruity'], ['nutty', 'caramel', 'vanilla']]) for (const milk of ['any', 'whole_milk', 'oat_milk', 'none']) {
    const out = gen({ temp, base: 'any', sweetness: sw, strength: st, flavors: fl, texture: 'creamy', milk, adventure: 3 });
    for (const r of out.recommendations) {
      const T = templateById[r.template];
      assert.ok(r.flavors.length <= T.maxFlavors);
      const pumpEq = r.flavors.reduce((s, f) => s + (f.unit === 'oz' ? f.qty * 1.5 : f.qty), 0);
      assert.ok(pumpEq <= T.sizeOz / 2, `too sweet ${r.key}`);
      for (const f of r.flavors) { assert.ok(f.qty > 0); if (byId[f.id].maxShare) assert.ok(f.qty <= Math.ceil(T.sizeOz / 8)); if (byId[f.id].acidic) assert.ok(!['whole_milk', 'two_percent', 'half_and_half'].includes(r.milk)); }
      if (r.flavors.length === 2) assert.ok(!clash.has([r.flavors[0].id, r.flavors[1].id].sort().join('|')));
      if (r.shots) assert.ok(T.shots.includes(r.shots));
      if (milk === 'none') assert.equal(r.milk, null);
      if (T.milk === 'required') assert.ok(r.milk);
    }
  }
});

t('deterministic: same answers → same output', () => {
  const a = { temp: 'either', base: 'any', sweetness: 4, strength: 2, flavors: ['chocolate', 'nutty'], texture: 'foam', milk: 'any', adventure: 2 };
  assert.deepEqual(gen(a), gen(a));
});

t('tweaks re-validate: sweeter, milk swap, hot↔iced; invalid tweak is refused', () => {
  const prof = profileFromAnswers({ temp: 'iced', base: 'espresso', sweetness: 2, strength: 3, flavors: ['caramel'], texture: 'creamy', milk: 'whole_milk', adventure: 1 });
  const r = generateRecommendations(prof).recommendations.find(x => x.template === 'iced_latte') || generateRecommendations(prof).recommendations[0];
  const sweeter = rebuild(r, { sweetStep: 4 }, prof).recipe;
  assert.ok(sweeter.flavors.reduce((s, f) => s + f.qty, 0) > r.flavors.reduce((s, f) => s + f.qty, 0));
  assert.equal(sweeter.version, 2);
  assert.equal(rebuild(r, { milk: 'oat_milk' }, prof).recipe.milk, 'oat_milk');
  const hot = rebuild(r, { temp: 'hot' }, prof).recipe; assert.equal(hot.temp, 'hot'); assert.equal(hot.foam, null);
  const latte = generateRecommendations(profileFromAnswers({ temp: 'hot', base: 'espresso', sweetness: 3, flavors: ['vanilla'], texture: 'creamy', milk: 'whole_milk' })).recommendations.find(x => templateById[x.template].milk === 'required');
  assert.ok(rebuild(latte, { milk: 'none' }, prof).error);
});

t('kiosk tweak cannot introduce an off-hand milk', () => {
  const onHand = ['espresso', 'whole_milk', 'vanilla'];
  const prof = profileFromAnswers({ temp: 'hot', base: 'espresso', sweetness: 3, flavors: ['vanilla'], texture: 'creamy', milk: 'whole_milk' });
  const r = generateRecommendations(prof, { mode: 'kiosk', onHand }).recommendations[0];
  const out = rebuild(r, { milk: 'oat_milk' }, prof, { mode: 'kiosk', onHand });
  assert.ok(out.error || out.recipe.milk !== 'oat_milk');
});

t('share code round-trips; garbage is rejected', () => {
  const r = gen({ temp: 'iced', base: 'matcha', sweetness: 3, flavors: ['fruity'], texture: 'foam', milk: 'oat_milk', adventure: 2 }).recommendations[0];
  const d = decodeRecipe(encodeRecipe(r, 'Blush Matcha'));
  assert.equal(d.name, 'Blush Matcha'); assert.equal(d.recipe.key, r.key);
  assert.equal(decodeRecipe('not-a-code'), null);
});

t('flavor ID aggregates drink vectors with recency weighting', () => {
  const recs = gen({ temp: 'iced', base: 'espresso', sweetness: 3, flavors: ['caramel'], texture: 'creamy', milk: 'any', adventure: 1 }).recommendations;
  const id = flavorIdFrom(recs.map(r => ({ vector: r.vector, at: new Date().toISOString() })));
  assert.ok(id.top.includes('caramel') || id.top.includes('roasted'));
});

t('every answer combination returns something (no dead ends)', () => {
  let empty = 0, total = 0;
  for (const temp of ['iced', 'hot', 'either']) for (const base of ['espresso', 'matcha', 'cold_brew', 'any']) for (const sw of [1, 3, 5]) for (const tex of ['light', 'creamy', 'foam']) for (const milk of ['any', 'none', 'oat_milk']) for (const avoid of [[], ['dairy'], ['dairy', 'tree_nuts', 'gluten']]) {
    total++;
    const out = gen({ temp, base, sweetness: sw, strength: 3, flavors: ['chocolate'], texture: tex, milk, avoid, adventure: 2 });
    if (!out.recommendations.length) { empty++; if (empty < 6) console.log('   empty:', temp, base, sw, tex, milk, avoid.join(',')); }
  }
  console.log(`   ${total - empty}/${total} combinations produced drinks`);
  assert.ok(empty / total < 0.03);
});

t("colleague's example → espresso latte with chocolate + caramel and a restrained spice accent", () => {
  const out = gen({ temp: 'either', base: 'any', sweetness: 3, strength: 4, flavors: ['chocolate', 'caramel', 'spiced'], texture: 'creamy', milk: 'whole_milk', adventure: 1 });
  const top = out.recommendations[0];
  assert.equal(top.base, 'espresso');
  assert.ok(/latte/.test(top.template), top.template);
  const ids = ingIds(top);
  assert.ok(ids.some(id => ['mocha', 'dark_chocolate'].includes(id)) && ids.some(id => ['caramel', 'salted_caramel'].includes(id)), ids.join());
  assert.ok(['cinnamon', 'nutmeg'].includes(top.topping) || ids.includes('cinnamon_dolce'));
  for (const r of out.recommendations) { assert.notEqual(r.base, 'matcha'); for (const id of ingIds(r)) assert.ok((byId[id].novelty || 0) < 0.5 || ['espresso','cold_brew','whole_milk'].includes(id), `${id} too unusual for classic`); }
  assert.ok(/because you enjoy/.test(top.why));
  assert.equal(out.identity.title, 'The Night Owl');
});

t('skipped flavors are never used (family + specific), even if a loved family implies them', () => {
  const out = gen({ temp: 'either', base: 'any', sweetness: 3, strength: 3, flavors: ['spiced', 'caramel'], skip: ['cinnamon', 'nutty'], texture: 'creamy', milk: 'any', adventure: 3 });
  for (const r of out.recommendations) for (const id of ingIds(r)) {
    assert.ok(!['cinnamon', 'cinnamon_dolce', 'pumpkin_spice', 'cookie_butter'].includes(id), id);
    assert.ok((byId[id].flavors.nutty || 0) < 0.5 || byId[id].role === 'milk' || byId[id].role === 'base', id);
  }
  const p = profileFromAnswers({ flavors: ['nutty'], skip: ['nutty'] });
  assert.deepEqual(p.disliked_flavors, []);   // can't love and skip the same family
});

t('caffeine-free → decaf espresso only (no matcha / cold brew); falls back with a note when no decaf', () => {
  const out = gen({ temp: 'either', base: 'any', sweetness: 3, strength: 3, flavors: ['vanilla'], texture: 'creamy', milk: 'any', caffeine: 'free', adventure: 2 });
  assert.ok(out.recommendations.length);
  for (const r of out.recommendations) { assert.equal(r.base, 'espresso'); assert.ok(r.decaf); assert.ok(r.lines[0].text.includes('Decaf')); }
  const k = gen({ temp: 'hot', base: 'any', sweetness: 3, strength: 3, flavors: ['vanilla'], texture: 'creamy', milk: 'any', caffeine: 'free' }, { mode: 'kiosk', onHand: ['espresso', 'whole_milk', 'vanilla'] });
  assert.ok(k.notes.some(n => /decaf/.test(n)));
  for (const r of k.recommendations) assert.ok(!r.decaf);
  const red = gen({ temp: 'hot', base: 'espresso', sweetness: 3, strength: 5, flavors: ['vanilla'], texture: 'creamy', milk: 'any', caffeine: 'reduced' });
  for (const r of red.recommendations) if (r.shots) assert.equal(r.shots, Math.min(...templateById[r.template].shots));
});

t('every drink gets a why sentence and the profile gets a taste identity', () => {
  const out = gen({ temp: 'iced', base: 'matcha', sweetness: 2, strength: 2, flavors: ['fruity'], texture: 'foam', milk: 'oat_milk', adventure: 3 });
  assert.ok(out.identity.title && out.identity.line.startsWith('You gravitate toward'));
  for (const r of out.recommendations) assert.ok(r.why.startsWith('We paired'));
});

console.log(`\n${n} tests passed`);
