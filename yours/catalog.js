// yours/catalog.js
// ─────────────────────────────────────────────────────────────────────────────
// Distinct. Yours — ingredient bank + drink templates.
//
// This is the "expansive" bank used online (recipe inspiration). At a kiosk the
// engine only uses what staff marked ON HAND in Admin → Yours.
//
// ⚠ Every quantity here is a PLACEHOLDER for Distinct. to confirm (cup sizes,
// shots, ounces of milk, pumps per size, maximums). Change numbers here only —
// the engine reads everything from this file.
//
// Units: shot (espresso), oz, pump (≈ ¼ oz syrup), tsp, scoop, dash.
// Flavor scale 0–1 per dimension (operational heuristics, not lab data).
// ─────────────────────────────────────────────────────────────────────────────

export const CATALOG_VERSION = 'bank-2026-11-22';

/** Dimensions of every flavor vector (drinks, ingredients and — later — a customer's Flavor ID). */
export const FLAVOR_DIMS = ['sweet', 'roasted', 'chocolate', 'caramel', 'vanilla', 'nutty', 'floral', 'fruity', 'spiced', 'citrus', 'earthy', 'creamy'];

/** Survey flavor families → the flavor dimension each one targets. */
export const FLAVOR_FAMILIES = {
  chocolate: { label: 'Chocolate', dim: 'chocolate' },
  caramel: { label: 'Caramel', dim: 'caramel' },
  vanilla: { label: 'Vanilla', dim: 'vanilla' },
  nutty: { label: 'Nutty', dim: 'nutty' },
  floral: { label: 'Floral', dim: 'floral' },
  fruity: { label: 'Fruity', dim: 'fruity' },
  spiced: { label: 'Warm spice', dim: 'spiced' },
  citrus: { label: 'Citrus', dim: 'citrus' },
};

/** Things a guest can ask us to avoid → hard exclusions. */
export const AVOIDS = {
  dairy: { label: 'Dairy' },
  tree_nuts: { label: 'Tree nuts' },
  soy: { label: 'Soy' },
  gluten: { label: 'Gluten' },
  coconut: { label: 'Coconut' },
};

/** Caffeine preference (separate from allergies). 'free' uses decaf espresso when it's available. */
export const CAFFEINE = {
  regular: { label: 'Regular', sub: 'Full strength' },
  reduced: { label: 'Reduced', sub: 'Lighter on caffeine' },
  free: { label: 'Caffeine-free', sub: 'Decaf, where available' },
};

/** Specific flavors people often want to skip (on top of whole families). → ingredient ids excluded. */
export const SKIP_SPECIFIC = {
  cinnamon: { label: 'Cinnamon', ids: ['cinnamon', 'cinnamon_dolce', 'pumpkin_spice', 'cookie_butter'] },
  hazelnut: { label: 'Hazelnut', ids: ['hazelnut', 'toffee_nut'] },
  coconut_flavor: { label: 'Coconut', ids: ['coconut_syrup', 'coconut_milk'] },
  lavender: { label: 'Lavender', ids: ['lavender', 'dried_lavender'] },
  rose: { label: 'Rose', ids: ['rose'] },
  peppermint: { label: 'Mint', ids: ['peppermint'] },
  honey: { label: 'Honey', ids: ['honey'] },
  salt: { label: 'Salty-sweet', ids: ['salted_caramel', 'salted_cream_foam', 'sea_salt'] },
};

// helper: build a flavor object with zeros for missing dims
const fl = o => Object.fromEntries(FLAVOR_DIMS.map(d => [d, o[d] || 0]));

/**
 * role: base | milk | syrup | sauce | puree | sweetener | foam | topping
 * core: usually stocked on the cart (used as the default on-hand list until staff save their own)
 * novelty: 0 = familiar … 1 = adventurous
 * pairs: bases it is approved with; acidic: never combined with dairy-style milks (curdling risk)
 * allergens: hard-exclusion tags. dairy-free milks list `milkFree: true` is NOT implied — only tags count.
 */
