// yours/app.js — Distinct. Yours survey → recommendations → tweak → keep.
// Online:  yours.html                 (expansive ingredient bank, results logged as menu inspiration)
// Kiosk:   yours.html?kiosk=1[&event=<event id>]   (only ON-HAND ingredients, big targets, auto-reset)
// Shared:  yours.html#d=<code>        (someone's saved drink card)
import { profileFromAnswers, generateRecommendations, rebuild, encodeRecipe, decodeRecipe, ENGINE_VERSION } from './engine.js';
import { byId, FLAVOR_FAMILIES, AVOIDS, AVOID_TAGS, DEFAULT_ON_HAND, CATALOG_VERSION, templateById } from './catalog.js';

const SB = 'https://qjsitqvfimwiuoojsoge.supabase.co';
const SB_KEY = 'sb_publishable_edpOH0H5-T6E1A5NOjOcnw_ikl5TzTv';
const LOGO = 'scene-engine/assets/logo.png';
const qs = new URLSearchParams(location.search);
const KIOSK = qs.get('kiosk') === '1';
const EVENT_ID = qs.get('event') || null;
const IDLE_MS = 60000, IDLE_GRACE = 12, FINAL_RESET_S = 45;

const app = document.getElementById('app');
if (KIOSK) document.body.classList.add('kiosk');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ───────────────────────── state ─────────────────────────
let S;
function fresh() {
  S = { step: -1, answers: { flavors: [], avoid: [] }, profile: null, result: null, chosen: null, name: '', tweaks: 0, log: null };
}
fresh();
let onHand = DEFAULT_ON_HAND.slice(), inventorySource = 'default';

// ───────────────────────── questions ─────────────────────────
const MILKS = ['whole_milk', 'oat_milk', 'almond_milk', 'two_percent', 'soy_milk', 'coconut_milk'];
const QUESTIONS = [
  { key: 'temp', q: 'Iced or hot?', opts: [['iced', 'Iced', 'Cold and refreshing'], ['hot', 'Hot', 'Warm and cozy'], ['either', 'Either is fine', "We'll pick"]] },
  { key: 'base', q: 'Pick your base', opts: [['espresso', 'Espresso', 'Bold and classic'], ['matcha', 'Matcha', 'Earthy, vibrant green tea'], ['cold_brew', 'Cold brew', 'Smooth, slow-steeped'], ['any', 'Surprise me', 'Open to anything']] },
  { key: 'sweetness', q: 'How sweet?', scale: true, opts: [[1, 'Barely', 'A whisper'], [2, 'A little', 'Lightly sweet'], [3, 'Balanced', 'Just right'], [4, 'Sweet', 'Treat yourself'], [5, 'Dessert', 'All in']] },
  { key: 'strength', q: 'How strong?', scale: true, skip: a => a.base === 'matcha', opts: [[1, 'Smooth', 'Barely there'], [2, 'Mellow', 'Easy-going'], [3, 'Balanced', 'Classic'], [4, 'Strong', 'Wake-up call'], [5, 'Bold', 'Coffee-forward']] },
  { key: 'flavors', q: 'Flavors you love', sub: 'Pick up to three.', multi: 3, opts: Object.entries(FLAVOR_FAMILIES).map(([k, v]) => [k, v.label, { chocolate: 'Rich, cocoa', caramel: 'Buttery, toasty', vanilla: 'Soft, sweet', nutty: 'Hazelnut, pistachio', floral: 'Lavender, rose', fruity: 'Berries, mango', spiced: 'Cinnamon, cardamom', citrus: 'Bright orange' }[k]]) },
  { key: 'texture', q: 'Texture?', opts: [['light', 'Light & clean', 'Little or no milk'], ['creamy', 'Silky & creamy', 'Smooth with milk'], ['foam', 'Foam on top', 'Cold foam or a foamy cap']] },
  { key: 'milk', q: 'Milk & anything to avoid', milk: true },
  { key: 'adventure', q: 'How adventurous?', opts: [[1, 'Keep it classic', 'Familiar favorites'], [2, 'A little twist', 'Something new, not wild'], [3, 'Surprise me', 'Take me somewhere new']] },
];
const activeQs = () => QUESTIONS.filter(q => !(q.skip && q.skip(S.answers)));
/** does this milk clash with something the guest asked us to avoid? */
const milkBlocked = (m, avoid) => m !== 'none' && m !== 'any' && (byId[m].allergens || []).some(t => avoid.some(a => (AVOID_TAGS[a] || []).includes(t)));

