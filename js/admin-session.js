// js/admin-session.js — shared by admin.html, prep.html and counter.html.
// Signs in against the server (/.netlify/functions/admin-login) and keeps the
// signed token for 12 hours. Every call to an admin function automatically
// carries it; if the server says the session is no longer valid, the page is
// told (onAdminSessionExpired) so it can show the sign-in screen again.
// No password is stored in the page or in the browser.
(function () {
  const KEY = 'dcc_admin_session';
  const ADMIN_FN = /\/\.netlify\/functions\/(admin-(?!login)[a-z-]+|parse-receipt|create-order)(\?|$)/;

  function read() {
    try {
      const s = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (s && s.token && s.exp > Date.now() + 30e3) return s;
    } catch (e) { /* storage blocked */ }
    return null;
  }

  const AdminSession = {
    isSignedIn: () => !!read(),
    token: () => (read() || {}).token || null,
    async login(password) {
      const res = await _fetch('/.netlify/functions/admin-login', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }),
      });
      const out = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(out.error || `Sign-in failed (${res.status})`);
      try { localStorage.setItem(KEY, JSON.stringify(out)); } catch (e) { /* fall back to this tab only */ window.__dccAdmin = out; }
      return true;
    },
    logout() {
      try { localStorage.removeItem(KEY); } catch (e) { /* ignore */ }
      window.__dccAdmin = null;
      // clean up the old, client-side flags from before server sign-in
      ['admin_auth', 'admin_pw', 'prep_auth'].forEach(k => { try { sessionStorage.removeItem(k); } catch (e) { /* ignore */ } });
    },
    /**
     * Full-screen sign-in for operator pages without their own login screen (counter.html).
     * Resolves once signed in; resolves immediately if already signed in.
     */
    gate(message) {
      if (read()) return Promise.resolve();
      return new Promise(resolve => {
        const el = document.createElement('div');
        el.id = 'dcc-admin-gate';
        el.innerHTML = `<form style="width:min(340px,88vw);display:flex;flex-direction:column;gap:12px;">
            <div style="font-size:11px;letter-spacing:3px;text-transform:uppercase;opacity:.55;">Distinct. Coffee Co.</div>
            <div style="font-size:22px;font-weight:700;">Staff sign-in</div>
            <div data-msg style="font-size:13px;opacity:.7;line-height:1.5;"></div>
            <input type="password" autocomplete="current-password" placeholder="Admin password" required
              style="padding:14px;border:1px solid #333;background:#111;color:#f8f6f2;font-size:16px;border-radius:4px;">
            <button type="submit" style="padding:14px;border:0;background:#f8f6f2;color:#0a0a0a;font-weight:700;letter-spacing:2px;text-transform:uppercase;font-size:12px;border-radius:4px;cursor:pointer;">Sign in</button>
            <div data-err style="color:#ff8a80;font-size:13px;min-height:1em;"></div>
          </form>`;
        el.style.cssText = 'position:fixed;inset:0;z-index:99999;background:#0a0a0a;color:#f8f6f2;display:flex;align-items:center;justify-content:center;font-family:inherit;';
        el.querySelector('[data-msg]').textContent = message || 'Sign in to use this screen.';
        const form = el.querySelector('form'), input = el.querySelector('input'), err = el.querySelector('[data-err]'), btn = el.querySelector('button');
        form.addEventListener('submit', async e => {
          e.preventDefault(); err.textContent = ''; btn.disabled = true; btn.textContent = 'Signing in…';
          try { await AdminSession.login(input.value); el.remove(); resolve(); }
          catch (x) { err.textContent = x.message; btn.disabled = false; btn.textContent = 'Sign in'; input.select(); }
        });
        (document.body || document.documentElement).appendChild(el);
        setTimeout(() => input.focus(), 50);
      });
    },
  };

  // attach the token to every admin-function request
  const _fetch = window.fetch.bind(window);
  window.fetch = async function (input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    if (!ADMIN_FN.test(url)) return _fetch(input, init);
    const tok = AdminSession.token() || (window.__dccAdmin && window.__dccAdmin.token);
    init = Object.assign({}, init);
    const headers = new Headers(init.headers || (typeof input !== 'string' && input.headers) || {});
    if (tok) headers.set('x-admin-token', tok);
    init.headers = headers;
    const res = await _fetch(input, init);
    if (res.status === 401 || res.status === 503) {
      AdminSession.logout();
      if (typeof window.onAdminSessionExpired === 'function') window.onAdminSessionExpired(res.status);
    }
    return res;
  };

  window.AdminSession = AdminSession;
})();