export const INGREDIENTS = [
  // ── bases ──
  { id: 'decaf_espresso', name: 'Decaf Espresso', role: 'base', decafOf: 'espresso', temps: ['hot', 'iced'], allergens: [], caffeine: 'none', flavors: fl({ roasted: 0.9, chocolate: 0.25, earthy: 0.3 }) },
  { id: 'espresso', name: 'Espresso', role: 'base', core: true, temps: ['hot', 'iced'], allergens: [], caffeine: 'high', flavors: fl({ roasted: 1, chocolate: 0.25, earthy: 0.3 }) },
  { id: 'cold_brew', name: 'Cold Brew', role: 'base', core: true, temps: ['iced'], allergens: [], caffeine: 'high', flavors: fl({ roasted: 0.8, chocolate: 0.35, earthy: 0.2 }) },
  { id: 'matcha', name: 'Ceremonial Matcha', role: 'base', core: true, temps: ['hot', 'iced'], allergens: [], caffeine: 'medium', flavors: fl({ earthy: 1, floral: 0.15 }) },

  // ── milks ──
  { id: 'whole_milk', name: 'Whole Milk', role: 'milk', core: true, allergens: ['dairy'], creamy: 0.8, flavors: fl({ creamy: 0.8, sweet: 0.15 }) },
  { id: 'two_percent', name: '2% Milk', role: 'milk', allergens: ['dairy'], creamy: 0.6, flavors: fl({ creamy: 0.6, sweet: 0.1 }) },
  { id: 'oat_milk', name: 'Oat Milk', role: 'milk', core: true, allergens: ['gluten_trace'], creamy: 0.75, flavors: fl({ creamy: 0.7, sweet: 0.25, nutty: 0.1 }) },
  { id: 'almond_milk', name: 'Almond Milk', role: 'milk', core: true, allergens: ['tree_nuts'], creamy: 0.45, flavors: fl({ creamy: 0.4, nutty: 0.4 }) },
  { id: 'coconut_milk', name: 'Coconut Milk', role: 'milk', allergens: ['coconut'], creamy: 0.6, flavors: fl({ creamy: 0.6, sweet: 0.2, fruity: 0.1 }) },
  { id: 'soy_milk', name: 'Soy Milk', role: 'milk', allergens: ['soy'], creamy: 0.55, flavors: fl({ creamy: 0.55, sweet: 0.15 }) },
  { id: 'half_and_half', name: 'Half & Half', role: 'milk', allergens: ['dairy'], creamy: 1, flavors: fl({ creamy: 1, sweet: 0.1 }) },

  // ── syrups ──
  { id: 'vanilla', name: 'Vanilla Syrup', role: 'syrup', core: true, novelty: 0, pairs: ['espresso', 'cold_brew', 'matcha'], allergens: [], flavors: fl({ sweet: 0.8, vanilla: 1 }) },
  { id: 'caramel', name: 'Caramel Syrup', role: 'syrup', core: true, novelty: 0, pairs: ['espresso', 'cold_brew'], allergens: ['dairy_trace'], flavors: fl({ sweet: 0.9, caramel: 1 }) },
  { id: 'hazelnut', name: 'Hazelnut Syrup', role: 'syrup', core: true, novelty: 0.1, pairs: ['espresso', 'cold_brew'], allergens: ['tree_nuts'], flavors: fl({ sweet: 0.8, nutty: 1, chocolate: 0.15 }) },
  { id: 'brown_sugar', name: 'Brown Sugar Syrup', role: 'syrup', novelty: 0.25, pairs: ['espresso', 'cold_brew', 'matcha'], allergens: [], flavors: fl({ sweet: 0.9, caramel: 0.6, spiced: 0.1 }) },
  { id: 'cinnamon_dolce', name: 'Cinnamon Dolce Syrup', role: 'syrup', novelty: 0.3, pairs: ['espresso', 'cold_brew'], allergens: [], flavors: fl({ sweet: 0.8, spiced: 0.9, caramel: 0.2 }) },
  { id: 'maple', name: 'Maple Syrup', role: 'syrup', novelty: 0.35, pairs: ['espresso', 'cold_brew'], allergens: [], flavors: fl({ sweet: 0.85, caramel: 0.5, nutty: 0.2 }) },
  { id: 'toffee_nut', name: 'Toffee Nut Syrup', role: 'syrup', novelty: 0.35, pairs: ['espresso', 'cold_brew'], allergens: ['tree_nuts'], flavors: fl({ sweet: 0.85, caramel: 0.6, nutty: 0.7 }) },
  { id: 'pistachio', name: 'Pistachio Syrup', role: 'syrup', novelty: 0.55, pairs: ['espresso', 'matcha'], allergens: ['tree_nuts'], flavors: fl({ sweet: 0.7, nutty: 0.9, vanilla: 0.2 }) },
  { id: 'toasted_marshmallow', name: 'Toasted Marshmallow Syrup', role: 'syrup', novelty: 0.55, pairs: ['espresso', 'cold_brew'], allergens: [], flavors: fl({ sweet: 0.95, vanilla: 0.6, caramel: 0.3 }) },
  { id: 'lavender', name: 'Lavender Syrup', role: 'syrup', novelty: 0.7, maxShare: 0.5, pairs: ['espresso', 'matcha', 'cold_brew'], allergens: [], flavors: fl({ sweet: 0.7, floral: 1 }) },
  { id: 'rose', name: 'Rose Syrup', role: 'syrup', novelty: 0.8, maxShare: 0.4, pairs: ['matcha', 'espresso'], allergens: [], flavors: fl({ sweet: 0.7, floral: 0.9, fruity: 0.2 }) },
  { id: 'cardamom', name: 'Cardamom Syrup', role: 'syrup', novelty: 0.8, maxShare: 0.5, pairs: ['espresso', 'cold_brew'], allergens: [], flavors: fl({ sweet: 0.6, spiced: 1, citrus: 0.15 }) },
  { id: 'pumpkin_spice', name: 'Pumpkin Spice Syrup', role: 'syrup', novelty: 0.3, seasonal: 'fall', pairs: ['espresso', 'cold_brew'], allergens: [], flavors: fl({ sweet: 0.8, spiced: 0.9, caramel: 0.2 }) },
  { id: 'peppermint', name: 'Peppermint Syrup', role: 'syrup', novelty: 0.4, seasonal: 'winter', maxShare: 0.5, pairs: ['espresso'], allergens: [], flavors: fl({ sweet: 0.7, floral: 0.2, citrus: 0.2 }) },
  { id: 'coconut_syrup', name: 'Coconut Syrup', role: 'syrup', novelty: 0.5, pairs: ['espresso', 'cold_brew', 'matcha'], allergens: ['coconut'], flavors: fl({ sweet: 0.8, fruity: 0.4, creamy: 0.2 }) },
  { id: 'orange', name: 'Orange Syrup', role: 'syrup', novelty: 0.75, acidic: true, maxShare: 0.6, pairs: ['espresso', 'cold_brew'], allergens: [], flavors: fl({ sweet: 0.7, citrus: 1, fruity: 0.3 }) },
  { id: 'raspberry', name: 'Raspberry Syrup', role: 'syrup', novelty: 0.55, pairs: ['espresso', 'matcha', 'cold_brew'], allergens: [], flavors: fl({ sweet: 0.8, fruity: 1, citrus: 0.15 }) },
  { id: 'dark_chocolate', name: 'Dark Chocolate Syrup', role: 'syrup', novelty: 0.15, pairs: ['espresso', 'cold_brew'], allergens: [], flavors: fl({ sweet: 0.7, chocolate: 1, roasted: 0.2 }) },
  { id: 'sf_vanilla', name: 'Sugar-Free Vanilla', role: 'syrup', novelty: 0.1, lowSugar: true, pairs: ['espresso', 'cold_brew', 'matcha'], allergens: [], flavors: fl({ sweet: 0.5, vanilla: 0.9 }) },

  // ── sauces / purées / sweeteners ──
  { id: 'mocha', name: 'Chocolate Sauce', role: 'sauce', core: true, novelty: 0.05, pairs: ['espresso', 'cold_brew'], allergens: ['dairy_trace'], flavors: fl({ sweet: 0.7, chocolate: 1 }) },
  { id: 'white_mocha', name: 'White Chocolate Sauce', role: 'sauce', novelty: 0.25, pairs: ['espresso', 'matcha', 'cold_brew'], allergens: ['dairy'], flavors: fl({ sweet: 0.95, vanilla: 0.5, creamy: 0.4, chocolate: 0.3 }) },
  { id: 'salted_caramel', name: 'Salted Caramel Sauce', role: 'sauce', novelty: 0.2, pairs: ['espresso', 'cold_brew'], allergens: ['dairy'], flavors: fl({ sweet: 0.85, caramel: 1, creamy: 0.2 }) },
  { id: 'cookie_butter', name: 'Cookie Butter Sauce', role: 'sauce', novelty: 0.65, pairs: ['espresso', 'cold_brew'], allergens: ['gluten', 'soy'], flavors: fl({ sweet: 0.9, spiced: 0.5, caramel: 0.5 }) },
  { id: 'strawberry_puree', name: 'Strawberry Purée', role: 'puree', core: true, novelty: 0.45, pairs: ['matcha', 'espresso'], allergens: [], flavors: fl({ sweet: 0.7, fruity: 1 }) },
  { id: 'mango_puree', name: 'Mango Purée', role: 'puree', novelty: 0.6, pairs: ['matcha'], allergens: [], flavors: fl({ sweet: 0.75, fruity: 1, citrus: 0.2 }) },
  { id: 'blueberry_puree', name: 'Blueberry Purée', role: 'puree', novelty: 0.65, pairs: ['matcha', 'espresso'], allergens: [], flavors: fl({ sweet: 0.65, fruity: 0.9 }) },
  { id: 'honey', name: 'Honey', role: 'sweetener', novelty: 0.3, pairs: ['espresso', 'matcha', 'cold_brew'], allergens: [], flavors: fl({ sweet: 0.9, floral: 0.35 }) },

  // ── cold foams ──
  { id: 'vanilla_cold_foam', name: 'Vanilla Sweet Cream Cold Foam', role: 'foam', core: true, temps: ['iced'], allergens: ['dairy'], flavors: fl({ creamy: 1, vanilla: 0.6, sweet: 0.5 }) },
  { id: 'salted_cream_foam', name: 'Salted Cream Cold Foam', role: 'foam', temps: ['iced'], allergens: ['dairy'], flavors: fl({ creamy: 1, caramel: 0.25, sweet: 0.3 }) },
  { id: 'oat_cold_foam', name: 'Oat Cold Foam', role: 'foam', temps: ['iced'], allergens: ['gluten_trace'], flavors: fl({ creamy: 0.8, sweet: 0.35, nutty: 0.1 }) },

  // ── toppings ──
  { id: 'cinnamon', name: 'Cinnamon Dust', role: 'topping', core: true, novelty: 0.1, allergens: [], flavors: fl({ spiced: 1 }) },
  { id: 'cocoa', name: 'Cocoa Powder', role: 'topping', novelty: 0.1, allergens: [], flavors: fl({ chocolate: 0.9, roasted: 0.2 }) },
  { id: 'caramel_drizzle', name: 'Caramel Drizzle', role: 'topping', novelty: 0.1, allergens: ['dairy_trace'], flavors: fl({ caramel: 1, sweet: 0.4 }) },
  { id: 'sea_salt', name: 'Flaky Sea Salt', role: 'topping', novelty: 0.5, allergens: [], flavors: fl({ caramel: 0.2 }) },
  { id: 'nutmeg', name: 'Nutmeg', role: 'topping', novelty: 0.35, allergens: [], flavors: fl({ spiced: 0.8, nutty: 0.2 }) },
  { id: 'orange_zest', name: 'Orange Zest', role: 'topping', novelty: 0.6, allergens: [], flavors: fl({ citrus: 1 }) },
  { id: 'dried_lavender', name: 'Dried Lavender Buds', role: 'topping', novelty: 0.75, allergens: [], flavors: fl({ floral: 1 }) },
  { id: 'crushed_pistachio', name: 'Crushed Pistachio', role: 'topping', novelty: 0.6, allergens: ['tree_nuts'], flavors: fl({ nutty: 1 }) },
];

