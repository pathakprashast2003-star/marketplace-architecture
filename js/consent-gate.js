/*
 * Kinlo consent gate (phase 3C). Load after js/kinlo-app.js.
 *
 *   window.KinloConsentGate(me) -> Promise<true>
 *       Called by KinloApp.consentGate (inside KinloApp.guard). Resolves once the person may use the page:
 *       (a) Terms re-accept: me.terms.accepted === false -> modal -> POST /api/consent {kind:'terms', version}.
 *           On 409 terms_outdated it reloads /api/me and retries once with the new version.
 *       (b) Birth date: a client whose profile has dob_required (set by an admin reset) -> month/day/year
 *           form -> POST /api/profile {display_name, date_of_birth: 'YYYY-MM-DD'}.
 *       Neither modal can be dismissed; "Sign out" is the only other way out. Someone under 18 sees the
 *       under-18 screen, is signed out, and the promise never resolves (the page stays hidden).
 *
 *   window.KinloConsent.ensureAdult(me) -> Promise<boolean>
 *       Before sending a message or a review. true when the person may contact creators: an "I'm 18+" tick
 *       for the current statement (me.adult_confirmed) or a birth date on file (the server checks 18+).
 *       Otherwise shows an "I'm 18 or older" modal -> POST /api/consent {kind:'adult', version}.
 *       false when they cancel or cannot confirm.
 */
