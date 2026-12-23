/*
 * KinloAdmin: shared shell + helpers for the admin pages (admin/*.html). Owned by phase 3A.
 * Needs js/kinlo-app.js first.
 *
 *   KinloAdmin.boot(key)       -> Promise<me|null>. Renders the sidebar (key = active page), the user menu,
 *                                 and guards role admin (non-admins are sent to their own home).
 *   KinloAdmin.text(err, map)  -> a sentence for an API error, preferring this page's own wording.
 *   KinloAdmin.h(tag, attrs, children) -> element; strings become text nodes (never HTML).
 *   KinloAdmin.date(iso) / dateTime(iso) / money(cents) / safeUrl(url) / pill(status, hiddenReason)
 *   KinloAdmin.busy(btn, on)   -> marks a button as working.
 */
(function () {
  'use strict';

  var NAV = [
    { key: 'queue', href: '/admin/queue', label: 'Review queue' },
    { key: 'sellers', href: '/admin/sellers', label: 'Creators' },
    { key: 'moderation', href: '/admin/moderation', label: 'Moderation' },
    { key: 'analytics', href: '/admin/analytics', label: 'Numbers' },
    { key: 'users', href: '/admin/users', label: 'Fix a birth date' },
    { key: 'mfa', href: '/admin/mfa', label: 'Authenticator app' }
  ];

  var TEXT = {
    network: "Can't reach Kinlo right now. Check your connection and try again.",
    unauthenticated: 'Your session has expired. Please sign in again.',
    forbidden: "Your account can't do that.",
    mfa_required: 'Please confirm it is you with your authenticator app.',
    not_found: "That no longer exists. The list has been refreshed.",
    invalid_state: "That can't be done in this creator's current state.",
    changed_since_viewed: 'This profile changed since you opened it. Look it over again before you decide.',
    rate_limited: 'Too many requests. Please wait a minute and try again.',
    invalid_input: 'Please check what you entered and try again.',
    bad_origin: 'Please reload the page and try again.',
    server_error: 'Something went wrong on our side. Please try again in a moment.',
    not_mocked: 'This part is not available in the local preview yet.'
  };

  function text(err, map) {
    var code = err && typeof err === 'object' ? err.code : err;
    if (map && map[code]) return map[code];
    if (TEXT[code]) return TEXT[code];
    return window.KinloApp ? KinloApp.message(err) : 'Something went wrong. Please try again.';
  }

  function h(tag, attrs, children) {
    var el = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v === null || v === undefined || v === false) return;
        if (k === 'class') el.className = v;
        else if (k === 'text') el.textContent = v;
        else if (k.slice(0, 2) === 'on' && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (v === true) el.setAttribute(k, '');
        else el.setAttribute(k, String(v));
      });
    }
    [].concat(children === undefined ? [] : children).forEach(function (c) {
      if (c === null || c === undefined || c === false) return;
      el.appendChild(c instanceof Node ? c : document.createTextNode(String(c)));
    });
    return el;
  }

  function parse(iso) {
    if (!iso) return null;
    var d = new Date(iso);
    return isNaN(d.getTime()) ? null : d;
  }
  function date(iso) {
    var d = parse(iso);
    return d ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '—';
  }
  function dateTime(iso) {
    var d = parse(iso);
    return d ? d.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }) : '—';
  }
  function money(cents) {
    if (cents === null || cents === undefined || isNaN(Number(cents))) return '—';
    var n = Number(cents) / 100;
    return '$' + n.toLocaleString('en-US', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
  }
  // Only plain http(s) links become clickable.
  function safeUrl(u) {
    if (!u || typeof u !== 'string') return null;
    try {
      var x = new URL(u);
      return x.protocol === 'https:' || x.protocol === 'http:' ? x.href : null;
    } catch (e) { return null; }
  }

  var STATUS_LABEL = {
    applied: 'Applied', approved: 'Approved', trialing: 'Free trial', active: 'Active', past_due: 'Past due',
    hidden: 'Hidden', canceled: 'Canceled', rejected: 'Rejected'
  };
  function pill(status, hiddenReason) {
    var label = STATUS_LABEL[status] || String(status || 'unknown');
    if (status === 'hidden' && hiddenReason) label += hiddenReason === 'payment' ? ' · payment' : ' · by admin';
    return h('span', { class: 'app-pill is-' + String(status || 'neutral').replace(/[^a-z_]/g, ''), text: label });
  }

  function busy(btn, on) {
    if (!btn) return;
    btn.disabled = !!on;
    if (on) btn.setAttribute('aria-busy', 'true');
    else btn.removeAttribute('aria-busy');
  }

  function renderNav(active) {
    var host = document.getElementById('adm-nav');
    if (!host) return;
    var nav = h('div', { class: 'app-sidenav' }, [h('p', { class: 'app-sidenav-label', text: 'Admin' })]);
    NAV.forEach(function (item) {
      nav.appendChild(h('a', { href: item.href, 'aria-current': item.key === active ? 'page' : null, text: item.label }));
    });
    var out = h('button', { type: 'button', class: 'adm-signout', text: 'Sign out' });
    out.addEventListener('click', function () {
      busy(out, true);
      KinloApp.signOut().catch(function () { busy(out, false); });
    });
    nav.appendChild(out);
    host.innerHTML = '';
    host.appendChild(nav);
  }

  function boot(active, opts) {
    opts = opts || {};
    renderNav(active);
    var guardOpts = opts.anyRole ? {} : { role: 'admin' };
    return KinloApp.guard(guardOpts).then(function (me) {
      if (me) KinloApp.navUser('#nav-user');
      return me;
    });
  }

  window.KinloAdmin = {
    boot: boot, text: text, h: h, date: date, dateTime: dateTime, money: money, safeUrl: safeUrl,
    pill: pill, busy: busy, STATUS_LABEL: STATUS_LABEL
  };
})();
