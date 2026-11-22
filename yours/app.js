// yours/app.js — Distinct. Yours: adaptive survey → taste identity → signature drink → make it yours.
// Online:  yours.html                 (expansive ingredient bank, results logged as menu inspiration)
// Kiosk:   yours.html?kiosk=1[&event=<event id>]   (only ON-HAND ingredients, big targets, auto-reset)
// Shared:  yours.html#d=<code>        (someone's saved drink card)
import { profileFromAnswers, generateRecommendations, rebuild, encodeRecipe, decodeRecipe, explain, ENGINE_VERSION } from './engine.js';
import { byId, INGREDIENTS, FLAVOR_FAMILIES, AVOIDS, AVOID_TAGS, CAFFEINE, SKIP_SPECIFIC, DEFAULT_ON_HAND, CATALOG_VERSION, templateById } from './catalog.js';

const SB = 'https://qjsitqvfimwiuoojsoge.supabase.co';
const SB_KEY = 'sb_publishable_edpOH0H5-T6E1A5NOjOcnw_ikl5TzTv';
const LOGO = 'scene-engine/assets/logo.png';
const qs = new URLSearchParams(location.search);
const KIOSK = qs.get('kiosk') === '1';
const EVENT_ID = qs.get('event') || null;
const IDLE_MS = 60000, IDLE_GRACE = 12, FINAL_RESET_S = 50;

const app = document.getElementById('app');
if (KIOSK) document.body.classList.add('kiosk');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// ───────────────────────── state ─────────────────────────
let S;
function fresh() {
  S = {
    step: -1, answers: { flavors: [], skip: [], avoid: [], caffeine: 'regular' }, skipOpen: false,
    profile: null, result: null, chosen: null, name: '', tweaks: 0, log: null, ai: null,
    originals: { opt_in: false, display: 'anonymous', nickname: '' },
  };
}
fresh();
let onHand = DEFAULT_ON_HAND.slice(), inventorySource = 'default';
const has = id => !KIOSK || onHand.includes(id);

// ───────────────────────── questions (adaptive) ─────────────────────────
const MILKS = ['whole_milk', 'oat_milk', 'almond_milk', 'two_percent', 'soy_milk', 'coconut_milk'];
const FLAVOR_HINT = { chocolate: 'Rich, cocoa', caramel: 'Buttery, toasty', vanilla: 'Soft, sweet', nutty: 'Hazelnut, pistachio', floral: 'Lavender, rose', fruity: 'Berries, mango', spiced: 'Cinnamon, cardamom', citrus: 'Bright orange' };
const milkBlocked = (m, avoid) => m !== 'none' && m !== 'any' && (byId[m].allergens || []).some(t => avoid.some(a => (AVOID_TAGS[a] || []).includes(t)));
const milkOptions = a => {
  const list = MILKS.filter(has).map(m => [m, byId[m].name, '']);
  if (a.base !== 'matcha') list.push(['none', 'No milk', 'Nothing added']);       // matcha drinks need milk
  list.push(['any', 'No preference', 'Pick for me']);
  return list;
};
const foamPossible = a => a.temp !== 'hot' && INGREDIENTS.some(i => i.role === 'foam' && has(i.id));
function textureOptions(a) {
  const hot = a.temp === 'hot';
  if (a.milk === 'none') {
    // without milk, only offer what we can really deliver
    const o = [['light', 'Light & clean', 'Bright and refreshing']];
    if (foamPossible(a)) o.push(['foam', 'Cold foam on top', 'A creamy cap on a black drink']);
    return o;
  }
  const o = [['light', 'Light & clean', 'Just a little milk'], ['creamy', 'Silky & creamy', 'Smooth with milk']];
  if (hot) o.push(['foam', 'Foamy', 'A deep, cappuccino-style cap']);
  else if (foamPossible(a)) o.push(['foam', 'Foam on top', a.temp === 'iced' ? 'Cold foam, sipped through' : 'Cold foam or a foamy cap']);
  return o;
}

