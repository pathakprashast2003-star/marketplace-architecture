/*
 * KinloSeller: shared code for the creator pages in seller/ (Phase 3B owns this file).
 * Builds the seller nav for the person's creator status, runs KinloApp.guard and holds small helpers.
 *
 *   KinloSeller.boot({statuses, active}) -> Promise<me|null>
 *       statuses: creator states this page serves (KinloApp.creatorState values, 'hidden' = both hidden kinds).
 *       Others are sent to their right home by KinloApp.guard.
 *   KinloSeller.state(me), .label(state), .pill(state) -> status helpers
 *   KinloSeller.date(iso), .dateTime(iso), .money(cents), .daysUntil(iso), .price(me) -> "$19.99" (from /api/me)
 *   KinloSeller.busy(btn, on), .startCheckout(btn, errEl), .openPortal(btn, errEl)
 */
(function () {
  'use strict';
  var A = window.KinloApp;

  var LIVE = ['trialing', 'active', 'past_due'];
  var LABEL = {
    applied: 'In review',
    rejected: 'Not approved',
    approved: 'Approved, not active yet',
    trialing: 'Free trial',
    active: 'Active',
    past_due: 'Payment failed',
    'hidden:payment': 'Hidden: payment needed',
    'hidden:admin': 'Hidden by Kinlo',
    canceled: 'Cancelled',
    none: 'No profile yet'
  };
  var PILL = {
    applied: 'applied', rejected: 'rejected', approved: 'approved', trialing: 'trialing', active: 'active',
    past_due: 'past_due', 'hidden:payment': 'danger', 'hidden:admin': 'hidden', canceled: 'canceled', none: 'neutral'
  };

  function state(me) { return A.creatorState(me); }
  function label(s) { return LABEL[s] || s; }
  function pill(s) {
    var el = document.createElement('span');
    el.className = 'app-pill is-' + (PILL[s] || 'neutral');
    el.textContent = label(s);
    el.setAttribute('data-status', s);
    return el;
  }

  function navItems(s, me) {
    var items = [];
    var has = function (list) { return list.indexOf(s) !== -1; };
    if (s === 'applied') items.push(['Application', '/seller/pending-review']);
    if (s === 'rejected') items.push(['Reapply', '/seller/reapply']);
    if (has(['approved', 'hidden:payment', 'canceled'])) items.push(['Activate', '/seller/activate']);
    if (has(['trialing', 'active', 'past_due', 'hidden:admin'])) items.push(['Dashboard', '/seller/dashboard']);
    // Every creator may have contacted other creators (the Sent tab), so Messages is always there.
    items.push(['Messages', '/seller/messages']);
    if (has(['trialing', 'active', 'past_due', 'hidden:admin', 'hidden:payment', 'canceled'])) items.push(['Reviews', '/seller/reviews']);
    if (s !== 'rejected') items.push(['Storefront', '/seller/storefront-editor']);
    if (has(['approved', 'trialing', 'active', 'past_due', 'hidden:admin', 'hidden:payment', 'canceled'])) items.push(['Billing', '/seller/billing']);
    if (has(LIVE) && me.creator && me.creator.slug) items.push(['View my profile', '/c/' + encodeURIComponent(me.creator.slug)]);
    items.push(['Account', '/seller/account']);
    return items;
  }

  function strip(p) { return (p.split('?')[0].replace(/\.html$/, '').replace(/\/+$/, '')) || '/'; }

  function renderNav(me, active) {
    var host = document.getElementById('sellerNav');
    if (!host) return;
    var s = state(me);
    var here = strip(active || location.pathname);
    host.innerHTML = '';
    host.setAttribute('aria-label', 'Creator menu');
    var nav = document.createElement('div');
    nav.className = 'app-sidenav';
    var lab = document.createElement('div');
    lab.className = 'app-sidenav-label';
    lab.textContent = 'Creator';
    nav.appendChild(lab);
    navItems(s, me).forEach(function (it) {
      var a = document.createElement('a');
      a.href = it[1];
      a.textContent = it[0];
      if (strip(it[1]) === here || (it[1] === '/seller/messages' && here.indexOf('/seller/messages/') === 0) ||
          (it[1] === '/seller/messages' && here === '/seller/thread')) {
        a.setAttribute('aria-current', 'page');
      }
      nav.appendChild(a);
    });
    var out = document.createElement('button');
    out.type = 'button';
    out.className = 'seller-signout';
    out.textContent = 'Sign out';
    out.setAttribute('data-nav-signout', '');
    out.addEventListener('click', function () {
      out.disabled = true;
      out.textContent = 'Signing out\u2026';
      A.signOut().catch(function () { out.disabled = false; out.textContent = 'Sign out'; });
    });
    nav.appendChild(out);
    host.appendChild(nav);
  }

  function boot(opts) {
    opts = opts || {};
    return A.guard({ role: 'creator', statuses: opts.statuses }).then(function (me) {
      if (!me) return null;
      // guard() lets a person stay when this page is their home, so check the state once more.
      var s = state(me);
      if (opts.statuses && opts.statuses.indexOf(s) === -1 &&
          !(s.indexOf('hidden:') === 0 && opts.statuses.indexOf('hidden') !== -1)) {
        var home = A.homeFor(me);
        if (strip(home) !== strip(location.pathname)) { location.replace(home); return null; }
      }
      renderNav(me, opts.active);
      A.navUser('#navUser');
      return me;
    });
  }

  // ------------------------------------------------------------------ formatting

  function parse(iso) {
    if (!iso) return null;
    // A plain date (2027-06-14) is a calendar day, not a moment: read it as local midnight.
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
    var d = m ? new Date(+m[1], +m[2] - 1, +m[3]) : new Date(iso);
    return isNaN(d.getTime()) ? null : d;
  }
  function date(iso) {
    var d = parse(iso);
    return d ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '';
  }
  function dateTime(iso) {
    var d = parse(iso);
    if (!d) return '';
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) + ', ' +
      d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
  }
  function daysUntil(iso) {
    var d = parse(iso);
    if (!d) return null;
    return Math.ceil((d.getTime() - Date.now()) / 86400000);
  }
  function money(cents) {
    if (cents == null) return '';
    var dollars = cents / 100;
    return '$' + dollars.toLocaleString('en-US', {
      minimumFractionDigits: cents % 100 ? 2 : 0, maximumFractionDigits: 2
    });
  }

  // The monthly plan price from /api/me (price.monthly_cents, from app_settings), as "$19.99".
  // Falls back to $19.99 when /api/me has no price (older server).
  var DEFAULT_MONTHLY_CENTS = 1999;
  function price(me) {
    var c = me && me.price && me.price.monthly_cents;
    c = typeof c === 'number' && isFinite(c) && c > 0 && Math.floor(c) === c ? c : DEFAULT_MONTHLY_CENTS;
    return '$' + (c / 100).toFixed(2);
  }

  function busy(btn, on) {
    if (!btn) return;
    btn.disabled = !!on;
    if (on) btn.setAttribute('aria-busy', 'true'); else btn.removeAttribute('aria-busy');
  }

  function showError(el, text) {
    if (!el) { A.toast(text, { type: 'error' }); return; }
    el.textContent = text || '';
  }

  // ------------------------------------------------------------------ billing actions

  // POST /api/billing/checkout (no body) -> go to Stripe. Resolves with the error code when it did not go.
  function startCheckout(btn, errEl) {
    showError(errEl, '');
    busy(btn, true);
    return A.api('POST', '/api/billing/checkout').then(function (res) {
      if (res && res.url) { location.assign(res.url); return null; }
      busy(btn, false);
      showError(errEl, 'The payment page did not open. Please try again.');
      return 'no_url';
    }, function (err) {
      busy(btn, false);
      var code = err.code;
      var text;
      if (code === 'already_subscribed') {
        text = 'You already have a subscription, so there is nothing to start. Use \u201cManage billing\u201d to update your card or see invoices.';
      } else if (code === 'invalid_state') {
        text = 'Your account can\u2019t start a subscription right now. Reload the page to see where things stand.';
      } else if (code === 'not_a_creator') {
        text = 'We couldn\u2019t find a creator profile on this account.';
      } else if (code === 'checkout_unavailable') {
        text = 'The payment page isn\u2019t available right now. Please try again in a moment.';
      } else {
        text = A.message(err);
      }
      showError(errEl, text);
      return code;
    });
  }

  // POST /api/billing/portal (no body) -> Stripe's billing page.
  function openPortal(btn, errEl) {
    showError(errEl, '');
    busy(btn, true);
    return A.api('POST', '/api/billing/portal').then(function (res) {
      if (res && res.url) { location.assign(res.url); return null; }
      busy(btn, false);
      showError(errEl, 'The billing page did not open. Please try again.');
      return 'no_url';
    }, function (err) {
      busy(btn, false);
      showError(errEl, err.code === 'no_billing_account'
        ? 'There is no billing account yet. Start your subscription first.'
        : A.message(err));
      return err.code;
    });
  }

  // ------------------------------------------------------------------ inquiries

  var INQ = {
    new: ['New', 'info'], replied: ['Replied', 'success'], closed: ['Closed', 'neutral'], blocked: ['Blocked', 'danger']
  };
  function inquiryPill(status) {
    var el = document.createElement('span');
    var v = INQ[status] || [status, 'neutral'];
    el.className = 'app-pill is-' + v[1];
    el.textContent = v[0];
    el.setAttribute('data-status', status);
    return el;
  }

  // "Waiting for your reply": the last message came from the other person (there is no read marker).
  function waiting(it) {
    return !!(it && it.last_message && it.last_message.from === 'them' && it.status !== 'blocked' && it.status !== 'closed');
  }

  function briefText(b) {
    if (!b) return '';
    var parts = [];
    if (b.event_date) parts.push(date(b.event_date) + (b.date_flexible ? ' (flexible)' : ''));
    else if (b.date_flexible) parts.push('Date flexible');
    if (b.budget) parts.push('Budget ' + b.budget);
    if (b.people_count) parts.push(b.people_count + (b.people_count === 1 ? ' person' : ' people'));
    return parts.join(' \u00b7 ');
  }

  // opts.sent: a row from GET /api/inquiries?as=client (this creator contacted another creator).
  function inboxRow(it, opts) {
    var sent = !!(opts && opts.sent);
    var li = document.createElement('li');
    li.setAttribute('data-id', it.id);
    if (sent) li.setAttribute('data-sent', '');
    var a = document.createElement('a');
    a.href = '/seller/messages/' + encodeURIComponent(it.id);
    var who = document.createElement('span');
    who.className = 'who';
    var name = document.createElement('span');
    name.className = 'name';
    name.textContent = (sent ? 'To ' : '') + ((it.other && it.other.name) || (sent ? 'a creator' : 'Someone'));
    who.appendChild(name);
    who.appendChild(inquiryPill(it.status));
    if (waiting(it)) {
      var w = document.createElement('span');
      w.className = 'seller-waiting';
      w.textContent = 'Waiting for your reply';
      who.appendChild(w);
    }
    var when = document.createElement('span');
    when.className = 'when';
    when.textContent = date(it.last_message_at || it.created_at);
    a.appendChild(who);
    a.appendChild(when);
    var bt = briefText(it.brief);
    if (bt) {
      var br = document.createElement('span');
      br.className = 'brief';
      br.textContent = bt;
      a.appendChild(br);
    }
    if (it.last_message && it.last_message.preview) {
      var p = document.createElement('span');
      p.className = 'preview';
      p.textContent = (it.last_message.from === 'me' ? 'You: ' : '') + it.last_message.preview;
      a.appendChild(p);
    }
    li.appendChild(a);
    return li;
  }

  window.KinloSeller = {
    inquiryPill: inquiryPill,
    waiting: waiting,
    briefText: briefText,
    inboxRow: inboxRow,
    LIVE: LIVE,
    boot: boot,
    state: state,
    label: label,
    pill: pill,
    navItems: navItems,
    date: date,
    dateTime: dateTime,
    daysUntil: daysUntil,
    money: money,
    price: price,
    busy: busy,
    startCheckout: startCheckout,
    openPortal: openPortal
  };
})();