// ───────────────────────── chrome ─────────────────────────
function top(progress) {
  return `<header class="y-top">
      <a href="${KIOSK ? '#' : '/'}" ${KIOSK ? 'data-act="home"' : ''} aria-label="Distinct. Coffee Co."><img class="y-logo" src="${LOGO}" alt="Distinct. Coffee Co."></a>
      <div class="y-top-r">${KIOSK ? '<span>Distinct. Yours</span>' : '<a class="y-link" href="/">Back to site</a>'}${S.step >= 0 ? '<button class="y-link" data-act="restart">Start over</button>' : ''}</div>
    </header>
    ${progress != null ? `<div class="y-progress" aria-hidden="true"><i style="width:${Math.round(progress * 100)}%"></i></div>` : ''}`;
}
let toastT;
function toast(msg) {
  let el = document.querySelector('.y-toast');
  if (!el) { el = document.createElement('div'); el.className = 'y-toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
  el.textContent = msg; el.classList.add('show');
  clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('show'), 2600);
}

// ───────────────────────── screens ─────────────────────────
function renderIntro() {
  if (KIOSK) {
    app.innerHTML = `<div class="y-attract" data-act="start" role="button" tabindex="0" aria-label="Start">
        <img src="${LOGO}" alt="">
        <h1>Find your<br>signature drink.</h1>
        <p>Tap to start · 8 quick taps</p>
        <div class="pulse"></div>
      </div>`;
    return;
  }
  app.innerHTML = `${top(null)}
    <section class="y-screen y-intro">
      <div class="y-eyebrow">Distinct. Yours</div>
      <h1 class="y-q">A drink that's<br>yours.</h1>
      <p class="y-sub">Eight quick taps — sweetness, strength, the flavors you love — and we'll craft three drinks made for you. Name your favorite and keep the recipe.</p>
      <div class="y-steps"><span>Under a minute</span><span>No sign-up</span><span>Bring it to the cart</span></div>
      <div class="y-actions"><button class="y-btn" data-act="start">Find my drink →</button></div>
    </section>`;
}

function renderQuestion() {
  const qsList = activeQs();
  const q = qsList[S.step];
  const a = S.answers;
  let body = '';
  if (q.milk) {
    const milks = KIOSK ? MILKS.filter(m => onHand.includes(m)) : MILKS;
    body = `<div class="y-opts">${[...milks.map(m => [m, byId[m].name, '']), ['none', 'No milk', 'Black / dairy-free'], ['any', 'No preference', 'Pick for me']]
      .map(([v, l, s]) => `<button class="y-opt ${a.milk === v ? 'on' : ''} ${milkBlocked(v, a.avoid) ? 'off' : ''}" data-milk="${v}" ${milkBlocked(v, a.avoid) ? 'aria-disabled="true"' : ''}><b>${esc(l)}</b>${s ? `<small>${esc(s)}</small>` : ''}</button>`).join('')}</div>
      <div class="y-label">Anything to avoid?</div>
      <div class="y-chips">${Object.entries(AVOIDS).map(([k, v]) => `<button class="y-chip ${a.avoid.includes(k) ? 'on' : ''}" data-avoid="${k}" aria-pressed="${a.avoid.includes(k)}">${esc(v.label)}</button>`).join('')}</div>
      <div class="y-actions"><button class="y-btn" data-act="next" ${a.milk ? '' : 'disabled'}>Continue →</button></div>`;
  } else if (q.multi) {
    body = `<div class="y-opts">${q.opts.map(([v, l, s]) => `<button class="y-opt ${a.flavors.includes(v) ? 'on' : ''}" data-multi="${v}" aria-pressed="${a.flavors.includes(v)}"><b>${esc(l)}</b><small>${esc(s)}</small></button>`).join('')}</div>
      <div class="y-actions"><button class="y-btn" data-act="next">${a.flavors.length ? 'Continue →' : 'No preference →'}</button></div>`;
  } else {
    const cur = a[q.key];
    body = `<div class="y-opts ${q.scale ? 'y-scale cols-5' : ''}">${q.opts.map(([v, l, s], idx) => `<button class="y-opt ${cur === v ? 'on' : ''}" data-pick="${v}">
        ${q.scale ? `<span class="bar" aria-hidden="true">${[1, 2, 3, 4, 5].map(k => `<i class="${k <= idx + 1 ? 'f' : ''}"></i>`).join('')}</span>` : ''}
        <b>${esc(l)}</b><small>${esc(s)}</small></button>`).join('')}</div>`;
  }
  app.innerHTML = `${top((S.step) / qsList.length)}
    <section class="y-screen">
      ${S.step > 0 ? '<button class="y-back" data-act="back">← Back</button>' : '<button class="y-back" data-act="restart">← Start</button>'}
      <div class="y-eyebrow">${S.step + 1} of ${qsList.length}</div>
      <h2 class="y-q">${esc(q.q)}</h2>
      ${q.sub ? `<p class="y-sub">${esc(q.sub)}</p>` : '<div style="height:14px"></div>'}
      ${body}
    </section>`;
}