const QUESTIONS = [
  { key: 'temp', q: () => 'Iced or hot?', opts: () => [['iced', 'Iced', 'Cold and refreshing'], ['hot', 'Hot', 'Warm and cozy'], ['either', 'Either is fine', "We'll pick"]] },
  { key: 'base', q: () => 'Pick your base', opts: a => [
    ['espresso', 'Espresso', 'Bold and classic'],
    ...(has('matcha') ? [['matcha', 'Matcha', 'Earthy, vibrant green tea']] : []),
    ...(has('cold_brew') && a.temp !== 'hot' ? [['cold_brew', 'Cold brew', 'Smooth, slow-steeped']] : []),
    ['any', 'Surprise me', 'Open to anything'],
  ] },
  { key: 'sweetness', q: () => 'How sweet?', scale: true, opts: () => [[1, 'Barely', 'A whisper'], [2, 'A little', 'Lightly sweet'], [3, 'Balanced', 'Just right'], [4, 'Sweet', 'Treat yourself'], [5, 'Dessert', 'All in']] },
  { key: 'strength', scale: true,
    q: a => a.base === 'matcha' ? 'How pronounced should your matcha taste?' : 'How bold do you like your coffee?',
    sub: a => a.base === 'matcha' ? null : 'Flavor intensity — not caffeine. You’ll pick caffeine later.',
    opts: a => a.base === 'matcha'
      ? [[1, 'Delicate', 'A gentle whisper'], [2, 'Soft', 'Mellow and creamy'], [3, 'Balanced', 'Matcha and flavor in harmony'], [4, 'Pronounced', 'Clearly matcha'], [5, 'Deep', 'Rich, grassy, vivid']]
      : [[1, 'Subtle', 'Just a hint of coffee'], [2, 'Mild', 'Smooth and easygoing'], [3, 'Balanced', 'Coffee and flavors in harmony'], [4, 'Strong', 'Espresso-forward'], [5, 'Intense', 'Rich, pronounced coffee']] },
  { key: 'flavors', q: () => 'Flavors you love', sub: () => 'Pick up to three.', multi: 3 },
  { key: 'milk', q: a => a.base === 'matcha' ? 'Which milk for your matcha?' : 'Milk?', opts: milkOptions },
  { key: 'texture', q: () => 'Texture?', opts: textureOptions, skip: a => textureOptions(a).length < 2 },
  { key: 'safety', q: () => 'Allergies & caffeine', sub: () => 'We’ll keep anything you mark out of your drink.' },
  { key: 'adventure', q: () => 'How adventurous?', opts: () => [[1, 'Keep it classic', 'Familiar favorites'], [2, 'A little twist', 'Something new, not wild'], [3, 'Surprise me', 'Take me somewhere new']] },
];
const activeQs = () => QUESTIONS.filter(q => !(q.skip && q.skip(S.answers)));

/** Contradictions we ask the guest to resolve (never silently "fix"). */
function conflicts(a) {
  const out = [];
  if (a.milk && milkBlocked(a.milk, a.avoid)) {
    const offending = a.avoid.find(x => (AVOID_TAGS[x] || []).some(t => byId[a.milk].allergens.includes(t)));
    out.push({ kind: 'milk', text: `${byId[a.milk].name} contains ${AVOIDS[offending].label.toLowerCase()}. Which milk instead?`,
      fixes: [...milkOptions(a).filter(([m]) => m !== 'any' && !milkBlocked(m, a.avoid)).map(([m, l]) => ({ label: l, set: { milk: m } })), { label: 'Pick for me', set: { milk: 'any' } }] });
  }
  if (a.caffeine === 'free' && (a.base === 'matcha' || a.base === 'cold_brew')) {
    const nm = a.base === 'matcha' ? 'Matcha' : 'Cold brew';
    out.push({ kind: 'caffeine', text: `${nm} naturally contains caffeine.`,
      fixes: [{ label: `Keep ${nm.toLowerCase()}, go lighter`, set: { caffeine: 'reduced' } }, ...(has('decaf_espresso') ? [{ label: 'Switch to decaf espresso', set: { base: 'espresso' } }] : [])] });
  }
  return out;
}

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
  clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('show'), 2800);
}
const opt = (attr, v, l, s, on, extra = '') => `<button class="y-opt ${on ? 'on' : ''}" ${attr}="${esc(v)}" ${extra}><b>${esc(l)}</b>${s ? `<small>${esc(s)}</small>` : ''}</button>`;
const chip = (attr, v, l, on, disabled) => `<button class="y-chip ${on ? 'on' : ''} ${disabled ? 'off' : ''}" ${attr}="${esc(v)}" aria-pressed="${!!on}" ${disabled ? 'aria-disabled="true"' : ''}>${esc(l)}</button>`;

// ───────────────────────── screens: intro + questions ─────────────────────────
function renderIntro() {
  if (KIOSK) {
    app.innerHTML = `<div class="y-attract" data-act="start" role="button" tabindex="0" aria-label="Start">
        <img src="${LOGO}" alt="">
        <h1>Find your<br>signature drink.</h1>
        <p>Tap to start · under a minute</p>
        <div class="pulse"></div>
      </div>`;
    return;
  }
  app.innerHTML = `${top(null)}
    <section class="y-screen y-intro">
      <div class="y-eyebrow">Distinct. Yours</div>
      <h1 class="y-q">A drink that's<br>yours.</h1>
      <p class="y-sub">A few quick taps — how bold, how sweet, the flavors you love — and we'll read your taste and craft a signature drink made only for you. Name it, tweak it, keep it.</p>
      <div class="y-steps"><span>Under a minute</span><span>No sign-up</span><span>Bring it to the cart</span></div>
      <div class="y-actions"><button class="y-btn" data-act="start">Find my drink →</button></div>
    </section>`;
}