(function () {
  'use strict';

  // /api/me does not return app_settings.adult_statement_version yet; the backend's default is 'v1'
  // (migration 0005). If /api/me ever returns it (adult_statement_version), that value wins.
  var ADULT_VERSION_DEFAULT = 'v1';
  var MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September',
    'October', 'November', 'December'];

  function App() { return window.KinloApp; }

  function el(tag, attrs, text) {
    var n = document.createElement(tag);
    if (attrs) Object.keys(attrs).forEach(function (k) {
      if (k === 'className') n.className = attrs[k];
      else n.setAttribute(k, attrs[k]);
    });
    if (text != null) n.textContent = text;
    return n;
  }

  function errorLine(id) {
    var p = el('p', { className: 'app-error kc-error', id: id, role: 'alert' });
    p.hidden = true;
    return p;
  }
  function showError(p, msg) { p.textContent = msg || ''; p.hidden = !msg; }

  function busy(btn, on, label) {
    if (!btn) return;
    if (on) { btn.dataset.label = btn.textContent; btn.textContent = label; btn.disabled = true; }
    else { btn.textContent = btn.dataset.label || btn.textContent; btn.disabled = false; }
  }

  function buttons(handle) { return handle.el.querySelectorAll('.app-modal-actions button'); }
  function primaryBtn(handle) { return handle.el.querySelector('.app-modal-actions .app-btn-primary'); }

  function signOutAction() {
    return {
      label: 'Sign out',
      kind: 'secondary',
      onClick: function (h) {
        var b = buttons(h);
        for (var i = 0; i < b.length; i++) b[i].disabled = true;
        App().signOut().catch(function () { for (var j = 0; j < b.length; j++) b[j].disabled = false; });
        return false;
      }
    };
  }

  // ------------------------------------------------------------------ under 18

  var under18Shown = false;
  function under18() {
    if (!under18Shown) {
      under18Shown = true;
      // Sign out in the background; the screen stays until they leave.
      App().api('POST', '/api/auth/signout', {}).catch(function () { /* already signed out or offline */ });
      var body = el('div', { className: 'kc-body' });
      body.appendChild(el('p', null, 'Kinlo is only for people aged 18 and over, so we can\u2019t open an account for you. ' +
        'You have been signed out.'));
      body.appendChild(el('p', { className: 'app-muted kc-note' },
        'If you entered your birth date by mistake, write to support@usekinlo.com.'));
      App().modal({
        title: 'You must be 18 or older to use Kinlo',
        body: body,
        dismissible: false,
        actions: [{ label: 'Go to the Kinlo home page', kind: 'primary', onClick: function () { location.assign('/'); return false; } }]
      }).el.setAttribute('data-consent', 'under18');
    }
    return new Promise(function () { /* never resolves: the page must not continue */ });
  }

  // ------------------------------------------------------------------ (a) Terms

  function termsStep(me) {
    if (!me || !me.terms || me.terms.accepted !== false) return Promise.resolve(true);
    return new Promise(function (resolve) {
      var body = el('div', { className: 'kc-body' });
      var p = el('p');
      p.appendChild(document.createTextNode('We\u2019ve updated the Kinlo Terms of Service. Please read them and accept to keep using your account. '));
      var a = el('a', { href: '/terms', target: '_blank', rel: 'noopener' }, 'Read the Terms (opens in a new tab)');
      p.appendChild(a);
      body.appendChild(p);
      var err = errorLine('kc-terms-error');
      body.appendChild(err);
      var version = me.terms.current_version;
      var retried = false;

      var handle = App().modal({
        title: 'We\u2019ve updated our Terms',
        body: body,
        dismissible: false,
        actions: [signOutAction(), {
          label: 'Accept and continue',
          kind: 'primary',
          onClick: function (h) {
            accept(h);
            return false;
          }
        }]
      });
      handle.el.setAttribute('data-consent', 'terms');

      function accept(h) {
        var btn = primaryBtn(h);
        showError(err, '');
        busy(btn, true, 'Saving\u2026');
        App().api('POST', '/api/consent', { kind: 'terms', version: version }).then(function () {
          me.terms.accepted = true;
          me.terms.current_version = version;
          h.close(true);
          resolve(true);
        }).catch(function (e) {
          if (e.code === 'terms_outdated' && !retried) {
            retried = true;
            return App().me({ fresh: true }).then(function (fresh) {
              if (fresh && fresh.terms) {
                if (fresh.terms.accepted) { me.terms = fresh.terms; h.close(true); resolve(true); return; }
                version = fresh.terms.current_version;
              }
              busy(btn, false);
              accept(h);
            }).catch(function (e2) { busy(btn, false); showError(err, App().message(e2)); });
          }
          busy(btn, false);
          if (e.status === 401) { location.replace('/login?redirect=' + encodeURIComponent(location.pathname + location.search)); return; }
          showError(err, e.code === 'terms_outdated'
            ? 'The Terms changed again while you were reading. Please reload the page.'
            : App().message(e));
        });
      }
    });
  }

  // ------------------------------------------------------------------ (b) birth date

  function needsBirthDate(me) {
    var p = me && me.profile;
    return Boolean(me && me.role === 'client' && p && p.dob_required && p.age_gate !== 'passed');
  }

  function ageOn(dob, today) {
    var age = today.getFullYear() - dob.y;
    var m = today.getMonth() + 1;
    if (m < dob.m || (m === dob.m && today.getDate() < dob.d)) age -= 1;
    return age;
  }

  function pad(n) { return (n < 10 ? '0' : '') + n; }

  function select(id, label, options) {
    var wrap = el('div', { className: 'kc-dob-part' });
    wrap.appendChild(el('label', { for: id, className: 'kc-dob-label' }, label));
    var s = el('select', { id: id, className: 'app-select', required: 'required' });
    s.appendChild(el('option', { value: '' }, label));
    options.forEach(function (o) { s.appendChild(el('option', { value: String(o[0]) }, o[1])); });
    wrap.appendChild(s);
    return { wrap: wrap, select: s };
  }

  // Resolves true once a birth date of 18+ is saved. Under 18 -> under-18 screen (never resolves).
  // opts.cancellable: show "Not now" (resolves false) instead of "Sign out".
  function birthDateStep(me, opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var body = el('form', { className: 'kc-body kc-dob', novalidate: 'novalidate' });
      body.appendChild(el('p', null, 'Please enter your date of birth to keep using Kinlo. You can only do this once, ' +
        'so check it before you save.'));
      var nameInput = null;
      var haveName = me.profile && me.profile.display_name && String(me.profile.display_name).trim();
      if (!haveName) {
        var nf = el('div', { className: 'app-field' });
        nf.appendChild(el('label', { for: 'kc-name' }, 'Your name'));
        nameInput = el('input', { id: 'kc-name', className: 'app-input', type: 'text', maxlength: '80', autocomplete: 'name' });
        nf.appendChild(nameInput);
        body.appendChild(nf);
      }
      var fs = el('fieldset', { className: 'kc-dob-fields' });
      fs.appendChild(el('legend', { className: 'app-label' }, 'Date of birth'));
      var row = el('div', { className: 'kc-dob-row' });
      var thisYear = new Date().getFullYear();
      var days = [], years = [];
      for (var d = 1; d <= 31; d++) days.push([d, String(d)]);
      for (var y = thisYear; y >= thisYear - 120; y--) years.push([y, String(y)]);
      var month = select('kc-dob-month', 'Month', MONTHS.map(function (n, i) { return [i + 1, n]; }));
      var day = select('kc-dob-day', 'Day', days);
      var year = select('kc-dob-year', 'Year', years);
      row.appendChild(month.wrap); row.appendChild(day.wrap); row.appendChild(year.wrap);
      fs.appendChild(row);
      body.appendChild(fs);
      var err = errorLine('kc-dob-error');
      body.appendChild(err);

      var actions = [opts.cancellable
        ? { label: 'Not now', kind: 'secondary', onClick: function (h) { h.close(false); resolve(false); return false; } }
        : signOutAction(),
      { label: 'Save', kind: 'primary', onClick: function (h) { submit(h); return false; } }];
      var handle = App().modal({ title: 'Confirm your date of birth', body: body, dismissible: false, actions: actions });
      handle.el.setAttribute('data-consent', 'dob');
      body.addEventListener('submit', function (e) { e.preventDefault(); submit(handle); });

      function mark(bad) {
        [month.select, day.select, year.select].forEach(function (s) {
          if (bad.indexOf(s) !== -1) s.setAttribute('aria-invalid', 'true'); else s.removeAttribute('aria-invalid');
        });
        if (nameInput) {
          if (bad.indexOf(nameInput) !== -1) nameInput.setAttribute('aria-invalid', 'true'); else nameInput.removeAttribute('aria-invalid');
        }
      }

      function submit(h) {
        showError(err, '');
        var name = nameInput ? nameInput.value.trim() : String(haveName);
        var m = parseInt(month.select.value, 10), dd = parseInt(day.select.value, 10), yy = parseInt(year.select.value, 10);
        var bad = [];
        if (nameInput && !name) bad.push(nameInput);
        if (!m) bad.push(month.select);
        if (!dd) bad.push(day.select);
        if (!yy) bad.push(year.select);
        if (bad.length) {
          mark(bad);
          showError(err, nameInput && !name ? 'Please enter your name and choose your full date of birth.' : 'Please choose your month, day and year of birth.');
          bad[0].focus();
          return;
        }
        var check = new Date(yy, m - 1, dd);
        if (check.getMonth() !== m - 1 || check.getDate() !== dd || check > new Date()) {
          mark([day.select]);
          showError(err, 'That date doesn\u2019t exist. Please check the day and month.');
          day.select.focus();
          return;
        }
        mark([]);
        var dob = yy + '-' + pad(m) + '-' + pad(dd);
        var btn = primaryBtn(h);
        busy(btn, true, 'Saving\u2026');
        App().api('POST', '/api/profile', { display_name: name, date_of_birth: dob }).then(function () {
          if (ageOn({ y: yy, m: m, d: dd }, new Date()) < 18) {
            h.close(false);
            return under18();
          }
          me.profile.age_gate = 'passed';
          me.profile.dob_required = false;
          if (!haveName) me.profile.display_name = name;
          h.close(true);
          resolve(true);
        }).catch(function (e) {
          busy(btn, false);
          if (e.code === 'age_restricted') { h.close(false); under18(); return; }
          if (e.status === 401) { location.replace('/login?redirect=' + encodeURIComponent(location.pathname + location.search)); return; }
          if (e.code === 'invalid_input') {
            var fields = e.fields || [];
            if (fields.indexOf('display_name') !== -1 && nameInput) { mark([nameInput]); showError(err, 'Please check your name.'); nameInput.focus(); return; }
            mark([month.select, day.select, year.select]);
            showError(err, 'Please check your date of birth and try again.');
            month.select.focus();
            return;
          }
          showError(err, App().message(e));
        });
      }
    });
  }

  // ------------------------------------------------------------------ gate

  function gate(me) {
    if (!me) return Promise.resolve(true);
    return termsStep(me).then(function () {
      if (me.profile && me.profile.age_gate === 'blocked' && me.role === 'client') return under18();
      if (needsBirthDate(me)) return birthDateStep(me);
      return true;
    });
  }

  // ------------------------------------------------------------------ "I'm 18 or older"

  function adultModal(me) {
    return new Promise(function (resolve) {
      var body = el('div', { className: 'kc-body' });
      body.appendChild(el('p', null, 'Kinlo is for adults. Before you contact a creator, please confirm your age.'));
      var lab = el('label', { className: 'app-check kc-adult-check', for: 'kc-adult' });
      var box = el('input', { type: 'checkbox', id: 'kc-adult' });
      lab.appendChild(box);
      lab.appendChild(el('span', null, 'I\u2019m 18 or older'));
      body.appendChild(lab);
      var err = errorLine('kc-adult-error');
      body.appendChild(err);
      var done = false;
      function finish(h, v) { if (done) return; done = true; h.close(v); resolve(v); }

      var handle = App().modal({
        title: 'Confirm you\u2019re 18 or older',
        body: body,
        dismissible: true,
        actions: [
          { label: 'Cancel', kind: 'secondary', onClick: function (h) { finish(h, false); return false; } },
          { label: 'Confirm', kind: 'primary', onClick: function (h) { confirm(h); return false; } }
        ]
      });
      handle.el.setAttribute('data-consent', 'adult');
      handle.result.then(function () { if (!done) { done = true; resolve(false); } }); // Escape / backdrop

      function confirm(h) {
        showError(err, '');
        if (!box.checked) { showError(err, 'Please tick the box to confirm you are 18 or older.'); box.focus(); return; }
        var btn = primaryBtn(h);
        busy(btn, true, 'Saving\u2026');
        var version = me.adult_statement_version || ADULT_VERSION_DEFAULT;
        App().api('POST', '/api/consent', { kind: 'adult', version: version }).then(function () {
          me.adult_confirmed = true;
          finish(h, true);
        }).catch(function (e) {
          busy(btn, false);
          if (e.code === 'age_restricted') {
            done = true; h.close(false); resolve(false);
            App().modal({ title: 'You must be 18 or older', body: 'Only adults can contact creators on Kinlo.' });
            return;
          }
          if (e.code === 'age_gate_required') {
            done = true; h.close(false);
            birthDateStep(me, { cancellable: true }).then(resolve);
            return;
          }
          if (e.status === 401) { location.replace('/login?redirect=' + encodeURIComponent(location.pathname + location.search)); return; }
          showError(err, e.code === 'terms_outdated'
            ? 'This statement was just updated. Please reload the page and try again.'
            : App().message(e));
        });
      }
    });
  }

  function ensureAdult(me) {
    var start = me ? Promise.resolve(me) : App().me();
    return start.then(function (m) {
      if (!m) { location.assign('/login?redirect=' + encodeURIComponent(location.pathname + location.search)); return false; }
      var p = m.profile || {};
      if (p.age_gate === 'blocked') {
        App().modal({ title: 'You must be 18 or older', body: 'Only adults can contact creators on Kinlo.' });
        return false;
      }
      if (p.dob_required && p.age_gate !== 'passed') return birthDateStep(m, { cancellable: true });
      if (m.adult_confirmed) return true;
      if (p.age_gate === 'passed') return true; // birth date on file; the server checks it is 18+
      return adultModal(m);
    });
  }

  // Minimal styles for the pieces app.css does not have.
  (function styles() {
    if (document.getElementById('kc-styles')) return;
    var s = document.createElement('style');
    s.id = 'kc-styles';
    s.textContent =
      '.kc-body{display:flex;flex-direction:column;gap:14px}' +
      '.kc-body [hidden]{display:none!important}' +
      '.kc-body a{color:var(--k-blue,#3B54EE);font-weight:600}' +
      '.kc-note{font-size:14px}' +
      '.kc-error{margin:0}' +
      '.kc-dob-fields{border:0;margin:0;padding:0;min-width:0}' +
      '.kc-dob-fields legend{margin-bottom:8px;padding:0}' +
      '.kc-dob-row{display:grid;grid-template-columns:minmax(0,1.6fr) minmax(0,1fr) minmax(0,1.2fr);gap:8px}' +
      '.kc-dob-part{display:flex;flex-direction:column;min-width:0}' +
      '.kc-dob-label{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap}' +
      '.kc-dob-part .app-select{width:100%}' +
      '.kc-adult-check{display:flex;align-items:center;gap:10px;font-weight:600;color:var(--k-ink,#0F172A)}' +
      '.kc-adult-check input{width:20px;height:20px}';
    (document.head || document.documentElement).appendChild(s);
  })();

  window.KinloConsentGate = gate;
  window.KinloConsent = { ensureAdult: ensureAdult, gate: gate, birthDate: birthDateStep };
})();