/**
 * Allergen tags an "avoid" covers. *_trace tags = may contain / shared equipment → still excluded,
 * because we never promise absence of cross-contact.
 */
export const AVOID_TAGS = {
  dairy: ['dairy', 'dairy_trace'],
  tree_nuts: ['tree_nuts'],
  soy: ['soy'],
  gluten: ['gluten', 'gluten_trace'],
  coconut: ['coconut'],
};

/** Combinations we never put together (taste or preparation). */
export const CLASHES = [
  ['peppermint', 'lavender'], ['peppermint', 'rose'], ['peppermint', 'orange'], ['peppermint', 'cardamom'],
  ['lavender', 'pumpkin_spice'], ['rose', 'pumpkin_spice'], ['lavender', 'cookie_butter'],
  ['orange', 'strawberry_puree'], ['mocha', 'white_mocha'], ['mocha', 'dark_chocolate'], ['caramel', 'salted_caramel'],
  ['rose', 'lavender'], ['cardamom', 'pumpkin_spice'], ['honey', 'maple'],
];

/** Combinations known to work well (small harmony bonus). */
export const GOOD_PAIRS = [
  ['vanilla', 'caramel'], ['mocha', 'hazelnut'], ['mocha', 'peppermint'], ['mocha', 'orange'], ['mocha', 'raspberry'],
  ['vanilla', 'lavender'], ['honey', 'lavender'], ['white_mocha', 'raspberry'], ['white_mocha', 'strawberry_puree'],
  ['vanilla', 'strawberry_puree'], ['brown_sugar', 'cinnamon_dolce'], ['maple', 'cinnamon_dolce'], ['caramel', 'hazelnut'],
  ['vanilla', 'cardamom'], ['honey', 'cardamom'], ['white_mocha', 'pistachio'], ['vanilla', 'coconut_syrup'], ['mocha', 'coconut_syrup'],
  ['toasted_marshmallow', 'mocha'], ['mocha', 'caramel'], ['mocha', 'salted_caramel'], ['dark_chocolate', 'caramel'], ['caramel', 'cinnamon_dolce'],
  ['mocha', 'cinnamon_dolce'], ['dark_chocolate', 'cinnamon_dolce'], ['vanilla', 'cinnamon_dolce'], ['vanilla', 'hazelnut'], ['vanilla', 'mocha'], ['dark_chocolate', 'hazelnut'], ['dark_chocolate', 'orange'], ['dark_chocolate', 'raspberry'], ['dark_chocolate', 'peppermint'], ['dark_chocolate', 'coconut_syrup'], ['toasted_marshmallow', 'dark_chocolate'], ['honey', 'rose'], ['vanilla', 'blueberry_puree'], ['mango_puree', 'coconut_syrup'],
];