function renderQuestion() {
  const list = activeQs();
  const q = list[S.step];
  const a = S.answers;
  let body = '';
  if (q.key === 'flavors') {
    const skipFam = Object.keys(FLAVOR_FAMILIES);
    body = `<div class="y-opts">${Object.entries(FLAVOR_FAMILIES).map(([k, v]) => opt('data-multi', k, v.label, FLAVOR_HINT[k], a.flavors.includes(k), `aria-pressed="${a.flavors.includes(k)}"`)).join('')}</div>
      <details class="y-skip" ${S.skipOpen || a.skip.length ? 'open' : ''}>
        <summary>Any flavors you’d rather skip? <span>${a.skip.length ? a.skip.length + ' selected' : 'Optional'}</span></summary>
        <div class="y-chips">${skipFam.map(k => chip('data-skip', k, FLAVOR_FAMILIES[k].label, a.skip.includes(k), a.flavors.includes(k))).join('')}</div>
        <div class="y-chips" style="margin-top:6px">${Object.entries(SKIP_SPECIFIC).map(([k, v]) => chip('data-skip', k, v.label, a.skip.includes(k))).join('')}</div>
      </details>
      <div class="y-actions"><button class="y-btn" data-act="next">${a.flavors.length ? 'Continue →' : 'No preference →'}</button></div>`;
  } else if (q.key === 'safety') {
    const conf = conflicts(a);
    const decafOk = has('decaf_espresso');
    body = `<div class="y-label" style="margin-top:6px">Allergies or ingredients to avoid</div>
      <div class="y-chips">${Object.entries(AVOIDS).map(([k, v]) => chip('data-avoid', k, v.label, a.avoid.includes(k))).join('')}</div>
      <div class="y-label">Caffeine</div>
      <div class="y-opts y-opts-3">${Object.entries(CAFFEINE).map(([k, v]) => opt('data-caf', k, v.label, k === 'free' && !decafOk ? 'No decaf today — we’ll go lighter' : v.sub, a.caffeine === k)).join('')}</div>
      ${conf.map(c => `<div class="y-conflict" role="alert"><b>${esc(c.text)}</b><div class="y-chips">${c.fixes.map((f, i) => `<button class="y-chip" data-fix="${c.kind}:${i}">${esc(f.label)}</button>`).join('')}</div></div>`).join('')}
      <div class="y-actions"><button class="y-btn" data-act="next" ${conf.length ? 'disabled' : ''}>${a.avoid.length || a.caffeine !== 'regular' ? 'Continue →' : 'Nothing to avoid →'}</button></div>
      <p class="y-fine">Marking an allergy keeps those ingredients out of your recipe. Everything is made on shared equipment, so please also tell your barista.</p>`;
  } else {
    const cur = a[q.key];
    const opts = q.opts(a);
    body = `<div class="y-opts ${q.scale ? 'y-scale cols-5' : opts.length === 3 ? 'y-opts-3' : ''}">${opts.map(([v, l, s], idx) => `<button class="y-opt ${cur === v ? 'on' : ''}" data-pick="${esc(v)}">
        ${q.scale ? `<span class="bar" aria-hidden="true">${[1, 2, 3, 4, 5].map(k => `<i class="${k <= idx + 1 ? 'f' : ''}"></i>`).join('')}</span>` : ''}
        <b>${esc(l)}</b>${s ? `<small>${esc(s)}</small>` : ''}</button>`).join('')}</div>`;
  }
  const sub = q.sub && q.sub(a);
  app.innerHTML = `${top(S.step / list.length)}
    <section class="y-screen" data-q="${q.key}">
      ${S.step > 0 ? '<button class="y-back" data-act="back">← Back</button>' : '<button class="y-back" data-act="restart">← Start</button>'}
      <div class="y-eyebrow">${S.step + 1} of ${list.length}</div>
      <h2 class="y-q">${esc(q.q(a))}</h2>
      ${sub ? `<p class="y-sub">${esc(sub)}</p>` : '<div style="height:14px"></div>'}
      ${body}
    </section>`;
}

function renderCrafting() {
  app.innerHTML = `${top(1)}
    <section class="y-screen y-craft"><div class="y-cup"><i></i></div><div class="y-eyebrow">Reading your taste</div><p class="y-sub" id="y-craft-line">Balancing boldness, sweetness and flavor…</p></section>`;
}

// ───────────────────────── stage 1: taste identity ─────────────────────────
function renderIdentity() {
  const id = S.ai?.identity ? { ...S.result.identity, ...S.ai.identity } : S.result.identity;
  app.innerHTML = `${top(1)}
    <section class="y-screen y-reveal">
      <div class="y-identity">
        <div class="y-eyebrow light">Your taste identity</div>
        <h1 class="y-arch">${esc(id.title)}</h1>
        <div class="y-tagline">${esc(id.tag)}</div>
        <p class="y-idline">${esc(id.line)}</p>
        <div class="y-traits">${id.traits.map(([l, v], i) => `<div><span>${esc(l)}</span><div class="t"><i style="--w:${Math.max(6, v)}%;--d:${0.5 + i * 0.12}s"></i></div></div>`).join('')}</div>
        ${id.notes.length ? `<div class="y-notes-row">${id.notes.map(n => `<span>${esc(n)}</span>`).join('')}</div>` : ''}
      </div>
      <div class="y-actions y-reveal-cta"><button class="y-btn big" data-act="signature">Reveal my signature drink →</button></div>
    </section>`;
  window.scrollTo(0, 0);
}

