# Distinct. Yours

Personalized drink discovery: a quick survey that returns three drinks built for the guest, which they can tweak, name and keep.

| Where | URL | Ingredients used |
|---|---|---|
| Online | `/yours.html` | The full ingredient bank. Results are labeled "recipe concept" when they use something we don't stock, and every pick is logged as menu inspiration. |
| Kiosk (tablet at the cart / event) | `/yours.html?kiosk=1` (optionally `&event=<event id>`) | Only what's marked **on hand** in Admin → Yours, so every suggestion can be made right now. |
| Shared drink | `/yours.html#d=<code>` | The guest's saved recipe card (the QR code / share link). No account needed. |

## One-time setup
1. Supabase → SQL Editor → paste `yours/setup.sql` → Run.
2. Admin → **Yours** → mark what's on hand → **Save on-hand list**.
   - Until the list is saved, the kiosk uses the default cart basics: the ingredients marked `core` in `catalog.js`.

## Files
- `catalog.js`: the ingredient bank, drink templates, clashes, good pairs and avoid tags.
  - **All quantities are placeholders.** Change sizes, shots, milk ounces, pumps per sweetness step and caps here.
- `engine.js`: the pure, deterministic engine. There's no AI and no network: the same answers always give the same drinks. Run its tests with `node yours/test/engine.test.mjs`.
- `app.js` + `yours.css` + `../yours.html`: the survey UI.
  - Kiosk mode adds an attract screen, larger touch targets, an idle "Still there?" prompt that resets after about a minute, an auto-reset after the final screen, a screen wake lock, and a QR code to take the recipe home.
- `../netlify/functions/yours-log.js`: public endpoint. Records each survey and the chosen drink, with no personal details.
- `../netlify/functions/admin-yours.js`: admin endpoint. Saves the on-hand list and reads creations for the Inspiration view.

## How a drink is chosen
1. **Hard rules first.** These are never outweighed by any score:
   - avoids, including `*_trace` tags
   - kiosk on-hand only
   - temperature and base
   - no acidic flavor with dairy milk
   - no clashing pairs
   - template bounds and caps on strong syrups
2. **Candidates.** For each eligible template, the engine tries no flavor, one flavor or two flavors, drawn from the 7 flavors that best match the guest, plus an optional cold foam and topping. Each candidate is built, then validated.
3. **Score (0–100).** `0.35 taste_match + 0.25 flavor_harmony + 0.20 recipe_balance + 0.10 novelty_fit + 0.10 operational_fit`. Every component is stored per drink.
4. **Diversity re-rank** so the three aren't near-identical lattes.
   - If a base preference yields fewer than three drinks, the list is topped up with close matches on another base.
   - If nothing fits, the engine relaxes the base or the temperature and tells the guest.
5. **Presentation.** Each drink gets recipe lines, a barista method, plain-language reasons and three name ideas. The name ideas are deterministic; an AI naming service could replace them later, and this logic would stay as the fallback.

Tweaks (sweetness, milk, hot/iced) go through `rebuild()`, which re-runs every rule, so a guest can't tweak into something we can't make.

## Flavor ID (future accounts / app)
Every drink carries a 12-dimension flavor `vector` (see `FLAVOR_DIMS`), and each chosen drink's vector is stored in `yours_creations.flavor_vector`. `yours_creations.customer_id` is already in the table.

`flavorIdFrom([{ vector, weight, at }])` turns a customer's chosen drinks, saved drinks and, later, order history into one fingerprint: recent drinks count more, and it returns the top notes. For order history, map each menu item to a recipe and take that recipe's vector.

A future `yours_flavor_ids` table is sketched at the bottom of `setup.sql`. The engine can later take a stored Flavor ID as a soft preference, so returning guests skip most of the survey.