/**
 * Drink templates. Sizes and amounts are placeholders.
 * shots: [mellow … bold] by strength; milkOz: default milk; maxFlavors: syrups/sauces/purées allowed
 * pumps: total sweetener pumps for sweetness steps 1–5 (barely → dessert)
 * milk: 'required' | 'optional' (splash allowed) | 'none'
 */
export const TEMPLATES = [
  { id: 'latte', name: 'Latte', base: 'espresso', temp: 'hot', sizeOz: 12, shots: [1, 2, 2, 2, 3], milkOz: 9, milk: 'required', texture: ['creamy'], maxFlavors: 2, foam: false, topping: true, pumps: [1, 2, 3, 4, 5], swap: 'iced_latte' },
  { id: 'cappuccino', name: 'Cappuccino', base: 'espresso', temp: 'hot', sizeOz: 8, shots: [1, 2, 2, 2, 2], milkOz: 5, milk: 'required', texture: ['foam', 'light'], maxFlavors: 1, foam: false, topping: true, pumps: [1, 1, 2, 2, 3], swap: 'iced_latte' },
  { id: 'cortado', name: 'Cortado', base: 'espresso', temp: 'hot', sizeOz: 4.5, shots: [2, 2, 2, 2, 2], milkOz: 2, milk: 'required', texture: ['creamy', 'light'], minStrength: 3, maxFlavors: 1, foam: false, topping: false, pumps: [0.5, 1, 1, 1.5, 2], swap: 'iced_latte' },
  { id: 'americano', name: 'Americano', base: 'espresso', temp: 'hot', sizeOz: 12, shots: [1, 2, 2, 3, 3], milkOz: 2, milk: 'optional', texture: ['light'], maxFlavors: 1, foam: false, topping: false, pumps: [1, 1, 2, 3, 4], swap: 'iced_americano' },
  { id: 'iced_latte', name: 'Iced Latte', base: 'espresso', temp: 'iced', sizeOz: 16, shots: [1, 2, 2, 3, 3], milkOz: 9, milk: 'required', texture: ['creamy', 'foam'], maxFlavors: 2, foam: true, topping: true, pumps: [1, 2, 3, 4, 6], swap: 'latte' },
  { id: 'shaken_espresso', name: 'Shaken Espresso', base: 'espresso', temp: 'iced', sizeOz: 16, shots: [2, 3, 3, 3, 3], milkOz: 3, milk: 'optional', texture: ['light', 'foam'], minStrength: 3, maxFlavors: 2, foam: false, topping: true, pumps: [1, 2, 3, 4, 5], swap: 'cortado' },
  { id: 'iced_americano', name: 'Iced Americano', base: 'espresso', temp: 'iced', sizeOz: 16, shots: [2, 2, 3, 3, 3], milkOz: 2, milk: 'optional', texture: ['light'], maxFlavors: 1, foam: true, topping: false, pumps: [1, 1, 2, 3, 4], swap: 'americano' },
  { id: 'cold_brew', name: 'Cold Brew', base: 'cold_brew', temp: 'iced', sizeOz: 16, baseOz: [8, 9, 10, 11, 12], milkOz: 2, milk: 'optional', texture: ['light', 'foam'], maxFlavors: 1, foam: true, topping: true, pumps: [1, 1, 2, 3, 4], swap: 'americano' },
  { id: 'matcha_latte', name: 'Matcha Latte', base: 'matcha', temp: 'hot', sizeOz: 12, scoops: [1, 1.5, 2, 2, 2.5], milkOz: 10, milk: 'required', texture: ['creamy', 'foam'], maxFlavors: 2, foam: false, topping: true, pumps: [1, 2, 3, 3, 4], swap: 'iced_matcha' },
  { id: 'iced_matcha', name: 'Iced Matcha Latte', base: 'matcha', temp: 'iced', sizeOz: 16, scoops: [1.5, 2, 2, 2.5, 3], milkOz: 10, milk: 'required', texture: ['creamy', 'foam'], maxFlavors: 2, foam: true, topping: false, pumps: [1, 2, 3, 4, 5], swap: 'matcha_latte' },
];

export const byId = Object.fromEntries(INGREDIENTS.map(i => [i.id, i]));
export const templateById = Object.fromEntries(TEMPLATES.map(t => [t.id, t]));
export const DEFAULT_ON_HAND = INGREDIENTS.filter(i => i.core).map(i => i.id);