// ───────────────────────── stage 2: signature creation ─────────────────────────
const AXES = ['roasted', 'chocolate', 'caramel', 'vanilla', 'nutty', 'floral', 'fruity', 'spiced'];
const AXIS_LABEL = { roasted: 'Roasted', earthy: 'Earthy', chocolate: 'Chocolate', caramel: 'Caramel', vanilla: 'Vanilla', nutty: 'Nutty', floral: 'Floral', fruity: 'Fruity', spiced: 'Spice' };
function radar(r, size = 220) {
  const axes = r.base === 'matcha' ? ['earthy', ...AXES.slice(1)] : AXES;
  const val = d => clamp01(d === 'roasted' || d === 'earthy' ? (r.vector[d] || 0) * 0.85 : Math.max((r.main || {})[d] || 0, r.vector[d] || 0) * 0.92);
  const c = size / 2, R = size / 2 - 34;
  const pt = (i, v) => { const a = -Math.PI / 2 + i * 2 * Math.PI / axes.length; return [c + Math.cos(a) * R * v, c + Math.sin(a) * R * v]; };
  const ring = k => axes.map((_, i) => pt(i, k).join(',')).join(' ');
  const shape = axes.map((d, i) => pt(i, Math.max(0.06, val(d))).join(',')).join(' ');
  return `<svg class="y-radar" viewBox="0 0 ${size} ${size}" role="img" aria-label="Flavor profile">
    ${[0.33, 0.66, 1].map(k => `<polygon points="${ring(k)}" fill="none" stroke="currentColor" stroke-opacity=".14"/>`).join('')}
    ${axes.map((_, i) => { const [x, y] = pt(i, 1); return `<line x1="${c}" y1="${c}" x2="${x}" y2="${y}" stroke="currentColor" stroke-opacity=".1"/>`; }).join('')}
    <polygon class="shape" points="${shape}" fill="currentColor" fill-opacity=".16" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round"/>
    ${axes.map((d, i) => { const [x, y] = pt(i, 1.24); return `<text x="${x}" y="${y}" text-anchor="middle" dominant-baseline="middle" class="${val(d) >= 0.4 ? 'hi' : ''}">${AXIS_LABEL[d]}</text>`; }).join('')}
  </svg>`;
}
const clamp01 = v => Math.max(0, Math.min(1, v));
function tagsFor(r) {
  const v = r.main || r.vector;
  return Object.entries(FLAVOR_FAMILIES).map(([, f]) => [f.label, v[f.dim] || 0]).filter(x => x[1] >= 0.4).sort((a, b) => b[1] - a[1]).slice(0, 3).map(x => x[0]);
}
function badge(r) {
  if (KIOSK) return '<span class="y-badge ready">Ready to make now</span>';
  return r.off_menu && r.off_menu.length ? '<span class="y-badge">Recipe concept</span>' : '<span class="y-badge ready">Can be made at the cart</span>';
}
const FINE = 'Everything is prepared on shared equipment, so we can’t guarantee any drink is free of allergens — please tell your barista about allergies.';
const nameOf = (r, i) => (S.ai?.drinks?.[i]?.names?.[0]) || r.names[0];
const whyOf = (r, i) => (S.ai?.drinks?.[i]?.why) || r.why;

function renderSignature() {
  const res = S.result, [sig, ...rest] = res.recommendations;
  app.innerHTML = `${top(1)}
    <section class="y-screen y-reveal">
      <button class="y-back" data-act="identity">← My taste identity</button>
      <div class="y-eyebrow">Your signature creation</div>
      ${res.notes.length ? `<div class="y-notes">${res.notes.map(esc).join('<br>')}</div>` : ''}
      <article class="y-sig">
        <div class="y-sig-main">
          ${badge(sig)}
          <h2 class="y-sig-name">${esc(nameOf(sig, 0))}</h2>
          <div class="kind">${esc(sig.templateName)} · ${sig.sizeOz} oz${sig.decaf ? ' · decaf' : ''}</div>
          <p class="y-whyline">${esc(whyOf(sig, 0))}</p>
          ${tagsFor(sig).length ? `<div class="y-tags">${tagsFor(sig).map(t => `<span>${esc(t)}</span>`).join('')}</div>` : ''}
          <ul class="y-recipe">${sig.lines.map(l => `<li>${esc(l.text)}</li>`).join('')}</ul>
          <div class="y-actions"><button class="y-btn big" data-choose="0">Make it mine →</button></div>
        </div>
        <div class="y-sig-side">
          <div class="y-eyebrow" style="text-align:center;margin:0">Flavor profile</div>
          ${radar(sig)}
        </div>
      </article>
      ${rest.length ? `<div class="y-eyebrow" style="margin-top:30px">Or try one of these</div>
      <div class="y-cards y-cards-2">${rest.map((r, k) => `
        <article class="y-card">
          ${badge(r)}
          <h3>${esc(nameOf(r, k + 1))}</h3>
          <div class="kind">${esc(r.templateName)} · ${r.sizeOz} oz${r.decaf ? ' · decaf' : ''}</div>
          <p class="y-whyline small">${esc(whyOf(r, k + 1))}</p>
          <ul class="y-recipe">${r.lines.map(l => `<li>${esc(l.text)}</li>`).join('')}</ul>
          <button class="y-btn alt" data-choose="${k + 1}">Choose this →</button>
        </article>`).join('')}</div>` : ''}
      <p class="y-fine">${FINE}${KIOSK ? '' : ' Recipe concepts may use ingredients we don’t carry yet — our baristas review favorites for future menus.'}</p>
      <div class="y-actions"><button class="y-btn alt" data-act="retake">↺ Change my answers</button></div>
    </section>`;
  window.scrollTo(0, 0);
}