function renderCrafting() {
  app.innerHTML = `${top(1)}
    <section class="y-screen y-craft"><div class="y-cup"><i></i></div><div class="y-eyebrow">Crafting your drinks</div><p class="y-sub">Balancing sweetness, strength and flavor…</p></section>`;
}

const pct = v => `<div><i style="width:${Math.max(4, v)}%"></i></div>`;
function tagsFor(r) {
  const v = r.main || r.vector;
  return Object.entries(FLAVOR_FAMILIES).map(([k, f]) => [f.label, v[f.dim] || 0]).filter(x => x[1] >= 0.4).sort((a, b) => b[1] - a[1]).slice(0, 3).map(x => x[0]);
}
function badge(r) {
  if (KIOSK) return '<span class="y-badge ready">Ready to make now</span>';
  return r.off_menu && r.off_menu.length ? '<span class="y-badge">Recipe concept</span>' : '<span class="y-badge ready">Can be made at the cart</span>';
}
const FINE = 'Everything is prepared on shared equipment, so we can’t guarantee any drink is free of allergens — please tell your barista about allergies.';

function renderResults() {
  const res = S.result;
  const cards = res.recommendations.map((r, i) => `
    <article class="y-card ${i === 0 ? 'best' : ''}">
      ${badge(r)}
      <div class="rank">${i === 0 ? 'Best match' : i === 1 ? 'Also great' : 'Something different'}</div>
      <h3>${esc(r.names[0])}</h3>
      <div class="kind">${esc(r.templateName)} · ${r.sizeOz} oz</div>
      ${tagsFor(r).length ? `<div class="y-tags">${tagsFor(r).map(t => `<span>${esc(t)}</span>`).join('')}</div>` : ''}
      <ul class="y-why">${r.reasons.map(x => `<li>${esc(x)}</li>`).join('')}</ul>
      <div class="y-meter"><span>Sweet</span>${pct(r.attributes.sweetness)}<span>Strength</span>${pct(r.attributes.intensity)}<span>Creamy</span>${pct(r.attributes.creaminess)}</div>
      <ul class="y-recipe">${r.lines.map(l => `<li>${esc(l.text)}</li>`).join('')}</ul>
      <button class="y-btn ${i === 0 ? '' : 'alt'}" data-choose="${i}">Choose this →</button>
    </article>`).join('');
  app.innerHTML = `${top(1)}
    <section class="y-screen">
      <div class="y-eyebrow">Made for you</div>
      <h2 class="y-q">Your three.</h2>
      <p class="y-sub">${KIOSK ? 'Each one can be made right now. Pick one to name it and tweak it.' : 'Pick one to name it, tweak it and keep the recipe.'}</p>
      ${res.notes.length ? `<div class="y-notes">${res.notes.map(esc).join('<br>')}</div>` : ''}
      <div class="y-cards">${cards}</div>
      <p class="y-fine">${FINE}${KIOSK ? '' : ' Recipe concepts may use ingredients we don’t carry yet — our baristas review favorites for future menus.'}</p>
      <div class="y-actions"><button class="y-btn alt" data-act="retake">↺ Change my answers</button></div>
    </section>`;
  window.scrollTo(0, 0);
}