// ───────────────────────── stage 3: make it yours ─────────────────────────
function sweetLabel(st) { return ['Barely', 'A little', 'Balanced', 'Sweet', 'Dessert'][st - 1]; }
function renderCustomize() {
  const r = S.chosen;
  const t = templateById[r.template];
  const milks = MILKS.filter(has).filter(m => !milkBlocked(m, S.answers.avoid));
  const canSwap = !!(t.swap && templateById[t.swap] && templateById[t.swap].temp !== t.temp);
  const o = S.originals;
  app.innerHTML = `${top(1)}
    <section class="y-screen">
      <button class="y-back" data-act="signature">← Back to my drinks</button>
      <div class="y-eyebrow">Make it yours</div>
      <div class="y-two">
        <div>
          <label class="y-label" for="y-name" style="margin-top:4px;display:block">Name your creation</label>
          <input class="y-name" id="y-name" maxlength="40" value="${esc(S.name)}" autocomplete="off" />
          <div class="y-chips">${(r.names || []).map(n => `<button class="y-chip ${n === S.name ? 'on' : ''}" data-name="${esc(n)}">${esc(n)}</button>`).join('')}</div>

          <div class="y-label">Sweetness</div>
          <div class="y-tweak"><div class="y-step"><button data-sweet="-1" aria-label="Less sweet">−</button><span>${sweetLabel(S.profile.sweet_step)}</span><button data-sweet="1" aria-label="Sweeter">+</button></div></div>

          ${t.milk !== 'none' ? `<div class="y-label">Milk</div>
          <div class="y-chips">${[...milks, ...(t.milk === 'optional' ? ['none'] : [])].map(m => `<button class="y-chip ${(r.milk || 'none') === m ? 'on' : ''}" data-tmilk="${m}">${m === 'none' ? 'No milk' : esc(byId[m].name)}</button>`).join('')}</div>` : ''}

          ${canSwap ? `<div class="y-label">Temperature</div>
          <div class="y-chips"><button class="y-chip ${r.temp === 'iced' ? 'on' : ''}" data-ttemp="iced">Iced</button><button class="y-chip ${r.temp === 'hot' ? 'on' : ''}" data-ttemp="hot">Hot</button></div>` : ''}

          <div class="y-originals ${o.opt_in ? 'on' : ''}">
            <label class="y-check"><input type="checkbox" id="y-orig" ${o.opt_in ? 'checked' : ''}> <span><b>Nominate it for Distinct. Originals</b><small>Our favorite guest creations become featured specials at the cart.</small></span></label>
            ${o.opt_in ? `<div class="y-orig-body">
              <div class="y-chips"><button class="y-chip ${o.display === 'anonymous' ? 'on' : ''}" data-odisp="anonymous">Feature anonymously</button><button class="y-chip ${o.display === 'nickname' ? 'on' : ''}" data-odisp="nickname">Use a nickname</button></div>
              ${o.display === 'nickname' ? `<input class="y-input" id="y-nick" maxlength="24" placeholder="Nickname (e.g. Danny from Miami)" value="${esc(o.nickname)}">` : ''}
              <p class="y-fine" style="margin-top:8px">If our baristas pick it, we may feature this recipe with its name${o.display === 'nickname' ? ' and your nickname' : ''}. Nothing else about you is shared, and you can ask us to remove it anytime.</p>
            </div>` : ''}
          </div>

          <div class="y-actions"><button class="y-btn big" data-act="finish">${KIOSK ? 'Make it for me →' : 'Keep my drink →'}</button></div>
        </div>
        <div>${drinkCard(r, S.name, false)}<p class="y-whyline small" style="margin-top:14px">${esc(r.why)}</p></div>
      </div>
    </section>`;
  const inp = document.getElementById('y-name');
  inp.addEventListener('input', () => { S.name = inp.value; const h = document.querySelector('.y-drink h2'); if (h) h.textContent = cleanName(inp.value) || r.names[0]; document.querySelectorAll('[data-name]').forEach(b => b.classList.toggle('on', b.dataset.name === inp.value)); });
  document.getElementById('y-orig').addEventListener('change', e => { S.originals.opt_in = e.target.checked; keepName(renderCustomize); });
  const nick = document.getElementById('y-nick');
  if (nick) nick.addEventListener('input', () => { S.originals.nickname = nick.value; });
}
function keepName(fn) { const v = document.getElementById('y-name')?.value; if (v != null) S.name = v; fn(); }

function drinkCard(r, name, withCode) {
  return `<div class="y-drink">
      ${withCode ? `<div class="code">#${shortCode(r)}</div>` : ''}
      <div class="rank">${KIOSK ? 'Ready to make' : 'Signature drink'}</div>
      <h2>${esc(cleanName(name) || r.names?.[0] || 'Your drink')}</h2>
      <div class="kind">${esc(r.templateName)} · ${r.sizeOz} oz${r.decaf ? ' · decaf' : ''}</div>
      <ul class="y-recipe">${r.lines.map(l => `<li>${esc(l.text)}</li>`).join('')}</ul>
      <img class="brand" src="${LOGO}" alt="">
    </div>`;
}
function shareUrl() { return `${location.origin}${location.pathname}#d=${encodeRecipe(S.chosen, cleanName(S.name))}`; }
function qrMarkup(text) {
  try { const q = window.qrcode(0, 'M'); q.addData(text); q.make(); return q.createImgTag(6, 8, 'QR code for your recipe'); } catch (e) { return ''; }
}
function shortCode(r) { let h = 0; for (const c of (r.key + S.name)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return (h % 9000 + 1000).toString(); }

let finalTimer;
function renderFinal() {
  const r = S.chosen, url = shareUrl(), id = S.result.identity;
  const orig = S.originals.opt_in ? `<div class="y-notes">★ Nominated for Distinct. Originals${S.originals.display === 'nickname' && cleanName(S.originals.nickname) ? ` as “${esc(cleanName(S.originals.nickname))}”` : ' (anonymously)'} — thank you!</div>` : '';
  if (KIOSK) {
    app.innerHTML = `${top(null)}
      <section class="y-screen">
        <div class="y-eyebrow">Show this to your barista</div>
        <div class="y-two">
          <div>${drinkCard(r, S.name, true)}
            <details class="y-barista"><summary>For the barista — method</summary><ol class="y-method">${r.method.map(m => `<li>${esc(m)}</li>`).join('')}</ol></details>
          </div>
          <div>
            ${orig}
            <div class="y-qr">${qrMarkup(url)}<p><b>Keep your recipe.</b><br>Scan with your phone camera to save it and order it again.</p></div>
            <p class="y-fine">You’re <b>${esc(id.title)}</b>. ${FINE}</p>
            <div class="y-actions"><button class="y-btn" data-act="restart">Done — next guest</button></div>
            <div class="y-count" id="y-count"></div>
          </div>
        </div>
      </section>`;
    let left = FINAL_RESET_S;
    clearInterval(finalTimer);
    finalTimer = setInterval(() => { left--; const el = document.getElementById('y-count'); if (el) el.textContent = `Starting over in ${left}s`; if (left <= 0) { clearInterval(finalTimer); restart(); } }, 1000);
    return;
  }
  app.innerHTML = `${top(null)}
    <section class="y-screen">
      <div class="y-eyebrow">It's yours</div>
      <div class="y-two">
        <div>${drinkCard(r, S.name, false)}</div>
        <div>
          ${orig}
          <h2 class="y-q" style="font-size:clamp(26px,4vw,36px)">Keep it, share it, sip it.</h2>
          <p class="y-sub">Save the link (or scan the code) to pull this recipe up anytime — show it at the cart and we’ll make it for you. You’re <b>${esc(id.title)}</b>; send it to a friend and see what they get.</p>
          <div class="y-actions" style="margin-top:6px">
            <button class="y-btn" data-act="share">Save / share link</button>
            <a class="y-btn alt" href="order.html">Order ahead</a>
          </div>
          <div class="y-qr" style="margin-top:18px">${qrMarkup(url)}<p>Scan to open on your phone</p></div>
          <div class="y-actions"><a class="y-link" href="/#contact">Planning an event? Ask about a custom menu →</a></div>
          <p class="y-fine">${FINE}</p>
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
      <div class="y-eyebrow">A Distinct. Yours creation</div>
      <div class="y-two">
        <div>${drinkCard({ ...r, names: [decoded.name || r.templateName] }, decoded.name, false)}</div>
        <div>
          <h2 class="y-q" style="font-size:clamp(26px,4vw,36px)">Bring this to the cart.</h2>
          <p class="y-sub">Show this card to your barista and we’ll make it for you — or find your own signature drink in under a minute.</p>
          <div class="y-actions"><button class="y-btn" data-act="start-fresh">Find my own →</button><a class="y-btn alt" href="order.html">Order ahead</a></div>
          <details class="y-barista"><summary>For the barista — method</summary><ol class="y-method">${r.method.map(m => `<li>${esc(m)}</li>`).join('')}</ol></details>
          <p class="y-fine">${FINE}</p>
        </div>
      </div>
    </section>`;
}

// ───────────────────────── flow ─────────────────────────
const BLOCK = /\b(fuck|shit|bitch|cunt|nigg|fag|slut|whore|nazi|rape|dick|pussy|cock)/i;
function cleanName(n) { n = String(n || '').replace(/\s+/g, ' ').trim().slice(0, 40); return BLOCK.test(n) ? '' : n; }

function render() {
  clearInterval(finalTimer);
  if (S.step < 0) return renderIntro();
  if (S.step < activeQs().length) return renderQuestion();
  if (S.step === 99) return renderIdentity();
  if (S.step === 100) return renderSignature();
  if (S.step === 101) return renderCustomize();
  if (S.step === 102) return renderFinal();
}
function restart() { fresh(); if (location.hash) history.replaceState(null, '', location.pathname + location.search); render(); }
function next() {
  S.step++;
  if (S.step >= activeQs().length) return compute();
  render();
}

async function compute() {
  S.profile = profileFromAnswers(S.answers);
  renderCrafting();
  const t0 = performance.now();
  S.result = generateRecommendations(S.profile, { mode: KIOSK ? 'kiosk' : 'online', onHand });
  // AI copy (names, identity line, why) is optional: give it a short window, otherwise keep our own words
  const ai = enrich(S.result, S.profile);
  const lines = ['Balancing boldness, sweetness and flavor…', 'Matching flavors that belong together…', 'Naming your creation…'];
  let li = 0; const tick = setInterval(() => { const el = document.getElementById('y-craft-line'); if (el) el.textContent = lines[++li % lines.length]; }, 700);
  await Promise.race([ai, new Promise(r => setTimeout(r, 2600))]);
  clearInterval(tick);
  const wait = Math.max(0, 1400 - (performance.now() - t0));
  logResults();
  setTimeout(() => { S.step = 99; render(); }, wait);
}

function choose(i) {
  const r = S.result.recommendations[i];
  const aiNames = S.ai?.drinks?.[i]?.names || [];
  S.chosen = { ...r, names: [...new Set([...aiNames, ...r.names])].slice(0, 4), why: whyOf(r, i), aiWhy: !!S.ai?.drinks?.[i]?.why };
  S.name = S.chosen.names[0];
  S.step = 101; render();
  window.scrollTo(0, 0);
}
function tweak(changes) {
  const out = rebuild(S.chosen, changes, S.profile, { mode: KIOSK ? 'kiosk' : 'online', onHand });
  if (out.error) return toast(out.error);
  const names = S.chosen.names;
  S.chosen = { ...out.recipe, names, why: explain(out.recipe, out.profile) };     // the explanation must match the new recipe
  S.profile = out.profile; S.tweaks++;
  keepName(render);
}
function finish() {
  S.name = cleanName(document.getElementById('y-name')?.value) || S.chosen.names[0];
  if (S.originals.opt_in && S.originals.display === 'nickname') S.originals.nickname = cleanName(document.getElementById('y-nick')?.value || S.originals.nickname);
  S.step = 102; render();
  logChoice();
}
async function share() {
  const url = shareUrl(), title = `${cleanName(S.name)} — my Distinct. Yours drink`;
  try { if (navigator.share) { await navigator.share({ title, text: `I'm ${S.result.identity.title}. Find yours:`, url }); return; } } catch (e) { if (e && e.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(url); toast('Link copied — save it to pull up your recipe anytime.'); } catch (e) { prompt('Copy your recipe link:', url); }
}

// ───────────────────────── optional AI copy ─────────────────────────
const ALL_TERMS = [...new Set(INGREDIENTS.flatMap(i => [i.name.replace(/ (Syrup|Sauce|Purée|Dust|Powder|Cold Foam)$/, '').toLowerCase()]))];
async function enrich(result, profile) {
  try {
    const ctl = new AbortController(); setTimeout(() => ctl.abort(), 7000);
    const res = await fetch('/.netlify/functions/yours-ai', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: ctl.signal,
      body: JSON.stringify({
        mode: KIOSK ? 'kiosk' : 'online',
        profile: { boldness: profile.strength_step, sweetness: profile.sweet_step, loves: profile.preferred_flavors, skips: [...profile.disliked_flavors, ...profile.disliked_specific], texture: profile.texture, adventure: profile.adventure, base: profile.base_preference, temp: profile.temperature },
        identity: { title: result.identity.title, line: result.identity.line },
        drinks: result.recommendations.map(r => ({ kind: r.templateName, lines: r.lines.map(l => l.text), terms: r.lines.map(l => (byId[l.id]?.name || '').replace(/ (Syrup|Sauce|Purée|Dust|Powder|Cold Foam)$/, '').toLowerCase()).filter(Boolean), why: r.why })),
        all_terms: ALL_TERMS,
      }),
    });
    if (!res.ok) return null;
    const out = await res.json();
    if (out && Array.isArray(out.drinks)) { S.ai = out; if (S.step === 99 || S.step === 100) render(); }
    return out;
  } catch (e) { return null; }
}

// ───────────────────────── logging (inspiration + Originals + future Flavor ID) ─────────────────────────
const compact = r => ({ key: r.key, template: r.template, temp: r.temp, sizeOz: r.sizeOz, milk: r.milk, milkOz: r.milkOz, flavors: r.flavors, foam: r.foam, topping: r.topping, shots: r.shots, scoops: r.scoops, baseOz: r.baseOz, decaf: !!r.decaf, score: r.score, breakdown: r.breakdown, vector: r.vector, off_menu: r.off_menu, name: r.names?.[0], why: r.why });
async function post(body) {
  try { const res = await fetch('/.netlify/functions/yours-log', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), keepalive: true }); return res.ok ? res.json() : null; } catch (e) { return null; }
}
async function logResults() {
  const out = await post({
    action: 'create', mode: KIOSK ? 'kiosk' : 'online', event_id: EVENT_ID, engine_version: ENGINE_VERSION, catalog_version: CATALOG_VERSION,
    inventory_source: KIOSK ? inventorySource : null, answers: S.answers, profile: S.profile, notes: S.result.notes, identity: S.result.identity.key,
    recommendations: S.result.recommendations.map(compact),
  });
  if (out && out.id) S.log = out;
}
async function logChoice() {
  if (!S.log) await new Promise(r => setTimeout(r, 1500));
  if (!S.log) return;
  const o = S.originals;
  post({
    action: 'choose', id: S.log.id, token: S.log.token, name: cleanName(S.name), tweaks: S.tweaks, chosen: compact(S.chosen), ai_copy: !!S.ai,
    originals: o.opt_in ? { opt_in: true, display: o.display === 'nickname' && cleanName(o.nickname) ? cleanName(o.nickname) : 'Anonymous' } : { opt_in: false },
  });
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
async function keepAwake() { try { if ('wakeLock' in navigator) await navigator.wakeLock.request('screen'); } catch (e) { /* not supported */ } }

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
  if (d.act === 'retake') { S.step = 0; S.ai = null; render(); return; }
  if (d.act === 'identity') { S.step = 99; render(); return; }
  if (d.act === 'signature') { S.step = 100; render(); return; }
  if (d.act === 'finish') { finish(); return; }
  if (d.act === 'share') { share(); return; }
  if (d.act === 'stay') { bumpIdle(); return; }

  const q = activeQs()[S.step];
  if (d.pick !== undefined && q) {
    const v = q.scale || q.key === 'adventure' ? Number(d.pick) : d.pick;
    S.answers[q.key] = v;
    // keep later answers consistent with earlier ones
    if (q.key === 'temp' && v === 'hot' && S.answers.base === 'cold_brew') S.answers.base = undefined;
    if (q.key === 'base' && v === 'matcha' && S.answers.milk === 'none') S.answers.milk = undefined;
    if ((q.key === 'milk' || q.key === 'temp') && S.answers.texture && !textureOptions(S.answers).some(o => o[0] === S.answers.texture)) S.answers.texture = undefined;
    if (q.key === 'milk' || q.key === 'temp') { const t = textureOptions(S.answers); if (t.length === 1) S.answers.texture = t[0][0]; }
    b.parentElement.querySelectorAll('.y-opt').forEach(x => x.classList.toggle('on', x === b));
    b.closest('.y-screen')?.classList.add('leaving');
    setTimeout(next, 240);
    return;
  }
  if (d.multi !== undefined) {
    const f = S.answers.flavors, i = f.indexOf(d.multi);
    if (i >= 0) f.splice(i, 1);
    else { if (f.length >= 3) { toast('Up to three — tap one to swap it out.'); return; } f.push(d.multi); const k = S.answers.skip.indexOf(d.multi); if (k >= 0) S.answers.skip.splice(k, 1); }
    render(); return;
  }
  if (d.skip !== undefined) {
    if (S.answers.flavors.includes(d.skip)) return;
    S.skipOpen = true;
    const s = S.answers.skip, i = s.indexOf(d.skip); i >= 0 ? s.splice(i, 1) : s.push(d.skip);
    render(); return;
  }
  if (d.avoid !== undefined) { const av = S.answers.avoid, i = av.indexOf(d.avoid); i >= 0 ? av.splice(i, 1) : av.push(d.avoid); render(); return; }
  if (d.caf !== undefined) { S.answers.caffeine = d.caf; render(); return; }
  if (d.fix !== undefined) {
    const [kind, idx] = d.fix.split(':');
    const c = conflicts(S.answers).find(x => x.kind === kind);
    if (c) Object.assign(S.answers, c.fixes[+idx].set);
    render(); return;
  }
  if (d.choose !== undefined) { choose(Number(d.choose)); return; }
  if (d.name !== undefined) { S.name = d.name; const inp = document.getElementById('y-name'); if (inp) { inp.value = d.name; inp.dispatchEvent(new Event('input')); } return; }
  if (d.sweet !== undefined) { const st = S.profile.sweet_step + Number(d.sweet); if (st < 1 || st > 5) return toast(st < 1 ? 'That’s as light as it goes.' : 'That’s our sweetest.'); tweak({ sweetStep: st }); return; }
  if (d.tmilk !== undefined) { if ((S.chosen.milk || 'none') !== d.tmilk) tweak({ milk: d.tmilk }); return; }
  if (d.ttemp !== undefined) { if (S.chosen.temp !== d.ttemp) tweak({ temp: d.ttemp }); return; }
  if (d.odisp !== undefined) { S.originals.display = d.odisp; keepName(renderCustomize); return; }
});
document.addEventListener('toggle', e => { if (e.target.matches?.('.y-skip')) S.skipOpen = e.target.open; }, true);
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