function sweetLabel(st) { return ['Barely', 'A little', 'Balanced', 'Sweet', 'Dessert'][st - 1]; }

function renderCustomize() {
  const r = S.chosen;
  const t = templateById[r.template];
  const milks = (KIOSK ? MILKS.filter(m => onHand.includes(m)) : MILKS).filter(m => !milkBlocked(m, S.answers.avoid));
  const canSwap = !!(t.swap && templateById[t.swap] && templateById[t.swap].temp !== t.temp);
  app.innerHTML = `${top(1)}
    <section class="y-screen">
      <button class="y-back" data-act="results">← All three</button>
      <div class="y-two">
        <div>
          <div class="y-eyebrow">Name your drink</div>
          <input class="y-name" id="y-name" maxlength="40" value="${esc(S.name)}" aria-label="Drink name" autocomplete="off" />
          <div class="y-chips">${(r.names || []).map(n => `<button class="y-chip ${n === S.name ? 'on' : ''}" data-name="${esc(n)}">${esc(n)}</button>`).join('')}</div>

          <div class="y-label">Sweetness</div>
          <div class="y-tweak"><div class="y-step"><button data-sweet="-1" aria-label="Less sweet">−</button><span>${sweetLabel(S.profile.sweet_step)}</span><button data-sweet="1" aria-label="Sweeter">+</button></div></div>

          ${t.milk !== 'none' ? `<div class="y-label">Milk</div>
          <div class="y-chips">${[...milks, ...(t.milk === 'optional' ? ['none'] : [])].map(m => `<button class="y-chip ${(r.milk || 'none') === m ? 'on' : ''}" data-tmilk="${m}">${m === 'none' ? 'No milk' : esc(byId[m].name)}</button>`).join('')}</div>` : ''}

          ${canSwap ? `<div class="y-label">Temperature</div>
          <div class="y-chips"><button class="y-chip ${r.temp === 'iced' ? 'on' : ''}" data-ttemp="iced">Iced</button><button class="y-chip ${r.temp === 'hot' ? 'on' : ''}" data-ttemp="hot">Hot</button></div>` : ''}

          <div class="y-actions">
            <button class="y-btn" data-act="finish">${KIOSK ? 'Make it for me →' : 'Keep my drink →'}</button>
          </div>
        </div>
        <div>${drinkCard(r, S.name, false)}</div>
      </div>
    </section>`;
  const inp = document.getElementById('y-name');
  inp.addEventListener('input', () => { S.name = inp.value; const h = document.querySelector('.y-drink h2'); if (h) h.textContent = cleanName(inp.value) || r.names[0]; document.querySelectorAll('[data-name]').forEach(b => b.classList.toggle('on', b.dataset.name === inp.value)); });
}

function drinkCard(r, name, withCode) {
  return `<div class="y-drink">
      ${withCode ? `<div class="code">#${shortCode(r)}</div>` : ''}
      <div class="rank">${KIOSK ? 'Ready to make' : 'Your drink'}</div>
      <h2>${esc(cleanName(name) || r.names?.[0] || 'Your drink')}</h2>
      <div class="kind">${esc(r.templateName)} · ${r.sizeOz} oz</div>
      <ul class="y-recipe">${r.lines.map(l => `<li>${esc(l.text)}</li>`).join('')}</ul>
      <img class="brand" src="${LOGO}" alt="">
    </div>`;
}

function shareUrl() {
  return `${location.origin}${location.pathname}#d=${encodeRecipe(S.chosen, cleanName(S.name))}`;
}
function qrMarkup(text) {
  try {
    const q = window.qrcode(0, 'M'); q.addData(text); q.make();
    return q.createImgTag(6, 8, 'QR code for your recipe');
  } catch (e) { return ''; }
}
function shortCode(r) { let h = 0; for (const c of (r.key + S.name)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return (h % 9000 + 1000).toString(); }

let finalTimer;
function renderFinal() {
  const r = S.chosen;
  const url = shareUrl();
  if (KIOSK) {
    app.innerHTML = `${top(null)}
      <section class="y-screen">
        <div class="y-eyebrow">Show this to your barista</div>
        <div class="y-two">
          <div>${drinkCard(r, S.name, true)}
            <details class="y-barista"><summary>For the barista — method</summary><ol class="y-method">${r.method.map(m => `<li>${esc(m)}</li>`).join('')}</ol></details>
          </div>
          <div>
            <div class="y-qr">${qrMarkup(url)}<p><b>Keep your recipe.</b><br>Scan with your phone camera to save it and order it again.</p></div>
            <p class="y-fine">${FINE}</p>
            <div class="y-actions"><button class="y-btn" data-act="restart">Done — next guest</button></div>
            <div class="y-count" id="y-count"></div>
          </div>
        </div>
      </section>`;
    let left = FINAL_RESET_S;
    clearInterval(finalTimer);
    finalTimer = setInterval(() => {
      left--; const el = document.getElementById('y-count');
      if (el) el.textContent = `Starting over in ${left}s`;
      if (left <= 0) { clearInterval(finalTimer); restart(); }
    }, 1000);
    return;
  }
  app.innerHTML = `${top(null)}
    <section class="y-screen">
      <div class="y-eyebrow">It's yours</div>
      <div class="y-two">
        <div>${drinkCard(r, S.name, false)}</div>
        <div>
          <h2 class="y-q" style="font-size:clamp(26px,4vw,36px)">Keep it, share it, sip it.</h2>
          <p class="y-sub">Save the link (or scan the code) to pull this recipe up anytime — show it at the cart and we’ll make it for you.</p>
          <div class="y-actions" style="margin-top:6px">
            <button class="y-btn" data-act="share">Save / share link</button>
            <a class="y-btn alt" href="order.html">Order ahead</a>
          </div>
          <div class="y-qr" style="margin-top:18px">${qrMarkup(url)}<p>Scan to open on your phone</p></div>
          <div class="y-actions"><a class="y-link" href="/#contact">Planning an event? Ask about a custom menu →</a></div>
          <p class="y-fine">${FINE} Some recipe concepts use ingredients we don’t stock yet — we review favorites for future menus.</p>
          <div class="y-actions"><button class="y-btn alt" data-act="restart">↺ Make another</button></div>
        </div>
      </div>
    </section>`;
  window.scrollTo(0, 0);
}

function renderShared(decoded) {
  const r = decoded.recipe;
  app.innerHTML = `${top(null)}
    <section class="y-screen">
      <div class="y-eyebrow">A Distinct. Yours recipe</div>
      <div class="y-two">
        <div>${drinkCard({ ...r, names: [decoded.name || r.templateName] }, decoded.name, false)}</div>
        <div>
          <h2 class="y-q" style="font-size:clamp(26px,4vw,36px)">Bring this to the cart.</h2>
          <p class="y-sub">Show this card to your barista and we’ll make it for you, or order ahead online.</p>
          <div class="y-actions"><a class="y-btn" href="order.html">Order ahead</a><button class="y-btn alt" data-act="start-fresh">Find your own →</button></div>
          <details class="y-barista"><summary>For the barista — method</summary><ol class="y-method">${r.method.map(m => `<li>${esc(m)}</li>`).join('')}</ol></details>
          <p class="y-fine">${FINE}</p>
        </div>
      </div>
    </section>`;
}

// ───────────────────────── flow ─────────────────────────
const BLOCK = /\b(fuck|shit|bitch|cunt|nigg|fag|slut|whore|nazi|rape)/i;
function cleanName(n) { n = String(n || '').replace(/\s+/g, ' ').trim().slice(0, 40); return BLOCK.test(n) ? '' : n; }

function render() {
  clearInterval(finalTimer);
  if (S.step < 0) return renderIntro();
  if (S.step < activeQs().length) return renderQuestion();
  if (S.step === 100) return renderResults();
  if (S.step === 101) return renderCustomize();
  if (S.step === 102) return renderFinal();
}

function restart() { fresh(); if (location.hash) history.replaceState(null, '', location.pathname + location.search); render(); }

function next() {
  S.step++;
  if (S.step >= activeQs().length) return compute();
  render();
}

function compute() {
  S.profile = profileFromAnswers(S.answers);
  renderCrafting();
  const t0 = performance.now();
  S.result = generateRecommendations(S.profile, { mode: KIOSK ? 'kiosk' : 'online', onHand });
  const wait = Math.max(0, 900 - (performance.now() - t0));
  logResults();
  setTimeout(() => { S.step = 100; render(); }, wait);
}

function choose(i) {
  S.chosen = S.result.recommendations[i];
  S.name = S.chosen.names[0];
  S.step = 101; render();
  window.scrollTo(0, 0);
}

function tweak(changes) {
  const out = rebuild(S.chosen, changes, S.profile, { mode: KIOSK ? 'kiosk' : 'online', onHand });
  if (out.error) return toast(out.error);
  S.chosen = out.recipe; S.profile = out.profile; S.tweaks++;
  const keep = document.getElementById('y-name')?.value;
  render();
  if (keep != null) { const inp = document.getElementById('y-name'); inp.value = keep; }
}

async function finish() {
  S.name = cleanName(document.getElementById('y-name')?.value) || S.chosen.names[0];
  S.step = 102; render();
  logChoice();
}

async function share() {
  const url = shareUrl();
  const title = `${cleanName(S.name)} — my Distinct. Yours drink`;
  try {
    if (navigator.share) { await navigator.share({ title, text: title, url }); return; }
  } catch (e) { if (e && e.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(url); toast('Link copied — save it to pull up your recipe anytime.'); }
  catch (e) { prompt('Copy your recipe link:', url); }
}

// ───────────────────────── logging (menu inspiration + future Flavor ID) ─────────────────────────
const compact = r => ({ key: r.key, template: r.template, temp: r.temp, sizeOz: r.sizeOz, milk: r.milk, milkOz: r.milkOz, flavors: r.flavors, foam: r.foam, topping: r.topping, shots: r.shots, scoops: r.scoops, baseOz: r.baseOz, score: r.score, breakdown: r.breakdown, vector: r.vector, off_menu: r.off_menu, name: r.names?.[0] });
async function post(body) {
  try {
    const res = await fetch('/.netlify/functions/yours-log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive: true });
    return res.ok ? res.json() : null;
  } catch (e) { return null; }
}
async function logResults() {
  const out = await post({
    action: 'create', mode: KIOSK ? 'kiosk' : 'online', event_id: EVENT_ID, engine_version: ENGINE_VERSION, catalog_version: CATALOG_VERSION,
    inventory_source: KIOSK ? inventorySource : null, answers: S.answers, profile: S.profile, notes: S.result.notes,
    recommendations: S.result.recommendations.map(compact),
  });
  if (out && out.id) S.log = out;
}
async function logChoice() {
  if (!S.log) await new Promise(r => setTimeout(r, 1200));
  if (!S.log) return;
  post({ action: 'choose', id: S.log.id, token: S.log.token, name: cleanName(S.name), tweaks: S.tweaks, chosen: compact(S.chosen) });
}

// ───────────────────────── kiosk: inventory + idle reset ─────────────────────────
async function loadInventory() {
  try {
    const res = await fetch(`${SB}/rest/v1/yours_inventory?select=ingredient_id,on_hand`, { headers: { apikey: SB_KEY, Authorization: `Bearer ${SB_KEY}` } });
    if (!res.ok) throw new Error(res.status);
    const rows = await res.json();
    if (rows.length) { onHand = rows.filter(r => r.on_hand).map(r => r.ingredient_id).filter(id => byId[id]); inventorySource = 'admin'; }
  } catch (e) { console.warn('[yours] using default on-hand list', e); }
}

let idleT, idleTick;
function bumpIdle() {
  if (!KIOSK) return;
  clearTimeout(idleT); clearInterval(idleTick);
  document.querySelector('.y-idle')?.remove();
  if (S.step < 0 || S.step === 102) return;
  idleT = setTimeout(() => {
    let left = IDLE_GRACE;
    const el = document.createElement('div');
    el.className = 'y-idle';
    el.innerHTML = `<div><h3>Still there?</h3><p>Tap to keep going — otherwise we'll start over for the next guest.</p><button class="y-btn" data-act="stay">I'm here</button><div class="y-count">Starting over in <span>${left}</span>s</div></div>`;
    document.body.appendChild(el);
    idleTick = setInterval(() => { left--; const s = el.querySelector('span'); if (s) s.textContent = left; if (left <= 0) { clearInterval(idleTick); el.remove(); restart(); } }, 1000);
  }, IDLE_MS);
}
async function keepAwake() {
  try { if ('wakeLock' in navigator) await navigator.wakeLock.request('screen'); } catch (e) { /* not supported */ }
}

// ───────────────────────── events ─────────────────────────
document.addEventListener('click', e => {
  const b = e.target.closest('button, [data-act]');
  if (!b) return;
  const d = b.dataset;
  if (d.act === 'start' || d.act === 'start-fresh') {
    if (d.act === 'start-fresh') history.replaceState(null, '', location.pathname + location.search);
    if (KIOSK && document.documentElement.requestFullscreen && !document.fullscreenElement) document.documentElement.requestFullscreen().catch(() => {});
    S.step = 0; render(); bumpIdle(); return;
  }
  if (d.act === 'restart' || d.act === 'home') { e.preventDefault(); restart(); return; }
  if (d.act === 'back') { S.step = Math.max(0, S.step - 1); render(); return; }
  if (d.act === 'next') { next(); return; }
  if (d.act === 'retake') { S.step = 0; render(); return; }
  if (d.act === 'results') { S.step = 100; render(); return; }
  if (d.act === 'finish') { finish(); return; }
  if (d.act === 'share') { share(); return; }
  if (d.act === 'stay') { bumpIdle(); return; }

  const q = activeQs()[S.step];
  if (d.pick !== undefined && q) {
    const v = q.scale || q.key === 'adventure' ? Number(d.pick) : d.pick;
    S.answers[q.key] = v;
    if (q.key === 'base' && v === 'matcha') delete S.answers.strength;
    if (q.key === 'base' && v === 'cold_brew' && S.answers.temp === 'hot') toast('Cold brew is served iced — we’ll match it with hot espresso.');
    b.parentElement.querySelectorAll('.y-opt').forEach(x => x.classList.toggle('on', x === b));
    setTimeout(next, 170);
    return;
  }
  if (d.multi !== undefined) {
    const f = S.answers.flavors, i = f.indexOf(d.multi);
    if (i >= 0) f.splice(i, 1);
    else { if (f.length >= 3) { toast('Up to three — tap one to swap it out.'); return; } f.push(d.multi); }
    render(); return;
  }
  if (d.milk !== undefined) { S.answers.milk = d.milk; render(); return; }
  if (d.avoid !== undefined) {
    const av = S.answers.avoid, i = av.indexOf(d.avoid); i >= 0 ? av.splice(i, 1) : av.push(d.avoid);
    if (S.answers.milk && milkBlocked(S.answers.milk, av)) { toast(`${byId[S.answers.milk].name} doesn’t fit that — pick another milk.`); S.answers.milk = undefined; }
    render(); return;
  }
  if (d.choose !== undefined) { choose(Number(d.choose)); return; }
  if (d.name !== undefined) { S.name = d.name; const inp = document.getElementById('y-name'); if (inp) { inp.value = d.name; inp.dispatchEvent(new Event('input')); } return; }
  if (d.sweet !== undefined) { const st = S.profile.sweet_step + Number(d.sweet); if (st < 1 || st > 5) return toast(st < 1 ? 'That’s as light as it goes.' : 'That’s our sweetest.'); tweak({ sweetStep: st }); return; }
  if (d.tmilk !== undefined) { if ((S.chosen.milk || 'none') !== d.tmilk) tweak({ milk: d.tmilk }); return; }
  if (d.ttemp !== undefined) { if (S.chosen.temp !== d.ttemp) tweak({ temp: d.ttemp }); return; }
});
document.addEventListener('keydown', e => {
  if (e.key === 'Enter' && e.target.matches('.y-attract')) { S.step = 0; render(); }
  if (e.key === 'Enter' && e.target.id === 'y-name') { e.preventDefault(); finish(); }
});
['pointerdown', 'keydown'].forEach(ev => document.addEventListener(ev, bumpIdle, { passive: true }));
if (KIOSK) document.addEventListener('contextmenu', e => e.preventDefault());

// ───────────────────────── boot ─────────────────────────
(async function boot() {
  const shared = location.hash.startsWith('#d=') ? decodeRecipe(location.hash.slice(3)) : null;
  if (shared) { renderShared(shared); return; }
  if (KIOSK) { keepAwake(); document.addEventListener('visibilitychange', () => { if (!document.hidden) keepAwake(); }); }
  render();
  if (KIOSK) await loadInventory();
})();
window.__yours = { get state() { return S; }, get onHand() { return onHand; } };
